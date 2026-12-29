Pod::Spec.new do |s|
  s.name           = 'BackgroundTransfer'
  s.version        = '1.0.0'
  s.summary        = 'Raphael native background uploader'
  s.description    = 'Uploads staged files and sends the final create request in the background.'
  s.homepage       = 'https://github.com/YourTechBudStudio/Raphael'
  s.license        = 'UNLICENSED'
  s.author         = 'Raphael'
  s.source         = { :path => '.' }
  s.platform       = :ios, '15.1'
  s.swift_version  = '5.9'
  s.source_files   = '**/*.swift'
  s.dependency     'ExpoModulesCore'
end
