import ExpoModulesCore
import UIKit

public final class TitleMaterialModule: Module {
  public func definition() -> ModuleDefinition {
    Name("ShowTrackerTitleMaterial")
    View(TitleMaterialView.self) {}
  }
}

// UIKit's scroll edge can stop at the status bar when the title is drawn
// outside the navigation item. Soften the content behind the entire label.
private final class TitleMaterialView: ExpoView {
  private let material = UIVisualEffectView(effect: nil)
  private var blur: UIViewPropertyAnimator?
  private let feather = UIView()
  private let gradient = CAGradientLayer()

  required init(appContext: AppContext? = nil) {
    super.init(appContext: appContext)
    isUserInteractionEnabled = false
    material.contentView.backgroundColor = UIColor(white: 0.035, alpha: 0.12)
    gradient.colors = [1, 1, 0.86, 0.46, 0.12, 0].map { UIColor(white: 0, alpha: CGFloat($0)).cgColor }
    gradient.locations = [0, 0.54, 0.64, 0.75, 0.88, 1]
    feather.layer.addSublayer(gradient)
    addSubview(material)
  }

  override func didMoveToWindow() {
    super.didMoveToWindow()
    blur?.stopAnimation(true)
    blur = nil
    for notification in [UIApplication.didBecomeActiveNotification,
                         UIAccessibility.reduceTransparencyStatusDidChangeNotification] {
      NotificationCenter.default.removeObserver(self, name: notification, object: nil)
      if window != nil {
        NotificationCenter.default.addObserver(self, selector: #selector(updateBlur), name: notification, object: nil)
      }
    }
    if window != nil { updateBlur() }
  }

  // Keep the material at full opacity for UIKit's live sampling. Holding
  // the effect partway to its final radius lets the art retain its detail.
  @objc private func updateBlur() {
    blur?.stopAnimation(true)
    blur = nil
    let effect = UIBlurEffect(style: .systemThinMaterialDark)
    guard #available(iOS 26.0, *), !UIAccessibility.isReduceTransparencyEnabled else {
      material.effect = effect
      return
    }
    material.effect = nil
    let animator = UIViewPropertyAnimator(duration: 1, curve: .linear) { [weak self] in
      self?.material.effect = effect
    }
    animator.pauseAnimation()
    animator.fractionComplete = 0.42
    blur = animator
  }

  override func layoutSubviews() {
    super.layoutSubviews()
    guard !bounds.isEmpty, material.frame != bounds else { return }
    material.frame = bounds
    feather.frame = material.bounds
    gradient.frame = feather.bounds
    // UIKit copies the mask. Apply it to the effect itself at its final size.
    material.mask = feather
  }
}
