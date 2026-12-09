# AIO Downloader: desktop app

Electron wrapper around the AIO Downloader website. It runs the bundled site
locally, so downloads go straight to GitHub etc. with no CORS proxy.

## Run it
    npm install
    npm start

## Build an installer / portable app (run this ON the OS you are building for)
    npm run dist
The result is in `dist/` (Windows: a portable .exe; macOS: .dmg; Linux: AppImage).
Unsigned apps trigger a Windows SmartScreen / macOS Gatekeeper warning.

## Updating the site (new apps, new consoles)
Replace the files inside `site/` with your updated website files, then rebuild.
Keep `site/aio.js` from this project (or any aio.js that contains the
`window.AIO_DESKTOP` line in `proxify()`), and keep `site/index.js` using
relative links (`${encodeURIComponent(folder)}/`), not the live-site URL.

## Layout
    main.js      starts a local server on 127.0.0.1 and opens the window
    preload.js   sets window.AIO_DESKTOP = true (skips the proxy)
    site/        the website files
    vendor/      JSZip + 7z-wasm, served locally instead of from the CDN
