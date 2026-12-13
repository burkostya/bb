# Releases of the burkostya/bb fork

Run **Release fork builds** on `main` from GitHub Actions, or use:

```sh
gh workflow run fork-release.yml --repo burkostya/bb --ref main
```

GitHub-hosted runners build a Linux x86_64 AppImage and an Android ARM64 APK
from the same commit. After both jobs succeed, the workflow creates a GitHub
prerelease named `fork-v<desktop-version>-<commit-prefix>` with both installers
and `SHA256SUMS`. Nothing is published on an ordinary push to `main`. The
workflow does not use or require upstream deployment, app-store, or signing
secrets. It does not publish to npm, Expo, or Google Play.

- **Linux:** The AppImage is unsigned. Download updates manually from this
  fork's Releases page; the packaged desktop does not use the upstream updater.
  On NixOS, use `appimage-run` to launch it.
- **Android:** The debug-signed APK installs as **bb dev**
  (`app.getbb.mobile.dev`), alongside the upstream client. It runs without Metro
  and displays the UI served by the bb instance it connects to. It is not a
  Play Store build. Use `adb install -r bb-dev-android-arm64-v8a.apk` or sideload
  it on an ARM64 Android device.
