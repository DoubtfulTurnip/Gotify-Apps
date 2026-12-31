#!/usr/bin/env bash
set -euo pipefail

# GitHub-hosted Ubuntu images do not always include Android's command-line tools.
# Official pinned Linux package and SHA-256: https://developer.android.com/studio#command-tools
sdk_root="$RUNNER_TEMP/gotify-android-sdk"
archive="$RUNNER_TEMP/android-cli-15859902.zip"
mkdir -p "$sdk_root/cmdline-tools"
curl --fail --silent --show-error --location --retry 3 \
  "https://dl.google.com/android/repository/commandlinetools-linux-15859902_latest.zip" -o "$archive"
echo "4e4c464f145a7512b57d088ac6c278c03c9eea610886b35a5e0804e74eedf583  $archive" | sha256sum -c -
unzip -q "$archive" -d "$sdk_root/cmdline-tools"
mv "$sdk_root/cmdline-tools/cmdline-tools" "$sdk_root/cmdline-tools/latest"
sdkmanager="$sdk_root/cmdline-tools/latest/bin/sdkmanager"
# CI installation of official SDK packages.
set +o pipefail
yes | "$sdkmanager" --sdk_root="$sdk_root" --licenses >/dev/null
set -o pipefail
"$sdkmanager" --sdk_root="$sdk_root" "$@"
echo "ANDROID_HOME=$sdk_root" >> "$GITHUB_ENV"
echo "ANDROID_SDK_ROOT=$sdk_root" >> "$GITHUB_ENV"
printf '%s\n' "$sdk_root/cmdline-tools/latest/bin" "$sdk_root/platform-tools" "$sdk_root/emulator" >> "$GITHUB_PATH"
