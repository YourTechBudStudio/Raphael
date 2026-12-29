package studio.yourtechbud.raphael.backgroundtransfer

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.os.Build
import android.os.PowerManager
import androidx.core.content.ContextCompat
import kotlin.concurrent.thread

object UploadNotifications {
  const val CHANNEL_ID = "raphael_uploads"
  const val PROGRESS_ID = 4101
  const val PAUSED_ID = 4102

  private fun ensureChannel(ctx: Context) {
    if (Build.VERSION.SDK_INT >= 26) {
      val nm = ctx.getSystemService(NotificationManager::class.java)
      nm.createNotificationChannel(
        NotificationChannel(CHANNEL_ID, "Uploads", NotificationManager.IMPORTANCE_LOW)
      )
    }
  }

  private fun launchPendingIntent(ctx: Context): PendingIntent? {
    val intent = ctx.packageManager.getLaunchIntentForPackage(ctx.packageName) ?: return null
    return PendingIntent.getActivity(ctx, 0, intent, PendingIntent.FLAG_IMMUTABLE)
  }

  fun progress(ctx: Context, text: String, percent: Int): Notification {
    ensureChannel(ctx)
    val builder = if (Build.VERSION.SDK_INT >= 26) {
      Notification.Builder(ctx, CHANNEL_ID)
    } else {
      @Suppress("DEPRECATION")
      Notification.Builder(ctx)
    }
    if (Build.VERSION.SDK_INT >= 31) {
      builder.setForegroundServiceBehavior(Notification.FOREGROUND_SERVICE_IMMEDIATE)
    }
    launchPendingIntent(ctx)?.let { builder.setContentIntent(it) }
    return builder
      .setSmallIcon(android.R.drawable.stat_sys_upload)
      .setContentTitle("Uploading")
      .setContentText(text)
      .setProgress(100, percent.coerceIn(0, 100), false)
      .setOngoing(true)
      .setOnlyAlertOnce(true)
      .build()
  }

  fun postPaused(ctx: Context) {
    ensureChannel(ctx)
    val builder = if (Build.VERSION.SDK_INT >= 26) {
      Notification.Builder(ctx, CHANNEL_ID)
    } else {
      @Suppress("DEPRECATION")
      Notification.Builder(ctx)
    }
    launchPendingIntent(ctx)?.let { builder.setContentIntent(it) }
    val notification = builder
      .setSmallIcon(android.R.drawable.stat_sys_warning)
      .setContentTitle("Upload paused")
      .setContentText("Upload paused. Open Raphael to continue.")
      .setAutoCancel(true)
      .build()
    ctx.getSystemService(NotificationManager::class.java).notify(PAUSED_ID, notification)
  }

  fun clearPaused(ctx: Context) {
    ctx.getSystemService(NotificationManager::class.java).cancel(PAUSED_ID)
  }
}

class UploadService : Service() {
  private val lock = Any()
  private var lastStartId = 0
  private var worker: Thread? = null
  @Volatile private var current: JobRunner? = null
  @Volatile private var ending = false
  private var wakeLock: PowerManager.WakeLock? = null

  override fun onBind(intent: Intent?) = null

  override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
    val notification = UploadNotifications.progress(this, "Uploading", 0)
    val startedForeground = try {
      if (Build.VERSION.SDK_INT >= 29) {
        startForeground(
          UploadNotifications.PROGRESS_ID,
          notification,
          ServiceInfo.FOREGROUND_SERVICE_TYPE_DATA_SYNC
        )
      } else {
        startForeground(UploadNotifications.PROGRESS_ID, notification)
      }
      true
    } catch (_: IllegalStateException) {
      false
    }

    if (!startedForeground) {
      if (JournalStore.pending(this).isNotEmpty()) {
        UploadNotifications.postPaused(this)
      }
      stopSelf()
      return START_NOT_STICKY
    }

    UploadNotifications.clearPaused(this)

    synchronized(lock) {
      lastStartId = startId
      if (worker == null && !ending) {
        worker = thread(name = "raphael-bg-upload") { work() }
      }
    }
    return START_STICKY
  }

  private fun work() {
    val pm = getSystemService(PowerManager::class.java)
    wakeLock = pm.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "raphael:bgtransfer").apply {
      setReferenceCounted(false)
      acquire(6 * 3600_000L)
    }
    val nm = getSystemService(NotificationManager::class.java)
    try {
      while (!ending) {
        val seenStartId = synchronized(lock) { lastStartId }
        // Only run jobs that have a matching credential; if none do, stop the service cleanly.
        val next = JournalStore.pendingWithMatchingCredential(this).firstOrNull()
        if (next == null) {
          synchronized(lock) {
            if (seenStartId == lastStartId) {
              worker = null
              stopForeground(STOP_FOREGROUND_REMOVE)
              stopSelfResult(seenStartId)
              return
            }
          }
          continue
        }
        val jobId = next.getJSONObject("spec").getString("jobId")
        val runner = JobRunner(applicationContext, jobId) { text, percent ->
          if (!ending) {
            nm.notify(UploadNotifications.PROGRESS_ID, UploadNotifications.progress(this, text, percent))
          }
        }
        current = runner
        if (ending) runner.stop()
        try {
          runner.run()
        } catch (_: Throwable) {
          val res = org.json.JSONObject()
            .put("kind", "failed")
            .put("fileId", org.json.JSONObject.NULL)
            .put("bytesSent", true)
          val saved = try {
            JournalStore.finishActive(this, jobId, res)
          } catch (_: Throwable) {
            // Disk is full or journal is unwritable: stop cleanly rather than crashing or spinning.
            ending = true
            UploadNotifications.postPaused(this)
            synchronized(lock) {
              worker = null
            }
            stopForeground(STOP_FOREGROUND_REMOVE)
            stopSelf()
            return
          }
          if (saved) {
            TransferEventBus.emitUpdated(jobId)
          }
        } finally {
          current = null
        }
      }
    } finally {
      try {
        wakeLock?.let { if (it.isHeld) it.release() }
      } catch (_: Throwable) {
      }
      wakeLock = null
    }
  }

  override fun onTimeout(startId: Int, fgsType: Int) {
    ending = true
    current?.stop()
    UploadNotifications.postPaused(this)
    stopForeground(STOP_FOREGROUND_REMOVE)
    stopSelf()
  }

  override fun onDestroy() {
    ending = true
    current?.stop()
    super.onDestroy()
  }

  companion object {
    fun startIfWorkReady(ctx: Context) {
      if (JournalStore.pendingWithMatchingCredential(ctx).isEmpty()) return
      try {
        ContextCompat.startForegroundService(ctx, Intent(ctx, UploadService::class.java))
      } catch (_: IllegalStateException) {
        UploadNotifications.postPaused(ctx)
      }
    }
  }
}

class BootReceiver : BroadcastReceiver() {
  override fun onReceive(ctx: Context, intent: Intent) {
    val action = intent.action ?: return
    if (action != Intent.ACTION_BOOT_COMPLETED && action != Intent.ACTION_MY_PACKAGE_REPLACED) return
    val pending = JournalStore.pending(ctx)
    if (pending.isEmpty()) return
    if (action == Intent.ACTION_BOOT_COMPLETED && Build.VERSION.SDK_INT >= 35) {
      UploadNotifications.postPaused(ctx)
      return
    }
    UploadService.startIfWorkReady(ctx)
  }
}
