# Gallery

A fast, private, fully offline photo and video gallery. Free and open source under the MIT License.

![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)

## Features

- **Photos** tab with media grouped by date (`Today`, `Yesterday`, `Fri, Dec 18`), 4-column grid and video duration badges
- **Videos** tab and **Albums** tab with square cover cards, item counts and pinned albums
- **Album detail** with 4-column grid or list layout and video badges
- **Full-screen viewer** with swipe, pinch/double-tap/wheel zoom, rotation, slideshow (interval, transition, random play), video loop modes and remembered playback progress
- **Overlay details** with name, size, path, resolution, dates and camera info
- **Import** from folders, multiple files, camera capture, drag & drop, and rescan of saved folders
- **Search, sorting, multi-select, favorites, share/download**
- **Trash** with configurable retention period, restore, delete forever and auto-purge
- **Settings**: dark/light/system theme, 8 accent colors, trash options, file conflict handling, excluded folders, video and slideshow options, preview cache management, privacy policy, help, rate and feedback
- **No demo data**: starts empty and only shows media you add
- Works offline as a PWA; media, previews and settings stay on device in IndexedDB

## Android app

The `android/` directory wraps the web app in a minimal WebView shell (no network permissions, no ads, no trackers). GitHub Actions builds a ready-to-install APK on every push to `main` and on version tags.

- Download the latest APK from the [Releases](../../releases/latest) page.
- Android 7.0+ (API 24) required. Because the APK is self-signed, allow "Install unknown apps" for your browser/file manager when installing.

## Web version

Serve the repository root with any static file server, for example:

```bash
python3 -m http.server 8080
```

Then open `http://localhost:8080`. There is no build step and no runtime CDN dependency; fonts are bundled.

## Project layout

```
index.html                 App shell
assets/css/app.css         Styles
assets/js/                 icons.js, store.js (IndexedDB), media.js, app.js
assets/fonts/              Bundled Google Sans + Material Symbols Rounded
assets/icons/              App icons
manifest.webmanifest, sw.js  PWA manifest and offline service worker
android/                   Android WebView wrapper (Gradle)
.github/workflows/         CI build of the Android APK
```

## License

[MIT](LICENSE) © Zenithrix Studios
