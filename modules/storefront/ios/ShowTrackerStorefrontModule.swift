import ExpoModulesCore
import Foundation
import StoreKit

public final class ShowTrackerStorefrontModule: Module {
  public func definition() -> ModuleDefinition {
    Name("ShowTrackerStorefront")

    Constant("version") {
      Bundle.main.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String ?? ""
    }

    AsyncFunction("countryCode") { () async -> String? in
      let storefront = await Storefront.current
      return storefront?.countryCode
    }
  }
}
