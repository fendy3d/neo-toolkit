# Neo Toolkit

Offline utilities for Neo Academy staff, for Mac and Windows. Files are processed on the computer and never uploaded. Results are saved next to the original under a new name; originals are never changed.

| Group | Tools |
|-------|-------|
| PDF   | Compress (by strength or to a target KB), Combine, Split, Unlock, PDF ↔ JPG, Rearrange pages |
| Video | Compress (by strength or to a target MB), Trim with a blade tool, Convert between MP4 / MKV / M4A |
| Image | Compress JPG / PNG / WebP (by strength or to a target KB) |
| Audio | Trim with a blade tool |

## Develop

```bash
npm install
npm start          # build the UI and open the app
npm test           # every tool, on generated sample files
npm run test:app   # drives the real app window through every tool (run npm test first)
```

## Build installers

```bash
npm run dist:mac          # release/*.dmg, unsigned  (run on a Mac)
npm run dist:mac:signed   # release/*.dmg, signed and notarized (see below)
npm run dist:win          # release/*.exe  (run on Windows)
```

The "Build installers" GitHub Action builds both. Run it by hand from the Actions tab, or push a tag such as `v0.1.0` to also attach the installers to a release.

`dist:mac:signed` signs the app and the installer with the Developer ID certificate in the keychain and has Apple notarize both, so the installer opens on a Mac without a security warning. It needs that certificate on the Mac and a notarization login saved once with `xcrun notarytool store-credentials "neo-notary" --team-id 7SSX6S83U8`. If Apple's service times out, run it again.

The installers from `dist:mac`, `dist:win` and the GitHub Action are not code-signed, so macOS and Windows show a warning the first time the app is opened.

## Layout

- `core/` file processing, plain Node: `pdf.js` (MuPDF, pdf-lib), `image.js` (sharp), `media.js` (ffmpeg)
- `electron/` the app window and the bridge between the UI and `core/`
- `src/` the UI (React)

## Licences of bundled components

MuPDF is AGPL-3.0, and the bundled ffmpeg build is GPL. This is fine for an internal tool whose source is available to its users; review it before distributing the app outside Neo Academy.
