// Tells aio.js it is running inside the desktop app (so it skips the CORS proxy).
const { contextBridge } = require("electron");
contextBridge.exposeInMainWorld("AIO_DESKTOP", true);
