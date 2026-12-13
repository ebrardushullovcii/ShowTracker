Pod::Spec.new do |s|
  s.name = 'ShowTrackerStorefront'
  s.version = '1.0.0'
  s.summary = 'Read the active App Store storefront for ShowTracker updates'
  s.homepage = 'https://github.com/ebrardushullovcii/ShowTracker'
  s.license = { :type => 'MIT' }
  s.author = 'ShowTracker'
  s.platform = :ios, '15.1'
  s.source = { :path => '.' }
  s.static_framework = true
  s.dependency 'ExpoModulesCore'
  s.frameworks = 'StoreKit'
  s.source_files = '**/*.swift'
end
