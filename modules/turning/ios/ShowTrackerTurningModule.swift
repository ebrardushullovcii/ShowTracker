import ExpoModulesCore
import UIKit

/// Which ways the app may be held: upright, until a page asks for more.
///
/// react-native-screens has an option for this on every page. On iPhone it only
/// passes a change on when the app has to turn that very moment, so a page that
/// allows turning while the phone is upright is never heard, and every stack of
/// pages that does not mention it allows all of them. Here there is one rule for
/// the whole app, and iOS is asked to look again whenever it changes.
private enum Turning {
  static var allowed: UIInterfaceOrientationMask = .portrait

  static func change(to next: UIInterfaceOrientationMask) {
    guard next != allowed else { return }
    allowed = next
    guard #available(iOS 16.0, *) else {
      UIViewController.attemptRotationToDeviceOrientation()
      return
    }
    for case let scene as UIWindowScene in UIApplication.shared.connectedScenes {
      var page = scene.keyWindow?.rootViewController
      while let current = page {
        current.setNeedsUpdateOfSupportedInterfaceOrientations()
        page = current.presentedViewController
      }
      // Turns the app to how the phone is held, or back upright when that is no longer allowed.
      scene.requestGeometryUpdate(.iOS(interfaceOrientations: next))
    }
  }
}

public final class ShowTrackerTurningModule: Module {
  public func definition() -> ModuleDefinition {
    Name("ShowTrackerTurning")

    Function("allow") { (turning: Bool) in
      DispatchQueue.main.async {
        Turning.change(to: turning ? .allButUpsideDown : .portrait)
      }
    }
  }
}

/// iOS asks the app delegate, and Expo's passes the question on.
public final class ShowTrackerTurningSubscriber: ExpoAppDelegateSubscriber {
  public func application(
    _ application: UIApplication,
    supportedInterfaceOrientationsFor window: UIWindow?
  ) -> UIInterfaceOrientationMask {
    Turning.allowed
  }
}
