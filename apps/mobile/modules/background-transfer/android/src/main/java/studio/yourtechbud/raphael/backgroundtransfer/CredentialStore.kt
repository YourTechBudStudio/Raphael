package studio.yourtechbud.raphael.backgroundtransfer

import android.content.Context
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import android.util.AtomicFile
import android.util.Base64
import org.json.JSONObject
import java.io.File
import java.security.KeyStore
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec

data class StoredCredential(
  val endpoint: String,
  val apiKey: String
)

object CredentialStore {
  private const val KEYSTORE_PROVIDER = "AndroidKeyStore"
  private const val KEY_ALIAS = "raphael_bgtransfer_credential_key"
  private const val TRANSFORMATION = "AES/GCM/NoPadding"
  private const val GCM_TAG_BITS = 128

  private val lock = Any()

  fun normalizeEndpoint(raw: String): String {
    var s = raw.trim()
    while (s.endsWith("/")) {
      s = s.dropLast(1)
    }
    return s
  }

  private fun credFile(ctx: Context): File {
    val dir = File(ctx.noBackupFilesDir, "raphael-background-transfer").apply { mkdirs() }
    return File(dir, "credential.enc")
  }

  private fun getOrCreateKey(): SecretKey {
    val ks = KeyStore.getInstance(KEYSTORE_PROVIDER).apply { load(null) }
    val existing = ks.getKey(KEY_ALIAS, null) as? SecretKey
    if (existing != null) return existing
    val gen = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, KEYSTORE_PROVIDER)
    val spec = KeyGenParameterSpec.Builder(
      KEY_ALIAS,
      KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT
    )
      .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
      .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
      .setKeySize(256)
      .build()
    gen.init(spec)
    return gen.generateKey()
  }

  fun set(ctx: Context, endpoint: String, apiKey: String) {
    synchronized(lock) {
      val payload = JSONObject()
        .put("endpoint", normalizeEndpoint(endpoint))
        .put("apiKey", apiKey)
        .toString()
        .toByteArray(Charsets.UTF_8)
      val cipher = Cipher.getInstance(TRANSFORMATION)
      cipher.init(Cipher.ENCRYPT_MODE, getOrCreateKey())
      val iv = cipher.iv
      val ciphertext = cipher.doFinal(payload)
      val envelope = JSONObject()
        .put("iv", Base64.encodeToString(iv, Base64.NO_WRAP))
        .put("ct", Base64.encodeToString(ciphertext, Base64.NO_WRAP))
        .toString()
        .toByteArray(Charsets.UTF_8)

      val af = AtomicFile(credFile(ctx))
      val out = af.startWrite()
      try {
        out.write(envelope)
        af.finishWrite(out)
      } catch (t: Throwable) {
        af.failWrite(out)
        throw t
      }
    }
  }

  fun clear(ctx: Context) {
    synchronized(lock) {
      credFile(ctx).delete()
    }
  }

  fun get(ctx: Context): StoredCredential? {
    synchronized(lock) {
      val file = credFile(ctx)
      if (!file.exists()) return null
      return try {
        val raw = AtomicFile(file).readFully()
        val envelope = JSONObject(String(raw, Charsets.UTF_8))
        val iv = Base64.decode(envelope.getString("iv"), Base64.NO_WRAP)
        val ct = Base64.decode(envelope.getString("ct"), Base64.NO_WRAP)
        val ks = KeyStore.getInstance(KEYSTORE_PROVIDER).apply { load(null) }
        val key = ks.getKey(KEY_ALIAS, null) as? SecretKey ?: return null
        val cipher = Cipher.getInstance(TRANSFORMATION)
        cipher.init(Cipher.DECRYPT_MODE, key, GCMParameterSpec(GCM_TAG_BITS, iv))
        val plaintext = String(cipher.doFinal(ct), Charsets.UTF_8)
        val obj = JSONObject(plaintext)
        val endpoint = obj.optString("endpoint", "")
        val apiKey = obj.optString("apiKey", "")
        if (endpoint.isEmpty() || apiKey.isEmpty()) null else StoredCredential(endpoint, apiKey)
      } catch (_: Throwable) {
        null
      }
    }
  }

  fun matchingApiKey(ctx: Context, jobEndpoint: String, requestUrl: String): String? {
    val cred = get(ctx) ?: return null
    val normalizedJob = normalizeEndpoint(jobEndpoint)
    if (normalizedJob != cred.endpoint) return null
    if (requestUrl != cred.endpoint && !requestUrl.startsWith("${cred.endpoint}/")) return null
    return cred.apiKey
  }

  fun hasMatchingCredential(ctx: Context, jobEndpoint: String): Boolean {
    val cred = get(ctx) ?: return false
    return normalizeEndpoint(jobEndpoint) == cred.endpoint
  }
}
