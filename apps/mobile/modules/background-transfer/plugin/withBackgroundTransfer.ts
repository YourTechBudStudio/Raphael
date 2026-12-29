/**
 * Expo config plugin for the local `background-transfer` native module.
 *
 * - iOS: wires `handleEventsForBackgroundURLSession` directly in `AppDelegate` (Expo's subscriber
 *   fan-out never invokes UIKit's completion handler), adopts `UIScene` (`SceneDelegate` +
 *   `UIApplicationSceneManifest`) so background relaunches without a scene start no UI/JS and
 *   iOS 27 launches cleanly, and forwards cold-start and warm-start deep links + user activities
 *   through `SceneDelegate` so both `raphael://` links and `expo-dev-client` continue working.
 * - Android: points `android:fullBackupContent` and `android:dataExtractionRules` to
 *   `raphael_backup_rules` and `raphael_data_extraction_rules`, which preserve `expo-secure-store`'s
 *   `SecureStore` exclusions while also excluding `raphael-staging`.
 */

import {
  AndroidConfig,
  type ConfigPlugin,
  withAndroidManifest,
  withAppDelegate,
  withInfoPlist,
} from 'expo/config-plugins.js';

const APP_DELEGATE_MARKER = '// raphael:background-transfer';

export const applyIosAppDelegate = (contents: string): string => {
  if (contents.includes(APP_DELEGATE_MARKER)) {
    return contents;
  }

  let next = contents;

  // 1. Import the local Swift pod.
  if (!next.includes('internal import BackgroundTransfer')) {
    next = next.replace(
      'internal import Expo',
      'internal import Expo\ninternal import BackgroundTransfer',
    );
  }

  // 2. Store launchOptions on AppDelegate and defer React Native startup to SceneDelegate so
  //    background URLSession relaunches without a scene start neither UI nor JS.
  const startBlock =
    /#if os\(iOS\) \|\| os\(tvOS\)\n\s*window = UIWindow\(frame: UIScreen\.main\.bounds\)\n\s*factory\.startReactNative\(\n\s*withModuleName: "main",\n\s*in: window,\n\s*launchOptions: launchOptions\)\n#endif/u;
  if (!startBlock.test(next)) {
    throw new Error(
      'background-transfer: AppDelegate.swift did not match expected startReactNative block',
    );
  }

  next = next.replace(
    'var window: UIWindow?',
    `var window: UIWindow?\n  var launchOptions: [UIApplication.LaunchOptionsKey: Any]? ${APP_DELEGATE_MARKER}`,
  );

  next = next.replace(startBlock, `    self.launchOptions = launchOptions`);

  // 3. Route background URLSession events directly to BackgroundTransferAppDelegateSubscriber.
  const bgHandler = `
  public override func application(
    _ application: UIApplication,
    handleEventsForBackgroundURLSession identifier: String,
    completionHandler: @escaping () -> Void
  ) {
    if BackgroundTransferAppDelegateSubscriber.owns(identifier) {
      BackgroundTransferAppDelegateSubscriber.handle(application, identifier: identifier, completionHandler: completionHandler)
      return
    }
    super.application(application, handleEventsForBackgroundURLSession: identifier, completionHandler: completionHandler)
  }

  // Linking API`;

  if (!next.includes('// Linking API')) {
    throw new Error('background-transfer: AppDelegate.swift missing // Linking API anchor');
  }
  next = next.replace('  // Linking API', bgHandler);

  // 4. Add SceneDelegate with cold-start and warm-start URL / userActivity forwarding.
  const sceneDelegate = `
class SceneDelegate: UIResponder, UIWindowSceneDelegate {
  var window: UIWindow?

  func scene(
    _ scene: UIScene,
    willConnectTo session: UISceneSession,
    options connectionOptions: UIScene.ConnectionOptions
  ) {
    guard let windowScene = scene as? UIWindowScene,
          let app = UIApplication.shared.delegate as? AppDelegate else {
      return
    }
    let w = UIWindow(windowScene: windowScene)
    self.window = w
    app.window = w

    var mergedLaunchOptions = app.launchOptions ?? [:]
    if let firstUrl = connectionOptions.urlContexts.first?.url {
      mergedLaunchOptions[.url] = firstUrl
    }
    if let firstActivity = connectionOptions.userActivities.first {
      mergedLaunchOptions[.userActivityDictionary] = [
        "UIApplicationLaunchOptionsUserActivityTypeKey": firstActivity.activityType,
        "UIApplicationLaunchOptionsUserActivityKey": firstActivity,
      ]
    }

    app.reactNativeFactory?.startReactNative(
      withModuleName: "main",
      in: w,
      launchOptions: mergedLaunchOptions.isEmpty ? nil : mergedLaunchOptions
    )

    for context in connectionOptions.urlContexts {
      _ = app.application(UIApplication.shared, open: context.url, options: [:])
    }
    for activity in connectionOptions.userActivities {
      _ = app.application(UIApplication.shared, continue: activity, restorationHandler: { _ in })
    }
  }

  func scene(_ scene: UIScene, openURLContexts URLContexts: Set<UIOpenURLContext>) {
    guard let app = UIApplication.shared.delegate as? AppDelegate else { return }
    for context in URLContexts {
      _ = app.application(UIApplication.shared, open: context.url, options: [:])
    }
  }

  func scene(_ scene: UIScene, continue userActivity: NSUserActivity) {
    guard let app = UIApplication.shared.delegate as? AppDelegate else { return }
    _ = app.application(UIApplication.shared, continue: userActivity, restorationHandler: { _ in })
  }
}

class ReactNativeDelegate: ExpoReactNativeFactoryDelegate {`;

  if (!next.includes('class ReactNativeDelegate: ExpoReactNativeFactoryDelegate {')) {
    throw new Error('background-transfer: AppDelegate.swift missing ReactNativeDelegate class');
  }
  next = next.replace('class ReactNativeDelegate: ExpoReactNativeFactoryDelegate {', sceneDelegate);

  return next;
};

const withBackgroundTransfer: ConfigPlugin = (config) => {
  config = withAppDelegate(config, (mod) => {
    if (mod.modResults.language !== 'swift') {
      throw new Error(
        `background-transfer: expected Swift AppDelegate, got ${mod.modResults.language}`,
      );
    }
    mod.modResults.contents = applyIosAppDelegate(mod.modResults.contents);
    return mod;
  });

  config = withInfoPlist(config, (mod) => {
    mod.modResults['UIApplicationSceneManifest'] = {
      UIApplicationSupportsMultipleScenes: false,
      UISceneConfigurations: {
        UIWindowSceneSessionRoleApplication: [
          {
            UISceneConfigurationName: 'main',
            UISceneDelegateClassName: '$(PRODUCT_MODULE_NAME).SceneDelegate',
          },
        ],
      },
    };
    return mod;
  });

  config = withAndroidManifest(config, (mod) => {
    const mainApplication = AndroidConfig.Manifest.getMainApplicationOrThrow(mod.modResults);
    mainApplication.$['android:fullBackupContent'] = '@xml/raphael_backup_rules';
    mainApplication.$['android:dataExtractionRules'] = '@xml/raphael_data_extraction_rules';
    return mod;
  });

  return config;
};

export default withBackgroundTransfer;
