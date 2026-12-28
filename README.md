# Neo Toolkit

Offline utilities for Neo Academy staff, for Mac and Windows. Files are processed on the computer and never uploaded. Results are saved next to the original under a new name; originals are never changed.

| Group | Tools |
|-------|-------|
| PDF   | Compress (by strength or to a target KB), Combine, Split, Unlock, PDF ↔ JPG, Rearrange pages |
| Scan  | Photograph worksheets and books with a document camera or webcam, crop and clean the pages, and save a PDF or JPEGs. Drafts stay on the computer. |
| Video | Compress (by strength or to a target MB), Trim with a blade tool, Convert between MP4 / MKV, or save the sound as MP3 / M4A |
| Image | Compress JPG / PNG / WebP (by strength or to a target KB) |
| Audio | Trim with a blade tool |

## Develop

```bash
npm install
npm start          # build the UI and open the app
npm test           # every tool, on generated sample files
npm run test:app   # drives the real app window through every tool (run npm test first)
npm run test:scan  # drives the scanner with a simulated camera (run npm run build first)
npm run test:moment  # checks that a photo shows the moment it was snapped (run npm run build first)
```

## Updates

Installed apps update themselves. The app checks the GitHub releases of this repo when it starts and every few hours, downloads a newer version in the background and installs it the next time the app is quit. The bottom of the sidebar shows the version, a "Check for updates" button and, once a download has finished, "Restart to update". Staff install once and never need another installer.

## Releasing a new version

On the Mac that holds the Developer ID certificate:

1. Raise `version` in `package.json` (and run `npm i --package-lock-only`), commit and push.
2. Run `npm run release:mac`.

That builds, signs and notarizes the Mac app, then creates the GitHub release `vX.Y.Z` with the Mac files. Creating the release starts the "Build installers" GitHub Action, which adds the Windows installer a few minutes later. Installed apps pick the new version up from there.

One-time setup on that Mac: the Developer ID certificate in the keychain, a notarization login saved with `xcrun notarytool store-credentials "neo-notary" --team-id 7SSX6S83U8`, and the `gh` command signed in. If Apple's notarization service times out, run the command again.

## Build installers without releasing

```bash
npm run dist:mac          # release/*.dmg, unsigned  (run on a Mac)
npm run dist:mac:signed   # release/*.dmg and *.zip, signed and notarized
npm run dist:win          # release/*.exe  (run on Windows)
```

The Windows installer is not code-signed, so Windows shows an "unknown publisher" warning the first time it is installed (More info, then Run anyway). Updates after that install without a warning. An unsigned Mac build (`dist:mac`, or the Mac build of the GitHub Action) cannot update itself; give staff the signed one.

## Layout

- `core/` file processing, plain Node: `pdf.js` (MuPDF, pdf-lib), `image.js` (sharp), `media.js` (ffmpeg)
- `electron/` the app window and the bridge between the UI and `core/`
- `src/` the UI (React)
- `native/` small helper programs that listen to the foot pedal of a CZUR scanner, one for macOS and one for Windows; `npm run build` compiles the one for the system it runs on

## Licence

Neo Toolkit is released under the GNU AGPL-3.0 (see `LICENSE`). It bundles MuPDF (AGPL-3.0) and an ffmpeg build (GPL).
