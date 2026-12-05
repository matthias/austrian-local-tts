#!/bin/sh
# Builds apps/swift/Vendor/onnxruntime.xcframework (iOS device, iOS simulator, macOS arm64) from Microsoft's official NuGet
# package Microsoft.ML.OnnxRuntime (MIT). The NuGet package carries the same static iOS framework as the CocoaPods pod
# onnxruntime-c, and a macOS dylib, which is wrapped here as a framework. Run once before building the package:
#
#     apps/swift/scripts/fetch-onnxruntime.sh
#
# (download.onnxruntime.ai, where the pod archive lives, served a certificate for another host on 2026-12-03, and
# github.com/microsoft/onnxruntime answered 404, so the NuGet feed is the source.)
set -eu
VERSION=1.32.0
SHA256=a9150bc2992cbbb6722070da9910e1ffa989a8bfc67bdd5bb8e745ca755641db
HERE=$(cd "$(dirname "$0")/.." && pwd)
OUT="$HERE/Vendor/onnxruntime.xcframework"
[ -d "$OUT" ] && { echo "$OUT exists"; exit 0; }
WORK=$(mktemp -d)
trap 'rm -rf "$WORK"' EXIT
curl -sSfL -o "$WORK/ort.nupkg" "https://api.nuget.org/v3-flatcontainer/microsoft.ml.onnxruntime/$VERSION/microsoft.ml.onnxruntime.$VERSION.nupkg"
echo "$SHA256  $WORK/ort.nupkg" | shasum -a 256 -c -
unzip -q "$WORK/ort.nupkg" 'runtimes/ios/native/*' 'runtimes/osx-arm64/native/*' LICENSE ThirdPartyNotices.txt -d "$WORK/n"
unzip -q "$WORK/n/runtimes/ios/native/onnxruntime.xcframework.zip" -d "$WORK/ios"
IOS="$WORK/ios/onnxruntime.xcframework"

modulemap() {
  mkdir -p "$1/Modules"
  printf 'framework module onnxruntime {\n  header "onnxruntime_c_api.h"\n  export *\n  link "c++"\n}\n' > "$1/Modules/module.modulemap"
}
for slice in ios-arm64 ios-arm64_x86_64-simulator; do modulemap "$IOS/$slice/onnxruntime.framework"; done

# macOS: the dylib as a versioned framework
MAC="$WORK/mac/onnxruntime.framework"
mkdir -p "$MAC/Versions/A/Headers" "$MAC/Versions/A/Resources"
cp "$WORK/n/runtimes/osx-arm64/native/libonnxruntime.dylib" "$MAC/Versions/A/onnxruntime"
install_name_tool -id @rpath/onnxruntime.framework/Versions/A/onnxruntime "$MAC/Versions/A/onnxruntime" 2>/dev/null
cp "$IOS/ios-arm64/onnxruntime.framework/Headers/"*.h "$MAC/Versions/A/Headers/"
cat > "$MAC/Versions/A/Resources/Info.plist" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
<key>CFBundleExecutable</key><string>onnxruntime</string>
<key>CFBundleIdentifier</key><string>com.microsoft.onnxruntime</string>
<key>CFBundleName</key><string>onnxruntime</string>
<key>CFBundlePackageType</key><string>FMWK</string>
<key>CFBundleShortVersionString</key><string>$VERSION</string>
<key>CFBundleVersion</key><string>$VERSION</string>
<key>MinimumOSVersion</key><string>14.0</string>
</dict></plist>
PLIST
modulemap "$MAC/Versions/A"
sed -i '' '/link "c++"/d' "$MAC/Versions/A/Modules/module.modulemap"
ln -s A "$MAC/Versions/Current"
for f in onnxruntime Headers Resources Modules; do ln -s "Versions/Current/$f" "$MAC/$f"; done
codesign -f -s - "$MAC/Versions/A/onnxruntime" 2>/dev/null

mkdir -p "$HERE/Vendor"
xcodebuild -create-xcframework \
  -framework "$IOS/ios-arm64/onnxruntime.framework" \
  -framework "$IOS/ios-arm64_x86_64-simulator/onnxruntime.framework" \
  -framework "$MAC" -output "$OUT" >/dev/null
cp "$WORK/n/LICENSE" "$HERE/Vendor/onnxruntime-LICENSE.txt"
cp "$WORK/n/ThirdPartyNotices.txt" "$HERE/Vendor/onnxruntime-ThirdPartyNotices.txt"
echo "built $OUT (ONNX Runtime $VERSION)"
