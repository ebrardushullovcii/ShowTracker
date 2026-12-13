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
  private let material = UIVisualEffectView(effect: UIBlurEffect(style: .systemThinMaterialDark))
  private let feather = UIView()
  private let gradient = CAGradientLayer()

  required init(appContext: AppContext? = nil) {
    super.init(appContext: appContext)
    isUserInteractionEnabled = false
    material.contentView.backgroundColor = UIColor(white: 0.035, alpha: 0.18)
    gradient.colors = [1, 1, 0.82, 0.36, 0].map { UIColor(white: 0, alpha: CGFloat($0)).cgColor }
    gradient.locations = [0, 0.60, 0.70, 0.82, 1]
    feather.layer.addSublayer(gradient)
    addSubview(material)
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
