import ExpoModulesCore
import UIKit

public final class BackgroundTransferAppDelegateSubscriber: ExpoAppDelegateSubscriber {
  public func application(
    _ application: UIApplication,
    didFinishLaunchingWithOptions launchOptions: [UIApplication.LaunchOptionsKey: Any]? = nil
  ) -> Bool {
    // Reconnect any in-flight background sessions on process launch (including headless background launches).
    BackgroundTransferEngine.shared.resume {}
    return true
  }

  public static func owns(_ identifier: String) -> Bool {
    BackgroundTransferEngine.ownsSessionIdentifier(identifier)
  }

  public static func handle(
    _ application: UIApplication,
    identifier: String,
    completionHandler: @escaping () -> Void
  ) {
    BackgroundTransferEngine.shared.handleBackgroundSession(
      identifier: identifier,
      completionHandler: completionHandler
    )
  }
}

public final class BackgroundTransferModule: Module {
  public func definition() -> ModuleDefinition {
    Name("RaphaelBackgroundTransfer")

    Events("onChange")

    OnStartObserving {
      BackgroundTransferEngine.shared.onChangeCallback = { [weak self] payload in
        self?.sendEvent("onChange", payload)
      }
    }

    OnStopObserving {
      BackgroundTransferEngine.shared.onChangeCallback = nil
    }

    AsyncFunction("setCredential") { (endpoint: String, apiKey: String, promise: Promise) in
      BackgroundTransferEngine.shared.setCredential(endpoint: endpoint, apiKey: apiKey) { error in
        if let error {
          promise.reject(error)
        } else {
          promise.resolve(nil)
        }
      }
    }

    AsyncFunction("clearCredential") { (promise: Promise) in
      BackgroundTransferEngine.shared.clearCredential {
        promise.resolve(nil)
      }
    }

    AsyncFunction("enqueue") { (jobJson: String, promise: Promise) in
      BackgroundTransferEngine.shared.enqueue(jobJson: jobJson) { error in
        if let error {
          promise.reject(error)
        } else {
          promise.resolve(nil)
        }
      }
    }

    AsyncFunction("cancel") { (jobId: String, promise: Promise) in
      BackgroundTransferEngine.shared.cancel(jobId: jobId) {
        promise.resolve(nil)
      }
    }

    AsyncFunction("jobs") { (promise: Promise) in
      BackgroundTransferEngine.shared.jobsJson { json in
        promise.resolve(json)
      }
    }

    AsyncFunction("acknowledge") { (jobId: String, promise: Promise) in
      BackgroundTransferEngine.shared.acknowledge(jobId: jobId) {
        promise.resolve(nil)
      }
    }

    AsyncFunction("resume") { (promise: Promise) in
      BackgroundTransferEngine.shared.resume {
        promise.resolve(nil)
      }
    }

    AsyncFunction("beginGracePeriod") { (name: String, promise: Promise) in
      BackgroundTransferEngine.shared.beginGracePeriod(name: name) { token in
        promise.resolve(token)
      }
    }

    AsyncFunction("endGracePeriod") { (token: String, promise: Promise) in
      BackgroundTransferEngine.shared.endGracePeriod(token: token) {
        promise.resolve(nil)
      }
    }
  }
}
