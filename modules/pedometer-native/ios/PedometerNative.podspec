Pod::Spec.new do |s|
  s.name           = 'PedometerNative'
  s.version        = '0.1.0'
  s.summary        = 'Local Expo native module wrapping Apple Core Motion CMPedometer.'
  s.description    = 'Provides capability detection, permission checks, live CMPedometer updates, and historical pedometer queries.'
  s.license        = 'MIT'
  s.author         = 'Pedometer'
  s.homepage       = 'https://localhost/pedometer-native'
  s.platforms      = { :ios => '15.1' }
  s.swift_version  = '5.9'
  s.source         = { :git => '' }
  s.static_framework = true

  s.dependency 'ExpoModulesCore'
  s.frameworks = 'CoreMotion'

  s.source_files = "**/*.{h,m,mm,swift}"
end
