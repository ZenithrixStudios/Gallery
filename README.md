# Gallery

A fast, private, fully offline photo and video gallery for Android. Free and open source under the MIT License.

![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)

## Features

- **Photos** tab with media grouped by date (`Today`, `Yesterday`, `Fri, Dec 18`), 4-column grid and video duration badges
- **Videos** tab and **Albums** tab with square cover cards, item counts, Camera first, Screenshots second and pinned albums
- **Hidden folders** section below all albums for project and resource folders, locked until you tap "Show hidden photos and videos"
- **Album detail** with 4-column grid or list layout and video badges
- **Full-screen viewer** with swipe, pinch/double-tap/wheel zoom, rotation, slideshow (interval, transition, random play), video loop modes and remembered playback progress
- **Overlay details** with name, size, path, resolution, dates and camera info
- **Import** from folders, multiple files, camera capture and rescan of saved folders
- **More formats** through built-in native decoders (no network): HEIC/HEIF, AVIF, RAW (CR2, CR3, DNG, NEF, ARW, RAF, RW2, ORF, PEF and more), TIFF, TGA, QOI, EXR, HDR, PNM, Farbfeld, WBMP, JPEG XL, PSD, plus MPEG-1 `.mpg`/`.mpeg` video converted to MP4, and `.ts` video
- **EXIF** date, GPS location and orientation shown in overlay details
- **Search, sorting, multi-select, favorites, share**
- **Trash** with configurable retention period, restore, delete forever and auto-purge
- **Settings**: dark/light/system theme, 8 accent colors, trash options, file conflict handling, excluded folders, video and slideshow options, preview cache management, privacy policy, help
- **No demo data**: starts empty and only shows media you add
- Works fully offline; media, previews and settings stay on device in IndexedDB

## Android app

Gallery is an Android app. The `android/` directory contains the Android shell (a minimal WebView with a native MediaStore bridge, no network permissions, no ads, no trackers). GitHub Actions builds a ready-to-install APK on every push to `main`, pull request, and version tag.

- Download the latest APK from the [Releases](../../releases/latest) page.
- Android 7.0+ (API 24) required. Because the APK is self-signed, allow "Install unknown apps" for your file manager when installing.

## Release signing

Release APKs are signed with a single release keystore so that new builds install
over older ones on the same device without uninstalling. A debug-signed APK cannot
replace a release-signed one (and vice versa), which is why `signingConfigs.debug`
is no longer used for release builds.

### GitHub Secrets

Add these in **Settings > Secrets and variables > Actions** for this repository:

- `ANDROID_KEYSTORE_BASE64` — base64-encoded release keystore file
- `ANDROID_KEYSTORE_PASSWORD` — keystore store password
- `ANDROID_KEY_ALIAS` — key alias (set to `gallery`)
- `ANDROID_KEY_PASSWORD` — key password (optional; defaults to the store password)

### Generating the keystore

Generate it once and back it up somewhere safe. You cannot sign future updates
without this exact keystore and its passwords — losing it means users must
uninstall the old app before installing a new build.

```bash
keytool -genkeypair \
  -alias gallery \
  -keyalg RSA \
  -keysize 2048 \
  -validity 10000 \
  -keystore gallery-release.jks \
  -dname "CN=Gallery, O=Zenithrix Studios, C=IN"
```

The keystore, its passwords, and the base64 secret must **never** be committed to
the repository or added to the workflow file.

## Project layout

```
index.html                 App UI shell
assets/css/app.css         Styles
assets/js/                 icons.js, store.js (IndexedDB), media.js, app.js
assets/fonts/              Bundled Google Sans + Material Symbols Rounded
assets/icons/              App icon
android/                   Android app (Gradle, Java shell, native MediaStore bridge)
.github/workflows/         CI build of the Android APK
```

## License

[MIT](LICENSE) © Zenithrix Studios
