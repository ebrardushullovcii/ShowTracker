import UserNotifications

@objc(ShowTrackerSceneDelegate)
final class ShowTrackerSceneDelegate: UIResponder, UIWindowSceneDelegate {
  var window: UIWindow?
  private var app: AppDelegate? { UIApplication.shared.delegate as? AppDelegate }

  func scene(
    _ scene: UIScene,
    willConnectTo session: UISceneSession,
    options connection: UIScene.ConnectionOptions
  ) {
    guard let scene = scene as? UIWindowScene, let app, let factory = app.reactNativeFactory else {
      return
    }

    if let existing = app.window {
      // A disconnected single scene can reconnect while the JS runtime is still alive.
      window = existing
      existing.windowScene = scene
      existing.makeKeyAndVisible()
    } else {
      let root = UIWindow(windowScene: scene)
      window = root
      // Expo Updates uses the app delegate's window when swapping in its root view.
      app.window = root
      var launch = app.initialOptions ?? [:]
      app.initialOptions = nil
      if let url = connection.urlContexts.first?.url {
        launch[.url] = url
      }
      if let activity = connection.userActivities.first(where: { $0.activityType == NSUserActivityTypeBrowsingWeb }) {
        launch[.userActivityDictionary] = [
          "UIApplicationLaunchOptionsUserActivityTypeKey": activity.activityType,
          "UIApplicationLaunchOptionsUserActivityKey": activity
        ]
      }
      factory.startReactNative(withModuleName: "main", in: root, launchOptions: launch.isEmpty ? nil : launch)
    }

    self.scene(scene, openURLContexts: connection.urlContexts)
    for activity in connection.userActivities {
      self.scene(scene, continue: activity)
    }
    if let response = connection.notificationResponse {
      let center = UNUserNotificationCenter.current()
      center.delegate?.userNotificationCenter?(center, didReceive: response, withCompletionHandler: {})
    }
  }

  func scene(_ scene: UIScene, openURLContexts contexts: Set<UIOpenURLContext>) {
    for context in contexts {
      var options: [UIApplication.OpenURLOptionsKey: Any] = [.openInPlace: context.options.openInPlace]
      options[.sourceApplication] = context.options.sourceApplication
      options[.annotation] = context.options.annotation
      _ = app?.application(UIApplication.shared, open: context.url, options: options)
    }
  }

  func scene(_ scene: UIScene, continue activity: NSUserActivity) {
    _ = app?.application(UIApplication.shared, continue: activity, restorationHandler: { _ in })
  }

  func sceneDidBecomeActive(_ scene: UIScene) {
    app?.applicationDidBecomeActive(UIApplication.shared)
  }

  func sceneWillResignActive(_ scene: UIScene) {
    app?.applicationWillResignActive(UIApplication.shared)
  }

  func sceneDidEnterBackground(_ scene: UIScene) {
    app?.applicationDidEnterBackground(UIApplication.shared)
  }

  func sceneWillEnterForeground(_ scene: UIScene) {
    app?.applicationWillEnterForeground(UIApplication.shared)
  }

  func sceneDidDisconnect(_ scene: UIScene) {
    window = nil
  }
}
