# BrytLab for Android (Google Play)

A Trusted Web Activity: the app opens https://brytlab.vercel.app full screen, with offline support from the site's service worker.

- Package name: `app.vercel.brytlab` (cannot change after the first Play upload)
- Target: Android 16 (API 36), minimum Android 6 (API 23)
- Digital Asset Links: `/.well-known/assetlinks.json` on the site lists the upload key. After the first upload, add the
  "App signing key certificate" SHA-256 from Play Console (Test and release > App integrity) to that file, or the app shows a browser bar.

## Build

Needs JDK 17+, Gradle 8.13+ and the Android SDK (platform 36). Then:

    export BRYTLAB_KEYSTORE=/path/to/brytlab-upload.jks BRYTLAB_KEYSTORE_PASSWORD=... BRYTLAB_KEY_PASSWORD=...
    gradle -p android bundleRelease      # -> android/app/build/outputs/bundle/release/app-release.aab

The upload key is not in this repository. Keep it and its password safe: Play needs the same key for every update.
