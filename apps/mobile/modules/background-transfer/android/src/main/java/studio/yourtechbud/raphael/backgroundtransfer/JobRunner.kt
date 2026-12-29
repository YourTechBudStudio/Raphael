package studio.yourtechbud.raphael.backgroundtransfer

import android.content.Context
import android.net.ConnectivityManager
import okhttp3.Call
import okhttp3.MediaType.Companion.toMediaTypeOrNull
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import org.json.JSONArray
import org.json.JSONObject
import java.io.File
import java.io.IOException
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicBoolean

object TransferEventBus {
  @Volatile var listener: ((Map<String, Any>) -> Unit)? = null

  fun emitUpdated(jobId: String) {
    listener?.invoke(mapOf("kind" to "updated", "jobId" to jobId))
  }

  fun emitProgress(jobId: String, fileId: String, bytesSent: Long, totalBytes: Long) {
    listener?.invoke(
      mapOf(
        "kind" to "progress",
        "jobId" to jobId,
        "fileId" to fileId,
        "bytesSent" to bytesSent,
        "totalBytes" to totalBytes
      )
    )
  }
}

class JobRunner(
  private val ctx: Context,
  val jobId: String,
  private val onNotificationProgress: (text: String, percent: Int) -> Unit
) {
  @Volatile private var activeCall: Call? = null
  @Volatile private var activeUploadCall: Http11UploadCall? = null
  @Volatile private var stopped = false

  private val cm = ctx.getSystemService(ConnectivityManager::class.java)
  private val client = OkHttpClient.Builder()
    .retryOnConnectionFailure(false)
    .followRedirects(false)
    .followSslRedirects(false)
    .connectTimeout(15, TimeUnit.SECONDS)
    .writeTimeout(60, TimeUnit.SECONDS)
    .readTimeout(60, TimeUnit.SECONDS)
    .build()

  fun stop() {
    stopped = true
    activeCall?.cancel()
    activeUploadCall?.cancel()
  }

  fun run() {
    if (running.putIfAbsent(jobId, this) != null) return
    try {
      loop()
    } finally {
      running.remove(jobId)
      client.connectionPool.evictAll()
    }
  }

  private fun hasNetwork(): Boolean = cm.activeNetwork != null

  private fun waitForNetwork(): Boolean {
    if (hasNetwork()) return true
    while (!stopped && !isJobInactive() && !hasNetwork()) {
      try {
        Thread.sleep(1000)
      } catch (_: InterruptedException) {
        return false
      }
    }
    return !stopped && !isJobInactive()
  }

  private fun isJobInactive(): Boolean {
    val entry = JournalStore.read(ctx, jobId) ?: return true
    return entry.optBoolean("cancelled", false) || !entry.isNull("result")
  }

  private fun resolveStagedFile(stagingKey: String): File? {
    val parts = stagingKey.split("/")
    if (parts.size != 2) return null
    val idPart = parts[0]
    val namePart = parts[1]
    if (idPart.isEmpty() || namePart.isEmpty() || idPart == "." || idPart == ".." || namePart == "." || namePart == "..") {
      return null
    }
    val root = File(ctx.filesDir, "raphael-staging")
    return File(File(root, idPart), namePart)
  }

  private fun loop() {
    while (!stopped) {
      val entry = JournalStore.read(ctx, jobId) ?: return
      if (!entry.isNull("result") || entry.optBoolean("cancelled", false)) return

      val spec = entry.getJSONObject("spec")
      val endpoint = spec.optString("endpoint", "")
      if (!CredentialStore.hasMatchingCredential(ctx, endpoint)) {
        return
      }

      if (!waitForNetwork()) return

      val files = spec.getJSONArray("files")
      val uploads = entry.getJSONObject("uploads")
      var nextMissingIndex = -1
      for (i in 0 until files.length()) {
        val f = files.getJSONObject(i)
        if (!uploads.has(f.getString("id"))) {
          nextMissingIndex = i
          break
        }
      }

      val keepGoing = if (nextMissingIndex >= 0) {
        uploadOneFile(spec, nextMissingIndex)
      } else {
        sendFinalRequest(spec)
      }
      if (!keepGoing) return
    }
  }

  private fun uploadOneFile(spec: JSONObject, index: Int): Boolean {
    val endpoint = spec.getString("endpoint")
    val files = spec.getJSONArray("files")
    val fileSpec = files.getJSONObject(index)
    val fileId = fileSpec.getString("id")
    val stagingKey = fileSpec.getString("stagingKey")
    val uploadReq = fileSpec.getJSONObject("upload")
    val url = uploadReq.getString("url")

    val diskFile = resolveStagedFile(stagingKey)
    if (diskFile == null || !diskFile.exists() || !diskFile.isFile) {
      if (JournalStore.finishActive(ctx, jobId, JSONObject().put("kind", "missing_local").put("fileId", fileId))) {
        TransferEventBus.emitUpdated(jobId)
      }
      return false
    }

    val apiKey = CredentialStore.matchingApiKey(ctx, endpoint, url) ?: return false
    val bytesSentFlag = AtomicBoolean(false)
    val totalFiles = files.length()
    val fileLength = diskFile.length()

    val headerMap = mutableMapOf<String, String>()
    val headers = uploadReq.getJSONObject("headers")
    val keys = headers.keys()
    while (keys.hasNext()) {
      val k = keys.next()
      if (k.equals("authorization", ignoreCase = true) || k.equals("content-length", ignoreCase = true)) continue
      headerMap[k] = headers.getString(k)
    }
    headerMap["Authorization"] = "Bearer $apiKey"

    val uploadCall = Http11UploadCall(url, headerMap, diskFile) { sent ->
      if (sent > 0L) bytesSentFlag.set(true)
      val pct = if (fileLength > 0L) ((sent * 100L) / fileLength).toInt().coerceIn(0, 100) else 100
      val label = if (totalFiles > 1) "Uploading ${index + 1} of $totalFiles" else "Uploading"
      onNotificationProgress(label, pct)
      TransferEventBus.emitProgress(jobId, fileId, sent, fileLength)
    }

    activeUploadCall = uploadCall
    if (stopped || isJobInactive()) {
      uploadCall.cancel()
      return false
    }

    return try {
      val resp = uploadCall.execute()
      val status = resp.status
      val respBody = resp.body

      if (status == 201) {
        val uploadId = parseUploadId(respBody)
        if (uploadId != null) {
          val updated = JournalStore.updateActive(ctx, jobId) { cur ->
            cur.getJSONObject("uploads").put(fileId, uploadId)
            cur.getJSONObject("attempts").put(fileId, 0)
          }
          if (updated == null) return false
          TransferEventBus.emitUpdated(jobId)
          return true
        }
        return recordAttemptFailure(fileId, fileId, true)
      }

      // Captive portal 2xx/3xx or server 5xx counts as a failed attempt.
      if ((status in 200..399) || status >= 500) {
        return recordAttemptFailure(fileId, fileId, true)
      }

      // Any 4xx refusal ends the job and is journaled for JavaScript with fileId.
      val res = JSONObject()
        .put("kind", "answered")
        .put("fileId", fileId)
        .put("status", status)
        .put("body", respBody)
      if (JournalStore.finishActive(ctx, jobId, res)) {
        TransferEventBus.emitUpdated(jobId)
      }
      false
    } catch (_: IOException) {
      if (stopped || isJobInactive()) return false
      try {
        Thread.sleep(500)
      } catch (_: InterruptedException) {
        return false
      }
      if (stopped || isJobInactive()) return false
      if (!hasNetwork()) {
        // Offline transition does not consume an attempt.
        return true
      }
      recordAttemptFailure(fileId, fileId, bytesSentFlag.get())
    } finally {
      activeUploadCall = null
    }
  }

  private fun sendFinalRequest(spec: JSONObject): Boolean {
    val endpoint = spec.getString("endpoint")
    val finalSpec = spec.getJSONObject("final")
    val url = finalSpec.getString("url")
    val apiKey = CredentialStore.matchingApiKey(ctx, endpoint, url) ?: return false

    val files = spec.getJSONArray("files")
    var uploadIds: JSONArray? = null
    var markedSent = false

    // Atomically read uploads and durably set finalMayHaveBeenSent=true BEFORE sending.
    JournalStore.updateActive(ctx, jobId) { cur ->
      val uploads = cur.getJSONObject("uploads")
      val ids = JSONArray()
      for (i in 0 until files.length()) {
        val fid = files.getJSONObject(i).getString("id")
        if (!uploads.has(fid)) return@updateActive
        ids.put(uploads.getLong(fid))
      }
      uploadIds = ids
      if (!cur.optBoolean("finalMayHaveBeenSent", false)) {
        cur.put("finalMayHaveBeenSent", true)
        markedSent = true
      }
    } ?: return false

    val ids = uploadIds ?: return true
    if (markedSent) {
      TransferEventBus.emitUpdated(jobId)
    }

    val finalBodyObj = JSONObject(finalSpec.getString("body"))
    if (spec.getString("kind") == "file") {
      finalBodyObj.put("upload", ids.getLong(0))
    } else {
      finalBodyObj.put("attach", ids)
    }
    val finalBodyBytes = finalBodyObj.toString().toByteArray(Charsets.UTF_8)

    onNotificationProgress("Uploading", 100)

    val reqBuilder = Request.Builder().url(url)
    val headers = finalSpec.getJSONObject("headers")
    val contentTypeStr = headers.optString("content-type", "application/json; charset=utf-8")
    val keys = headers.keys()
    while (keys.hasNext()) {
      val k = keys.next()
      if (k.equals("authorization", ignoreCase = true) || k.equals("content-length", ignoreCase = true)) continue
      reqBuilder.header(k, headers.getString(k))
    }
    reqBuilder.header("Authorization", "Bearer $apiKey")

    val call = client.newCall(
      reqBuilder.post(finalBodyBytes.toRequestBody(contentTypeStr.toMediaTypeOrNull())).build()
    )
    activeCall = call
    if (stopped || isJobInactive()) {
      call.cancel()
      return false
    }

    return try {
      call.execute().use { resp ->
        val status = resp.code
        val respBody = readBoundedResponseBody(resp)

        if (status >= 500) {
          return recordAttemptFailure("final", null, true)
        }

        // 409 upload_unavailable: clear that file's uploadId and re-upload.
        if (status == 409) {
          val expiredIdx = parseUploadUnavailableIndex(respBody)
          if (expiredIdx != null && expiredIdx >= 0 && expiredIdx < files.length()) {
            val expiredFileId = files.getJSONObject(expiredIdx).getString("id")
            val cleared = JournalStore.updateActive(ctx, jobId) { cur ->
              cur.getJSONObject("uploads").remove(expiredFileId)
            }
            if (cleared == null) return false
            TransferEventBus.emitUpdated(jobId)
            return recordAttemptFailure("expired:$expiredFileId", expiredFileId, true)
          }
        }

        // Every other < 500 answer (including 201, 409 request_settled, 409 slug_conflict, 401,
        // or a captive-portal 200/3xx) is journaled as answered for JavaScript.
        val res = JSONObject()
          .put("kind", "answered")
          .put("fileId", JSONObject.NULL)
          .put("status", status)
          .put("body", respBody)
        if (JournalStore.finishActive(ctx, jobId, res)) {
          TransferEventBus.emitUpdated(jobId)
        }
        false
      }
    } catch (_: IOException) {
      if (stopped || isJobInactive()) return false
      try {
        Thread.sleep(500)
      } catch (_: InterruptedException) {
        return false
      }
      if (stopped || isJobInactive()) return false
      if (!hasNetwork()) {
        return true
      }
      recordAttemptFailure("final", null, true)
    } finally {
      activeCall = null
    }
  }

  private fun readBoundedResponseBody(resp: okhttp3.Response): String {
    val body = resp.body ?: return ""
    val contentLength = body.contentLength()
    if (contentLength > MAX_RESPONSE_BODY_BYTES) {
      throw IOException("Response body exceeds limit")
    }
    val input = body.byteStream()
    val out = java.io.ByteArrayOutputStream()
    val buf = ByteArray(8192)
    var total = 0L
    while (true) {
      val n = input.read(buf)
      if (n < 0) break
      total += n
      if (total > MAX_RESPONSE_BODY_BYTES) {
        throw IOException("Response body exceeds limit")
      }
      out.write(buf, 0, n)
    }
    return out.toString(Charsets.UTF_8.name())
  }

  private fun recordAttemptFailure(
    attemptKey: String,
    resultFileId: String?,
    bytesSent: Boolean
  ): Boolean {
    var count = 0
    var finished = false
    JournalStore.updateActive(ctx, jobId) { cur ->
      val attempts = cur.getJSONObject("attempts")
      count = attempts.optInt(attemptKey, 0) + 1
      attempts.put(attemptKey, count)
      if (count >= MAX_ATTEMPTS) {
        cur.put(
          "result",
          JSONObject()
            .put("kind", "failed")
            .put("fileId", resultFileId ?: JSONObject.NULL)
            .put("bytesSent", bytesSent)
        )
        finished = true
      }
    } ?: return false

    if (finished) {
      TransferEventBus.emitUpdated(jobId)
      return false
    }
    try {
      Thread.sleep(2000L * count)
    } catch (_: InterruptedException) {
      return false
    }
    return !stopped && !isJobInactive()
  }

  private fun parseUploadId(body: String): Long? {
    return try {
      val obj = JSONObject(body)
      val upload = obj.optJSONObject("upload") ?: return null
      val id = upload.optLong("id", -1L)
      if (id > 0L) id else null
    } catch (_: Throwable) {
      null
    }
  }

  private fun parseUploadUnavailableIndex(body: String): Int? {
    return try {
      val obj = JSONObject(body)
      val err = obj.optJSONObject("error") ?: return null
      if (err.optString("code", "") != "upload_unavailable") return null
      val details = err.optJSONObject("details")
      details?.optInt("index", 0) ?: 0
    } catch (_: Throwable) {
      null
    }
  }

  companion object {
    private const val MAX_ATTEMPTS = 3
    private const val MAX_RESPONSE_BODY_BYTES = 2L * 1024L * 1024L
    val running = ConcurrentHashMap<String, JobRunner>()

    fun cancelActive(jobId: String): Boolean {
      val runner = running[jobId] ?: return false
      runner.stop()
      return true
    }
  }
}
