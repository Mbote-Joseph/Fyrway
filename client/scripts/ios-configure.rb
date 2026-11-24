#!/usr/bin/env ruby
# Idempotently configures client/ios/App/App.xcodeproj for Fyrway:
#  - adds the in-app Capacitor plugins (FyrwayAlarmPlugin, FyrwaySecureStoragePlugin, FyrwayBridgeViewController)
#  - iOS 15.0 deployment target, bundle id app.fyrway.mobile, version 1.0.0 (1)
#  - weak-links AlarmKit/ActivityKit/AppIntents so iOS 15–25 devices still launch (AlarmKit is iOS 26+)
# usage: ruby scripts/ios-configure.rb   (uses the xcodeproj gem bundled with CocoaPods)
require 'xcodeproj'

root = File.expand_path('../ios/App', __dir__)
project = Xcodeproj::Project.open(File.join(root, 'App.xcodeproj'))
target = project.targets.find { |t| t.name == 'App' } or abort 'App target not found'
group = project.main_group.find_subpath('App', false) or abort 'App group not found'

%w[FyrwayAlarmPlugin.swift FyrwaySecureStoragePlugin.swift FyrwayBridgeViewController.swift].each do |f|
  next if group.files.any? { |r| r.path == f }
  ref = group.new_reference(f)
  target.source_build_phase.add_file_reference(ref, true)
  puts "added #{f}"
end

# Reminder sound (scripts/make-reminder-sound.py), at the bundle root where iOS looks for it.
unless group.files.any? { |r| r.path == 'fyrway_reminder.wav' }
  target.resources_build_phase.add_file_reference(group.new_reference('fyrway_reminder.wav'), true)
  puts 'added fyrway_reminder.wav'
end

target.build_configurations.each do |c|
  s = c.build_settings
  s['IPHONEOS_DEPLOYMENT_TARGET'] = '15.0'
  s['PRODUCT_BUNDLE_IDENTIFIER'] = 'app.fyrway.mobile'
  s['MARKETING_VERSION'] = '1.0.0'
  s['CURRENT_PROJECT_VERSION'] = '1'
  s['TARGETED_DEVICE_FAMILY'] = '1,2'
  s['INFOPLIST_KEY_CFBundleDisplayName'] = 'Fyrway'
  s['ASSETCATALOG_COMPILER_APPICON_NAME'] = 'AppIcon'
  s['ASSETCATALOG_COMPILER_INCLUDE_ALL_APPICON_ASSETS'] = 'YES'
  flags = Array(s['OTHER_LDFLAGS'] || ['$(inherited)'])
  flags = flags.flat_map { |x| x.split(' ') }
  %w[AlarmKit ActivityKit AppIntents].each do |fw|
    flags += ['-weak_framework', fw] unless flags.each_cons(2).include?(['-weak_framework', fw])
  end
  s['OTHER_LDFLAGS'] = flags
end
project.build_configurations.each { |c| c.build_settings['IPHONEOS_DEPLOYMENT_TARGET'] = '15.0' }
project.save
puts 'App.xcodeproj configured'
