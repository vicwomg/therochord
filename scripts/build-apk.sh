#!/bin/sh
set -eu

ROOT_DIR="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT_DIR"

BUILD_DIR="$ROOT_DIR/build"
APK_SRC="$ROOT_DIR/android/app/build/outputs/apk/release/app-release-unsigned.apk"
APK_DEST="$BUILD_DIR/therochord-unsigned.apk"

npm run build
npx cap sync android

(cd android && ./gradlew assembleRelease)

mkdir -p "$BUILD_DIR"
cp "$APK_SRC" "$APK_DEST"

echo "Built unsigned APK: $APK_DEST"
