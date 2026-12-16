# Releases of the burkostya/bb fork

Two independent GitHub Actions workflows build and publish one platform each
from `main`. Every run builds its installer and publishes it as a GitHub
prerelease in the same run:

- **Release fork Android** — `fork-release-android.yml`, publishing the tag
  `fork-v<desktop-version>-<commit-prefix>-android`.
- **Release fork Linux** — `fork-release-linux.yml`, publishing the tag
  `fork-v<desktop-version>-<commit-prefix>-linux`.

```sh
gh workflow run fork-release-android.yml --repo burkostya/bb --ref main
gh workflow run fork-release-linux.yml --repo burkostya/bb --ref main
```

Each prerelease contains its installer and `SHA256SUMS`; the run also keeps the
installer as an artifact for seven days. An ordinary push to `main` does not
publish anything. The workflows do not require upstream deployment, app-store,
or signing secrets, and they do not publish to npm, Expo, or Google Play.

Obtainium users: exclude tags containing `-linux` from the source, so only
`-android` prereleases are offered as app updates.

- **Linux:** The AppImage is unsigned. Download updates manually from this
  fork's Releases page; the packaged desktop does not use the upstream updater.
  On NixOS, use `appimage-run` to launch it.
- **Android:** The debug-signed APK installs as **bb dev**
  (`app.getbb.mobile.dev`), alongside the upstream client. It runs without Metro
  and displays the UI served by the bb instance it connects to. It is not a
  Play Store build. Use `adb install -r bb-dev-android-arm64-v8a.apk` or sideload
  it on an ARM64 Android device. Its `versionName` matches the release
  version: the workflow passes `BB_MOBILE_VERSION` (the desktop package
  version) into the Expo config, so sideload trackers such as Obtainium do not
  report a phantom update.

## Android private-CA connections

This fork's Android APK trusts both system and user-installed Android CAs for
all HTTPS connections in the app. It has no bundled private CA or predefined
server host. Install the root CA from a source you trust using Android's
**Install a certificate → CA certificate** setting in the same profile that
runs bb dev. Then enter your server's HTTPS URL in bb dev. For a CA only needed
for testing, remove it from the Android user CA store after testing.

This setting broadens which CAs can authenticate HTTPS servers to bb dev.
Certificate-chain and hostname validation remain enabled. Android can skip
Certificate Transparency enforcement when custom trust anchors are configured.
The XML policy explicitly preserves the existing support for HTTP profiles,
since Android uses the XML in place of `usesCleartextTraffic`. The ordinary
Android build (without `BB_MOBILE_ANDROID_TRUST_USER_CAS=1`) keeps its original
trust policy.

Before publishing, check direct pairing, sign-in, the WebView, and live updates
on Android. Check that a server with an untrusted CA or a hostname mismatch is
rejected, and that public HTTPS still works. For an update, install over the
previous `bb dev` APK and confirm that the connection settings persist.
