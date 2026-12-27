# AIO Downloader: desktop app

## Run it
    npm install
    npm start

## Build an installer / portable app (run this ON the OS you are building for)
    npm run dist
    
## Layout
    main.js      starts a local server on 127.0.0.1 and opens the window
    preload.js   sets window.AIO_DESKTOP = true (skips the proxy)
    site/        the website files
    vendor/      JSZip + 7z-wasm, served locally instead of from the CDN
