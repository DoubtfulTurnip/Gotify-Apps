# Gotify Apps release and maintenance guide

Gotify Apps is a modular collection of independent Gotify clients. The repository name, original source attribution, app names, and update/signing identities have different purposes: a repository rename must not change an installed app's identity or signing key.

| App | Source | Version and tag | Distribution | Identity |
| :-- | :-- | :-- | :-- | :-- |
| Gotify Notifications | Root Angular project / `src/` | `package.json` SemVer, `vX.Y.Z` | Mozilla-signed Firefox/LibreWolf XPI plus checksum | `gotify-markdown@custom` |
| Gotify Ext for Android | `android/` | `versionName` SemVer and increasing positive `versionCode` in `android/app/build.gradle.kts`, `android-vX.Y.Z` | Independently signed APK plus SHA-256 checksum | `io.github.doubtfulturnip.gotifyext` |

Browser releases continue using the existing Mozilla unlisted signing and publication workflow. Android tags are not browser tags and Android releases are not marked latest, preserving the browser's latest signed XPI. Never replace a release asset, move an existing release tag, or weaken verification to make an update compatible.

## Common acceptance process

1. Update the relevant app's native version only when it is actually ready for a release; update the change notes. Do not bump the other app solely because one changed.
2. Open a normal pull request, run the relevant unit tests and dependency/security checks, and inspect *actual* rendered screenshots before release. Keep the feature contract in [android/PARITY.md](../android/PARITY.md) current; do not treat compilation or an image mockup as device acceptance.
3. All required checks must pass. Fix unrelated dependency failures separately; never lower or bypass audit checks. Retain original third-party credits and licences.
4. Publish via the app's dedicated signing workflow, with verifiable assets and checksums from the exact reviewed commit. Confirm package identity, version, signature, tag and asset digests. No test/debug-signed APK is a release.

## Android signing activation (requires separate owner approval)

The [Android release example](../android/android-release.yml.example) is **inactive**. Native CI compiles both a debug APK for emulator verification and an aligned unsigned release APK. Only successful main-push CI can retain the unsigned release candidate. A production workflow may be activated by moving the example into `.github/workflows/android-release.yml` *after* broader native acceptance and key provisioning; the main-only workflow then triggers after successful Android CI, uses the exact verified main run/artifact, and skips an already-published version. Manual dispatch on main can retry only against a successful exact main-push Android CI run. Existing draft/tag inconsistencies fail closed for review.

1. Create a **dedicated new PKCS#12 signing identity** for this Android package, with a strong password and generic non-personal certificate subject (for example, organization Gotify Apps, common name Gotify Ext Android). Never reuse the official Gotify, GiftGoblin or browser identity/key.
2. Securely store a recoverable encrypted copy of the key and password in the owner's authorized vault/offline backup; never put a private key in source, screenshots, logs or chat. The same private key is essential for future in-place Android updates.
3. Create a protected GitHub environment named `gotify-android-release`, permitted only from the main branch. Configure environment secrets `GOTIFY_ANDROID_KEYSTORE_BASE64`, `GOTIFY_ANDROID_KEYSTORE_PASSWORD` and `GOTIFY_ANDROID_KEY_ALIAS`. Do not configure this environment for pull requests. Set the public certificate's 64-character lowercase SHA-256 fingerprint as repository Actions variable `GOTIFY_ANDROID_CERT_SHA256`; verify it independently against the intended new certificate.
4. Choose the environment approval policy explicitly. Initial signing should be inspected by the owner; once acceptance, identity and workflow are reviewed, main-only automated releases can run without a repeated manual approval if the owner prefers. No raw credential is needed by the AI or in the publishing job.
5. Activate the reviewed workflow and verify an exact successful Android CI main push before the first signed publication. Signing checks the pre-approved certificate, APK identity/versionCode/versionName, exact source SHA and checksum; publishing rechecks signature and certificate, upload digests and immutable tag.

No real signing key, secrets, release or environment change is made by the development candidate. An unsigned release build is only a CI verification artifact.

## Repository rename

The stable GitHub repository ID guard protects the existing AMO workflows when the repo name changes. Preserve the signed history, browser ID, Android signing identity and release tags. Update README links/badges and repository metadata when the coordinated rename has occurred. The existing Dependency-Track project name remains pinned temporarily so the rename does not create duplicate projects. Do not rename the historical Dependency-Track project or runner until a separately verified migration preserves its identity.

## Attribution

Browser extension: fork of StewartThomson/Gotify-Ext, originally by Stewart Thomson (upstream software licence remains unresolved; no new licence claim). Android: gotify/android, MIT, copyright 2018 Gotify; exact upstream commit and licence retained in the native folder. Original Gotify artwork and Go gopher attribution is preserved in the root README. The collection is independent/unofficial and built with substantial AI assistance.


Android-only SBOM: the hosted native CI uses the already-pinned cdxgen 12.9.3 scanner and independently checks all actual external artifacts resolved by :app:releaseRuntimeClasspath. The SBOM and coverage proof are retained as CI artifacts; no Android Dependency-Track upload occurs until a separately scoped project and credential are approved.
