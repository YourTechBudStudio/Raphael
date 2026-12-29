package studio.yourtechbud.raphael.backgroundtransfer

import android.os.SystemClock
import java.io.BufferedInputStream
import java.io.BufferedOutputStream
import java.io.ByteArrayOutputStream
import java.io.File
import java.io.IOException
import java.io.InputStream
import java.net.InetSocketAddress
import java.net.Socket
import java.net.URL
import java.util.Locale
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicLong
import java.util.concurrent.atomic.AtomicReference
import javax.net.ssl.SNIHostName
import javax.net.ssl.SSLSocket
import javax.net.ssl.SSLSocketFactory
import kotlin.concurrent.thread

/**
 * Minimal HTTP/1.1 streaming uploader that:
 * 1. Skips any number of interim 1xx responses (including repeated `102 Processing` heartbeats),
 *    which OkHttp 4.x does not loop over.
 * 2. Reads responses concurrently with writing the request body, so an early refusal (such as
 *    `401` with `Connection: close` on a multi-megabyte upload) is captured instead of lost to
 *    EPIPE/ECONNRESET.
 * 3. Uses a unified 60-second idle watchdog: while writing, it enforces write progress without
 *    timing out the silent response reader; once writing finishes, it enforces response progress
 *    and resets on every received byte / `102` heartbeat.
 * 4. Uses `Connection: close`, never follows redirects, and verifies TLS hostnames.
 */
class Http11UploadCall(
  private val urlString: String,
  private val headers: Map<String, String>,
  private val file: File,
  private val onProgress: (Long) -> Unit
) {
  @Volatile private var activeSocket: Socket? = null
  @Volatile private var cancelled = false

  data class Response(val status: Int, val body: String)

  fun cancel() {
    cancelled = true
    closeQuietly(activeSocket)
  }

  private fun closeQuietly(socket: Socket?) {
    try {
      socket?.close()
    } catch (_: Throwable) {
    }
  }

  fun execute(): Response {
    if (cancelled) throw IOException("cancelled")
    val url = URL(urlString)
    val isHttps = url.protocol.equals("https", ignoreCase = true)
    if (!isHttps && !url.protocol.equals("http", ignoreCase = true)) {
      throw IOException("Unsupported scheme")
    }
    val host = url.host
    val port = if (url.port > 0) url.port else if (isHttps) 443 else 80
    val rawPath = buildString {
      append(if (url.path.isNullOrEmpty()) "/" else url.path)
      if (!url.query.isNullOrEmpty()) {
        append('?')
        append(url.query)
      }
    }
    val hostHeader = if ((isHttps && port == 443) || (!isHttps && port == 80)) host else "$host:$port"

    val rawSocket = Socket()
    activeSocket = rawSocket
    try {
      rawSocket.connect(InetSocketAddress(host, port), 15_000)
      // Bound the TLS handshake with a 60s socket read timeout; once the handshake succeeds,
      // switch to soTimeout = 0 so the unified watchdog below manages write/read idle timeouts.
      rawSocket.soTimeout = IDLE_TIMEOUT_MS.toInt()

      val socket: Socket = if (isHttps) {
        val sslFactory = SSLSocketFactory.getDefault() as SSLSocketFactory
        val ssl = sslFactory.createSocket(rawSocket, host, port, true) as SSLSocket
        val params = ssl.sslParameters
        params.serverNames = listOf(SNIHostName(host))
        params.endpointIdentificationAlgorithm = "HTTPS"
        ssl.sslParameters = params
        ssl.startHandshake()
        activeSocket = ssl
        ssl
      } else {
        rawSocket
      }
      socket.soTimeout = 0

      val earlyResponse = AtomicReference<Response?>(null)
      val readerError = AtomicReference<Throwable?>(null)
      val writeDone = AtomicBoolean(false)
      val readerDone = AtomicBoolean(false)
      val timedOut = AtomicBoolean(false)
      val nowInit = SystemClock.elapsedRealtime()
      val lastWriteMs = AtomicLong(nowInit)
      val lastReadMs = AtomicLong(nowInit)

      // Concurrent reader captures early refusals (e.g. 401 before body finishes) and skips 1xx.
      val readerThread = thread(name = "raphael-http11-read") {
        try {
          val input = BufferedInputStream(socket.getInputStream(), 16 * 1024)
          while (!cancelled) {
            val statusLine = readAsciiLine(input, lastReadMs)
              ?: throw IOException("Unexpected EOF reading status line")
            val status = parseStatusCode(statusLine)
            val respHeaders = mutableMapOf<String, String>()
            while (true) {
              val line = readAsciiLine(input, lastReadMs)
                ?: throw IOException("Unexpected EOF reading headers")
              if (line.isEmpty()) break
              val colon = line.indexOf(':')
              if (colon > 0) {
                val name = line.substring(0, colon).trim().lowercase(Locale.ROOT)
                val value = line.substring(colon + 1).trim()
                respHeaders[name] = value
              }
            }
            // Skip any number of interim 1xx responses (100 Continue, 102 Processing, 103 Early Hints).
            // Each interim response has already updated lastReadMs, resetting the post-write wait.
            if (status in 100..199) {
              continue
            }
            val bodyBytes = readResponseBody(input, respHeaders, lastReadMs)
            earlyResponse.set(Response(status, String(bodyBytes, Charsets.UTF_8)))
            // Stop any still-running body write promptly once the final response is read.
            if (!writeDone.get()) {
              closeQuietly(socket)
            }
            return@thread
          }
        } catch (t: Throwable) {
          readerError.set(t)
        } finally {
          readerDone.set(true)
        }
      }

      // Unified watchdog:
      // - While writing (!writeDone): fails if no write progress for 60s.
      // - After writing (writeDone): fails if no response bytes / 102 heartbeats for 60s.
      val watchdogThread = thread(name = "raphael-http11-watchdog") {
        while (!cancelled && !readerDone.get() && earlyResponse.get() == null) {
          val now = SystemClock.elapsedRealtime()
          val stalled = if (!writeDone.get()) {
            now - lastWriteMs.get() >= IDLE_TIMEOUT_MS
          } else {
            now - lastReadMs.get() >= IDLE_TIMEOUT_MS
          }
          if (stalled) {
            timedOut.set(true)
            closeQuietly(socket)
            return@thread
          }
          try {
            Thread.sleep(1000)
          } catch (_: InterruptedException) {
            return@thread
          }
        }
      }

      var writeFailure: IOException? = null
      try {
        val fileLength = file.length()
        val out = BufferedOutputStream(socket.getOutputStream(), 64 * 1024)
        val head = StringBuilder()
        head.append("POST ").append(rawPath).append(" HTTP/1.1\r\n")
        head.append("Host: ").append(hostHeader).append("\r\n")
        head.append("Connection: close\r\n")
        head.append("Content-Length: ").append(fileLength).append("\r\n")
        for ((k, v) in headers) {
          if (
            k.equals("host", ignoreCase = true) ||
            k.equals("connection", ignoreCase = true) ||
            k.equals("content-length", ignoreCase = true) ||
            k.equals("transfer-encoding", ignoreCase = true)
          ) continue
          head.append(k).append(": ").append(v).append("\r\n")
        }
        head.append("\r\n")
        out.write(head.toString().toByteArray(Charsets.ISO_8859_1))
        lastWriteMs.set(SystemClock.elapsedRealtime())

        var sent = 0L
        var lastEmit = 0L
        val buf = ByteArray(64 * 1024)
        file.inputStream().use { input ->
          while (true) {
            if (cancelled || earlyResponse.get() != null) break
            val n = input.read(buf)
            if (n < 0) break
            out.write(buf, 0, n)
            lastWriteMs.set(SystemClock.elapsedRealtime())
            sent += n
            val now = SystemClock.elapsedRealtime()
            if (sent == fileLength || now - lastEmit >= 250L) {
              lastEmit = now
              onProgress(sent)
            }
          }
        }
        if (fileLength == 0L && earlyResponse.get() == null) onProgress(0L)
        if (!cancelled && earlyResponse.get() == null) {
          out.flush()
          lastWriteMs.set(SystemClock.elapsedRealtime())
        }
      } catch (e: IOException) {
        writeFailure = e
      } finally {
        // Start the post-write response idle window from the moment writing completes.
        val doneAt = SystemClock.elapsedRealtime()
        lastReadMs.updateAndGet { prev -> if (prev > doneAt) prev else doneAt }
        writeDone.set(true)
      }

      // Wait until the reader finishes (bounded by the post-write idle watchdog or cancellation,
      // not a fixed total duration, so multi-minute 102 heartbeat streams succeed).
      try {
        readerThread.join()
      } catch (_: InterruptedException) {
        closeQuietly(socket)
        throw IOException("Interrupted waiting for response")
      } finally {
        watchdogThread.interrupt()
      }

      earlyResponse.get()?.let { return it }
      if (timedOut.get()) throw IOException("Upload timed out")
      if (cancelled) throw IOException("cancelled")
      readerError.get()?.let { err ->
        if (err is IOException) throw err
        throw IOException(err.message ?: "Response read failed", err)
      }
      if (writeFailure != null) throw writeFailure
      throw IOException("No HTTP response received")
    } finally {
      closeQuietly(activeSocket)
      activeSocket = null
    }
  }

  private fun parseStatusCode(statusLine: String): Int {
    val parts = statusLine.split(' ')
    if (parts.size < 2) throw IOException("Malformed HTTP status line")
    return parts[1].toIntOrNull() ?: throw IOException("Invalid HTTP status code")
  }

  private fun readAsciiLine(input: InputStream, lastReadMs: AtomicLong): String? {
    val buf = ByteArrayOutputStream(128)
    var prev = -1
    var sawAny = false
    while (true) {
      val b = input.read()
      if (b < 0) {
        return if (!sawAny) null else String(buf.toByteArray(), Charsets.ISO_8859_1)
      }
      lastReadMs.set(SystemClock.elapsedRealtime())
      sawAny = true
      if (b == '\n'.code) {
        val bytes = buf.toByteArray()
        val len = if (prev == '\r'.code && bytes.isNotEmpty()) bytes.size - 1 else bytes.size
        return String(bytes, 0, len, Charsets.ISO_8859_1)
      }
      if (buf.size() >= MAX_HEADER_LINE_BYTES) {
        throw IOException("HTTP header line exceeds limit")
      }
      buf.write(b)
      prev = b
    }
  }

  private fun readResponseBody(
    input: InputStream,
    headers: Map<String, String>,
    lastReadMs: AtomicLong
  ): ByteArray {
    val te = headers["transfer-encoding"]?.lowercase(Locale.ROOT)
    if (te != null && te.contains("chunked")) {
      return readChunkedBody(input, lastReadMs)
    }
    val cl = headers["content-length"]?.toLongOrNull()
    if (cl != null && cl >= 0L) {
      if (cl > MAX_RESPONSE_BODY_BYTES) {
        throw IOException("Response body exceeds limit")
      }
      val out = ByteArrayOutputStream(cl.coerceAtMost(1024 * 1024).toInt())
      val buf = ByteArray(8192)
      var remaining = cl
      while (remaining > 0L) {
        val toRead = minOf(buf.size.toLong(), remaining).toInt()
        val n = input.read(buf, 0, toRead)
        if (n < 0) throw IOException("Unexpected EOF in response body")
        lastReadMs.set(SystemClock.elapsedRealtime())
        out.write(buf, 0, n)
        remaining -= n
      }
      return out.toByteArray()
    }
    val out = ByteArrayOutputStream()
    val buf = ByteArray(8192)
    var total = 0L
    while (true) {
      val n = input.read(buf)
      if (n < 0) break
      lastReadMs.set(SystemClock.elapsedRealtime())
      total += n
      if (total > MAX_RESPONSE_BODY_BYTES) {
        throw IOException("Response body exceeds limit")
      }
      out.write(buf, 0, n)
    }
    return out.toByteArray()
  }

  private fun readChunkedBody(input: InputStream, lastReadMs: AtomicLong): ByteArray {
    val out = ByteArrayOutputStream()
    val buf = ByteArray(8192)
    var total = 0L
    while (true) {
      val sizeLine = readAsciiLine(input, lastReadMs) ?: throw IOException("Unexpected EOF in chunk size")
      val semi = sizeLine.indexOf(';')
      val hex = (if (semi >= 0) sizeLine.substring(0, semi) else sizeLine).trim()
      val size = hex.toIntOrNull(16) ?: throw IOException("Malformed chunk size")
      if (size == 0) {
        while (true) {
          val trailer = readAsciiLine(input, lastReadMs) ?: break
          if (trailer.isEmpty()) break
        }
        return out.toByteArray()
      }
      if (total + size > MAX_RESPONSE_BODY_BYTES) {
        throw IOException("Response body exceeds limit")
      }
      var remaining = size
      while (remaining > 0) {
        val n = input.read(buf, 0, minOf(buf.size, remaining))
        if (n < 0) throw IOException("Unexpected EOF in chunk data")
        lastReadMs.set(SystemClock.elapsedRealtime())
        out.write(buf, 0, n)
        total += n
        remaining -= n
      }
      readAsciiLine(input, lastReadMs)
    }
  }

  companion object {
    private const val IDLE_TIMEOUT_MS = 60_000L
    private const val MAX_HEADER_LINE_BYTES = 16 * 1024
    private const val MAX_RESPONSE_BODY_BYTES = 2L * 1024L * 1024L
  }
}
