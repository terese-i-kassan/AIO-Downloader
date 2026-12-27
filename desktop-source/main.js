const { app, BrowserWindow, shell, session } = require("electron");
const http = require("http");
const fs = require("fs");
const path = require("path");

if (process.platform === "linux") {
  app.commandLine.appendSwitch("no-sandbox");
}

const SITE = path.join(__dirname, "site");
const VENDOR = path.join(__dirname, "vendor");

const MIME = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".wasm": "application/wasm",
  ".css": "text/css; charset=utf-8",
  ".png": "image/png",
  ".ico": "image/x-icon",
  ".svg": "image/svg+xml"
};

// The site uses absolute paths like /aio.js and fetch("./sources.json"), which
// don't work from file://. A tiny local server on 127.0.0.1 makes it behave
// exactly like the hosted site.
function startServer() {
  return new Promise(resolve => {
    const server = http.createServer((req, res) => {
      const urlPath = decodeURIComponent(new URL(req.url, "http://x").pathname);
      const isVendor = urlPath.startsWith("/__vendor/");
      const root = isVendor ? VENDOR : SITE;
      let file = path.normalize(path.join(root, isVendor ? urlPath.slice("/__vendor/".length) : urlPath));

      if (!file.startsWith(root)) {            // block ../ escapes
        res.writeHead(403); return res.end("Forbidden");
      }
      if (fs.existsSync(file) && fs.statSync(file).isDirectory()) {
        if (!urlPath.endsWith("/")) {          // "/wii u" -> "/wii%20u/"
          res.writeHead(301, { Location: encodeURI(urlPath) + "/" });
          return res.end();
        }
        file = path.join(file, "index.html");
      }
      if (!fs.existsSync(file)) {
        res.writeHead(404); return res.end("Not found");
      }
      res.writeHead(200, { "Content-Type": MIME[path.extname(file)] || "application/octet-stream" });
      fs.createReadStream(file).pipe(res);
    });
    server.listen(0, "127.0.0.1", () => resolve(server.address().port));
  });
}

async function createWindow() {
  const port = await startServer();

  // The pages load JSZip and 7z-wasm from jsDelivr. Serve the bundled copies
  // instead, so the app works offline and never depends on that CDN.
  const base = `http://127.0.0.1:${port}/__vendor/`;
  session.defaultSession.webRequest.onBeforeRequest(
    { urls: ["https://cdn.jsdelivr.net/npm/jszip@3.10.1/*", "https://cdn.jsdelivr.net/npm/7z-wasm@1.2.0/*"] },
    (details, callback) => {
      let redirectURL;
      if (details.url.includes("/jszip@3.10.1/")) {
        redirectURL = base + "jszip.min.js";
      } else {
        redirectURL = base + "7z-wasm/" + details.url.split("/7z-wasm@1.2.0/")[1];
      }
      callback({ redirectURL });
    }
  );

  const win = new BrowserWindow({
    width: 1200,
    height: 850,
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, "preload.js"),
      contextIsolation: true,
      nodeIntegration: false,
      // The app only ever loads its own bundled pages from 127.0.0.1, so
      // turning off CORS here lets it download from GitHub etc. directly.
      // NEVER point this window at a remote website with this setting.
      webSecurity: false
    }
  });

  // Links that open new windows go to the normal browser instead
  win.webContents.setWindowOpenHandler(({ url }) => {
    shell.openExternal(url);
    return { action: "deny" };
  });

  // Keep the window on the local site
  win.webContents.on("will-navigate", (event, url) => {
    if (!url.startsWith(`http://127.0.0.1:${port}/`)) {
      event.preventDefault();
      shell.openExternal(url);
    }
  });

  win.loadURL(`http://127.0.0.1:${port}/`);
  return win;
}

app.whenReady().then(createWindow);
app.on("window-all-closed", () => app.quit());
