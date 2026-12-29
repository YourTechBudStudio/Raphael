package studio.yourtechbud.raphael.backgroundtransfer

import android.content.Context
import android.util.AtomicFile
import org.json.JSONArray
import org.json.JSONObject
import java.io.File

object JournalStore {
  private val lock = Any()

  private fun jobsDir(ctx: Context): File =
    File(File(ctx.noBackupFilesDir, "raphael-background-transfer"), "jobs").apply { mkdirs() }

  private fun safeName(jobId: String): String = jobId.replace("/", "_")

  private fun jobFile(ctx: Context, jobId: String): File = File(jobsDir(ctx), "job-${safeName(jobId)}.json")

  fun enqueue(ctx: Context, specJson: String): JSONObject {
    synchronized(lock) {
      val spec = JSONObject(specJson)
      val jobId = spec.getString("jobId")
      val existing = readUnlocked(ctx, jobId)
      if (existing != null) return existing

      val uploads = JSONObject()
      val files = spec.getJSONArray("files")
      for (i in 0 until files.length()) {
        val f = files.getJSONObject(i)
        if (!f.isNull("uploadId")) {
          val uid = f.optLong("uploadId", -1L)
          if (uid > 0L) uploads.put(f.getString("id"), uid)
        }
      }

      val entry = JSONObject()
        .put("createdAt", System.currentTimeMillis())
        .put("spec", spec)
        .put("uploads", uploads)
        .put("attempts", JSONObject())
        .put("finalMayHaveBeenSent", false)
        .put("cancelled", false)
        .put("result", JSONObject.NULL)

      writeUnlocked(ctx, jobId, entry)
      return entry
    }
  }

  private fun readUnlocked(ctx: Context, jobId: String): JSONObject? {
    val file = jobFile(ctx, jobId)
    if (!file.exists()) return null
    return try {
      JSONObject(String(AtomicFile(file).readFully(), Charsets.UTF_8))
    } catch (_: Throwable) {
      null
    }
  }

  private fun writeUnlocked(ctx: Context, jobId: String, entry: JSONObject) {
    val af = AtomicFile(jobFile(ctx, jobId))
    val out = af.startWrite()
    try {
      out.write(entry.toString().toByteArray(Charsets.UTF_8))
      af.finishWrite(out)
    } catch (t: Throwable) {
      af.failWrite(out)
      throw t
    }
  }

  fun read(ctx: Context, jobId: String): JSONObject? {
    synchronized(lock) {
      return readUnlocked(ctx, jobId)
    }
  }

  /**
   * Atomically reads, mutates, and writes the current journal entry under `lock`.
   * Refuses to mutate if the job does not exist, is already cancelled, or already has a result.
   * Returns the updated entry if written, or `null` if refused.
   */
  fun updateActive(ctx: Context, jobId: String, mutate: (JSONObject) -> Unit): JSONObject? {
    synchronized(lock) {
      val current = readUnlocked(ctx, jobId) ?: return null
      if (current.optBoolean("cancelled", false) || !current.isNull("result")) {
        return null
      }
      mutate(current)
      writeUnlocked(ctx, jobId, current)
      return current
    }
  }

  /**
   * Atomically marks a job cancelled and writes `{ kind: "cancelled" }` as its terminal result.
   * Preserves `finalMayHaveBeenSent` and `uploads`. Returns true if this call transitioned the job.
   */
  fun cancel(ctx: Context, jobId: String): Boolean {
    synchronized(lock) {
      val current = readUnlocked(ctx, jobId) ?: return false
      if (!current.isNull("result")) return false
      current.put("cancelled", true)
      current.put("result", JSONObject().put("kind", "cancelled"))
      writeUnlocked(ctx, jobId, current)
      return true
    }
  }

  fun finishActive(ctx: Context, jobId: String, result: JSONObject): Boolean {
    synchronized(lock) {
      val current = readUnlocked(ctx, jobId) ?: return false
      if (current.optBoolean("cancelled", false) || !current.isNull("result")) return false
      current.put("result", result)
      writeUnlocked(ctx, jobId, current)
      return true
    }
  }

  fun all(ctx: Context): List<JSONObject> {
    synchronized(lock) {
      val files = jobsDir(ctx).listFiles { f -> f.name.startsWith("job-") && f.name.endsWith(".json") }
        ?: return emptyList()
      return files.mapNotNull { file ->
        try {
          JSONObject(String(AtomicFile(file).readFully(), Charsets.UTF_8))
        } catch (_: Throwable) {
          null
        }
      }.sortedBy { it.optLong("createdAt", 0L) }
    }
  }

  fun pending(ctx: Context): List<JSONObject> =
    all(ctx).filter { it.isNull("result") && !it.optBoolean("cancelled", false) }

  /**
   * Returns pending jobs whose endpoint AND next request URL match the stored credential,
   * using the exact same check `JobRunner` applies so `UploadService` never spins on a mismatch.
   */
  fun pendingWithMatchingCredential(ctx: Context): List<JSONObject> =
    pending(ctx).filter { entry ->
      val spec = entry.getJSONObject("spec")
      val endpoint = spec.optString("endpoint", "")
      val uploads = entry.getJSONObject("uploads")
      val files = spec.getJSONArray("files")
      var nextUrl: String? = null
      for (i in 0 until files.length()) {
        val f = files.getJSONObject(i)
        if (!uploads.has(f.getString("id"))) {
          nextUrl = f.getJSONObject("upload").optString("url", "")
          break
        }
      }
      if (nextUrl == null) {
        nextUrl = spec.getJSONObject("final").optString("url", "")
      }
      CredentialStore.matchingApiKey(ctx, endpoint, nextUrl) != null
    }

  fun acknowledge(ctx: Context, jobId: String) {
    synchronized(lock) {
      val entry = readUnlocked(ctx, jobId) ?: return
      if (entry.isNull("result")) return
      jobFile(ctx, jobId).delete()
    }
  }

  fun projectAllJson(ctx: Context): String {
    val array = JSONArray()
    for (entry in all(ctx)) {
      val spec = entry.getJSONObject("spec")
      val projected = JSONObject()
        .put("jobId", spec.getString("jobId"))
        .put("uploads", entry.getJSONObject("uploads"))
        .put("finalMayHaveBeenSent", entry.optBoolean("finalMayHaveBeenSent", false))
        .put("result", if (entry.isNull("result")) JSONObject.NULL else entry.getJSONObject("result"))
      array.put(projected)
    }
    return array.toString()
  }
}
