#!/usr/bin/env bash
set -euo pipefail
mode="${1:?unsigned or signed}"
apk="${2:?APK path}"
version="${3:?version name}"
code="${4:?version code}"
tools="$ANDROID_HOME/build-tools/36.0.0"
[[ "$version" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ && "$code" =~ ^[1-9][0-9]*$ ]]
test -s "$apk"
unzip -tq "$apk"
"$tools/zipalign" -c -P 16 4 "$apk"
badging="$("$tools/aapt" dump badging "$apk")"
grep -F "package: name='io.github.doubtfulturnip.gotifyext' versionCode='$code' versionName='$version'" <<< "$badging"
if [[ "$mode" = unsigned ]]; then
  if "$tools/apksigner" verify "$apk" >/dev/null 2>&1; then
    echo "Unexpected signing certificate in unsigned candidate" >&2
    exit 1
  fi
elif [[ "$mode" = signed ]]; then
  expected="${5:?trusted certificate SHA-256}"
  [[ "${expected,,}" =~ ^[0-9a-f]{64}$ ]]
  result="$("$tools/apksigner" verify --verbose --print-certs "$apk")"
  grep -Fx 'Number of signers: 1' <<< "$result"
  actual="$(sed -n 's/^Signer #1 certificate SHA-256 digest: //p' <<< "$result")"
  test "${actual,,}" = "${expected,,}"
else
  echo "Unknown APK verification mode" >&2
  exit 1
fi
