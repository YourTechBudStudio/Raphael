package studio.yourtechbud.raphael.backgroundtransfer

import android.Manifest
import android.content.Context
import android.content.pm.PackageManager
import android.os.Build
import androidx.core.app.ActivityCompat
import androidx.core.content.ContextCompat
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import kotlin.concurrent.thread

class BackgroundTransferModule : Module() {
  private val ctx: Context
    get() = appContext.reactContext!!.applicationContext

  private fun maybeRequestNotificationPermissionOnce() {
    if (Build.VERSION.SDK_INT < 33) return
    val activity = appContext.currentActivity ?: return
    val prefs = ctx.getSharedPreferences("raphael_bgtransfer_prefs", Context.MODE_PRIVATE)
    if (prefs.getBoolean("notif_requested", false)) return
    prefs.edit().putBoolean("notif_requested", true).apply()
    val granted = ContextCompat.checkSelfPermission(
      ctx,
      Manifest.permission.POST_NOTIFICATIONS
    ) == PackageManager.PERMISSION_GRANTED
    if (!granted) {
      activity.runOnUiThread {
        ActivityCompat.requestPermissions(
          activity,
          arrayOf(Manifest.permission.POST_NOTIFICATIONS),
          4109
        )
      }
    }
  }

  override fun definition() = ModuleDefinition {
    Name("RaphaelBackgroundTransfer")

    Events("onChange")

    OnStartObserving {
      TransferEventBus.listener = { payload ->
        sendEvent("onChange", payload)
      }
    }

    OnStopObserving {
      TransferEventBus.listener = null
    }

    OnActivityEntersForeground {
      thread(name = "raphael-bg-resume") {
        UploadService.startIfWorkReady(ctx)
      }
    }

    AsyncFunction("setCredential") { endpoint: String, apiKey: String ->
      CredentialStore.set(ctx, endpoint, apiKey)
      UploadService.startIfWorkReady(ctx)
    }

    AsyncFunction("clearCredential") {
      CredentialStore.clear(ctx)
    }

    AsyncFunction("enqueue") { jobJson: String ->
      JournalStore.enqueue(ctx, jobJson)
      maybeRequestNotificationPermissionOnce()
      UploadService.startIfWorkReady(ctx)
    }

    AsyncFunction("cancel") { jobId: String ->
      // Atomically persist cancelled=true and terminal result before stopping any active runner.
      val transitioned = JournalStore.cancel(ctx, jobId)
      JobRunner.cancelActive(jobId)
      if (transitioned) {
        TransferEventBus.emitUpdated(jobId)
      }
    }

    AsyncFunction("jobs") {
      JournalStore.projectAllJson(ctx)
    }

    AsyncFunction("acknowledge") { jobId: String ->
      JournalStore.acknowledge(ctx, jobId)
    }

    AsyncFunction("resume") {
      UploadService.startIfWorkReady(ctx)
    }

    AsyncFunction("beginGracePeriod") { _: String ->
      null as String?
    }

    AsyncFunction("endGracePeriod") { _: String ->
      Unit
    }
  }
}
