// ======================================================
// LOAD SOURCES FROM JSON
// ======================================================
async function loadSources() {
  try {
    const res = await fetch("./sources.json");
    const json = await res.json();

    return {
      bundleName: json.bundleName,
      extrasName: json.extrasName || "Extras",
      sources: json.sources || [],
      extras: json.extras || {}
    };

  } catch (err) {
    console.error("Failed to load sources.json:", err);

    return {
      bundleName: "Modding-Bundle",
      extrasName: "Extras",
      sources: [],
      extras: {}
    };
  }
}

// ======================================================
// LOAD FILTERS FROM JSON
// ======================================================
async function loadFilters() {
  try {
    const res = await fetch("./filter.json");
    return await res.json();
  } catch (err) {
    console.error("Failed to load filter.json:", err);
    return { folders: [], files: [] };
  }
}

// ======================================================
// LOGGING
// ======================================================
function log(msg) {
  const box = document.getElementById("log");
  box.textContent += msg + "\n";
}

// ======================================================
// DIRECT DOWNLOAD
// ======================================================
async function downloadDirect(url) {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`Failed to download: ${url} (${res.status})`);
  return res.arrayBuffer();
}

function getDownloadUrl(source) {
  if (source.type === "proxy") {
    const osUrl = source[selectedExtras.os] || source.url;
    return `https://proxy.caver1k.net/?url=${encodeURIComponent(osUrl)}`;
  }
  return source.url;
}

// ======================================================
// RESOLVE A SOURCE TO A DOWNLOAD URL
//   type "direct": fetched as-is
//   type "proxy":  fetched through the proxy (CORS workaround)
//   type "github": latest release asset matching the "asset" regex,
//                  looked up via the GitHub API and fetched through the
//                  proxy. Optional "fallback" = pinned URL used if the
//                  lookup fails (e.g. API rate limit).
// ======================================================
function proxify(url) {
  // The desktop app (Electron) can download from any site directly, so it
  // skips the CORS proxy. In a normal browser this flag is undefined.
  if (window.AIO_DESKTOP) return url;
  return `https://proxy.caver1k.net/?url=${encodeURIComponent(url)}`;
}

async function resolveSource(item) {
  if (item.type === "github") {
    // "asset" and "fallback" may be a single value, or an object keyed by OS
    // ({ "windows": ..., "mac": ..., "linux": ... }) for PC tools whose release
    // files differ per platform.
    const pick = v => (v && typeof v === "object") ? v[selectedExtras.os] : v;
    const pattern = pick(item.asset);
    const fallback = pick(item.fallback);
    try {
      if (!pattern) throw new Error(`no asset pattern for "${selectedExtras.os}"`);
      const res = await fetch(`https://api.github.com/repos/${item.repo}/releases/latest`);
      if (!res.ok) throw new Error(`GitHub API ${res.status}`);
      const release = await res.json();
      const re = new RegExp(pattern);
      const asset = (release.assets || []).find(a => re.test(a.name));
      if (!asset) throw new Error(`no asset matching ${pattern}`);
      return { rawUrl: asset.browser_download_url, downloadUrl: proxify(asset.browser_download_url) };
    } catch (err) {
      if (!fallback) throw err;
      log(`  Could not look up latest ${item.repo} (${err.message}), using pinned version.`);
      return { rawUrl: fallback, downloadUrl: proxify(fallback) };
    }
  }

  const rawUrl = item[selectedExtras.os] || item.url;
  return {
    rawUrl,
    downloadUrl: item.type === "proxy" ? proxify(rawUrl) : rawUrl
  };
}

// ======================================================
// OPTIONAL PER-SOURCE "include" / "map" (used by the 3DS AIO)
//   include: only keep these paths (exact file, or "folder/" prefix)
//   map:     move paths ("file" -> "new/file", or "folder/" -> "new/")
// Returns the final path, or null to skip the file.
// ======================================================
function mapPath(path, src) {
  if (src.include && !src.include.some(p => p.endsWith("/") ? path.startsWith(p) : path === p)) {
    return null;
  }
  let result = path;
  if (src.map) {
    for (const [from, to] of Object.entries(src.map)) {
      if (from.endsWith("/")) {
        if (path.startsWith(from)) { result = to + path.slice(from.length); break; }
      } else if (path === from) {
        result = to;
        break;
      }
    }
  }
  return withFolder(result, src);
}

// Optional "folder": puts everything from this source inside its own folder
// of the zip (e.g. "folder": "UWUVCI"). Applied after include/map/path.
function withFolder(path, src) {
  if (!src.folder) return path;
  return src.folder.replace(/^\/+|\/+$/g, "") + "/" + path;
}

// ======================================================
// ZIP OR RAW FILE DETECTOR
// ======================================================
async function tryLoadZipOrReturnRaw(arrayBuffer) {
  // .7z archives (e.g. TWiLight Menu++) are unpacked with 7-Zip compiled to
  // WebAssembly and then handled exactly like a zip.
  if (isSevenZip(arrayBuffer)) {
    const zip = await loadSevenZip(arrayBuffer);
    return { isZip: true, zip };
  }

  // .tar.gz / .tgz / .tar are unpacked natively (no library). Anything that is
  // gzip but not a tar (e.g. a lone .nds.gz) falls through unchanged.
  const tar = await tryLoadTar(arrayBuffer);
  if (tar) return { isZip: true, zip: tar };

  try {
    const zip = await JSZip.loadAsync(arrayBuffer);
    return { isZip: true, zip };
  } catch {
    return { isZip: false, raw: arrayBuffer };
  }
}

// ======================================================
// TAR / TAR.GZ SUPPORT (native: DecompressionStream + a small tar reader)
// Handles ustar, GNU long names and pax "path" headers. Returns a
// JSZip-shaped object so include/map/filter work exactly as for zips.
// ======================================================
function isGzip(arrayBuffer) {
  if (arrayBuffer.byteLength < 3) return false;
  const h = new Uint8Array(arrayBuffer, 0, 2);
  return h[0] === 0x1F && h[1] === 0x8B;
}

async function gunzip(arrayBuffer) {
  const stream = new Blob([arrayBuffer]).stream().pipeThrough(new DecompressionStream("gzip"));
  return await new Response(stream).arrayBuffer();
}

// A real tar header block has a checksum that matches its own bytes.
function isTarHeader(bytes, off) {
  if (bytes.length < off + 512) return false;
  let sum = 0;
  for (let i = 0; i < 512; i++) {
    sum += (i >= 148 && i < 156) ? 32 : bytes[off + i];
  }
  let field = "";
  for (let i = 148; i < 156; i++) {
    const c = bytes[off + i];
    if (c === 0 || c === 32) { if (field) break; else continue; }
    field += String.fromCharCode(c);
  }
  return /^[0-7]+$/.test(field) && parseInt(field, 8) === sum;
}

async function tryLoadTar(arrayBuffer) {
  let buf = arrayBuffer;
  if (isGzip(buf)) {
    try {
      buf = await gunzip(buf);
    } catch {
      return null;
    }
  }
  if (!isTarHeader(new Uint8Array(buf), 0)) return null;
  log("  Unpacking .tar archive...");
  return parseTar(buf);
}

function parseTar(buf) {
  const bytes = new Uint8Array(buf);
  const decoder = new TextDecoder();
  const cstr = (start, end) => {
    let e = start;
    while (e < end && bytes[e] !== 0) e++;
    return decoder.decode(bytes.subarray(start, e));
  };

  const files = {};
  let longName = null;   // GNU 'L' record
  let paxPath = null;    // pax 'x' record
  let off = 0;

  while (off + 512 <= bytes.length) {
    if (!isTarHeader(bytes, off)) break;   // end-of-archive zero blocks, or junk

    const size = parseInt(cstr(off + 124, off + 136).trim() || "0", 8);
    const type = String.fromCharCode(bytes[off + 156] || 48);
    const dataStart = off + 512;
    const dataEnd = dataStart + size;

    if (type === "L") {
      longName = cstr(dataStart, dataEnd);
    } else if (type === "x") {
      // pax records look like "<len> key=value\n"; <len> counts BYTES (UTF-8),
      // so this must walk the raw bytes, not a decoded string
      let pos = dataStart;
      while (pos < dataEnd) {
        let sp = pos;
        while (sp < dataEnd && bytes[sp] !== 32) sp++;
        const len = parseInt(decoder.decode(bytes.subarray(pos, sp)), 10);
        if (!len) break;
        const record = decoder.decode(bytes.subarray(sp + 1, pos + len - 1));
        if (record.startsWith("path=")) paxPath = record.slice(5);
        pos += len;
      }
    } else if (type !== "g") {
      let name = cstr(off, off + 100);
      if (cstr(off + 257, off + 262) === "ustar") {
        const prefix = cstr(off + 345, off + 500);
        if (prefix) name = prefix + "/" + name;
      }
      let path = (longName ?? paxPath ?? name).replace(/^(\.\/)+/, "").replace(/^\/+/, "");
      longName = null;
      paxPath = null;

      // regular files only ("0", NUL, or "7"); skip dirs, links, devices
      if ((type === "0" || type === "7") && path && !path.endsWith("/")) {
        files[path] = {
          dir: false,
          async: async () => buf.slice(dataStart, dataEnd)
        };
      }
    }

    off = dataStart + Math.ceil(size / 512) * 512;
  }

  return { files };
}

// ======================================================
// 7Z SUPPORT (7z-wasm, loaded from a CDN only when needed)
// ======================================================
const SEVENZIP_BASE = "https://cdn.jsdelivr.net/npm/7z-wasm@1.2.0/";
let sevenZipModule = null;

function isSevenZip(arrayBuffer) {
  const sig = [0x37, 0x7A, 0xBC, 0xAF, 0x27, 0x1C];
  if (arrayBuffer.byteLength < sig.length) return false;
  const head = new Uint8Array(arrayBuffer, 0, sig.length);
  return sig.every((b, i) => head[i] === b);
}

async function loadSevenZip(arrayBuffer) {
  log("  Unpacking .7z archive (this can take a moment)...");

  if (!sevenZipModule) {
    sevenZipModule = await import(SEVENZIP_BASE + "7zz.es6.js");
  }
  const sevenZip = await sevenZipModule.default({
    locateFile: name => SEVENZIP_BASE + name
  });

  const FS = sevenZip.FS;
  FS.writeFile("archive.7z", new Uint8Array(arrayBuffer));
  FS.mkdir("out");

  const code = sevenZip.callMain(["x", "archive.7z", "-oout", "-y"]);
  if (code) throw new Error(`7z extraction failed (exit code ${code})`);
  FS.unlink("archive.7z");

  // Present the result like a JSZip object: { files: { path: {dir, async()} } }
  const files = {};
  const walk = (dir, prefix) => {
    for (const name of FS.readdir(dir)) {
      if (name === "." || name === "..") continue;
      const full = `${dir}/${name}`;
      const rel = prefix + name;
      if (FS.isDir(FS.stat(full).mode)) {
        walk(full, rel + "/");
      } else {
        files[rel] = {
          dir: false,
          async: async () => {
            const bytes = FS.readFile(full);
            return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
          }
        };
      }
    }
  };
  walk("out", "");

  return { files };
}

// ======================================================
// FIX: DETERMINE FINAL FILENAME WITH EXTENSION
// ======================================================
function getFinalFilename(filename, rawUrl) {
  if (filename.includes(".")) return filename;

  const parts = rawUrl.split(".");
  if (parts.length < 2) return filename;

  const ext = parts.pop().split(/#|\?/)[0];
  return `${filename}.${ext}`;
}

// ======================================================
// GLOBAL STATE
// ======================================================
let SOURCES = null;
let selectedExtras = {
  homebrew: {},
  pc: {},
  os: "windows"
};

// ======================================================
// INIT UI
// ======================================================
async function initExtrasUI() {
  SOURCES = await loadSources();

  initOSDropdown();
  buildHomebrewList();
  buildPCList();
  updateSeparateDownloadButton();
}

// ======================================================
// BUILD HOMEBREW LIST
// ======================================================
function buildHomebrewList() {
  const container = document.getElementById("extras-homebrew");
  container.innerHTML = "";

  if (!SOURCES.extras.homebrew) return;

  SOURCES.extras.homebrew.forEach(item => {
    container.appendChild(createExtraItem(item, "homebrew"));
  });
}

// ======================================================
// BUILD PC LIST (OS‑AWARE)
// ======================================================
function buildPCList() {
  const container = document.getElementById("extras-pc");
  container.innerHTML = "";

  if (!SOURCES.extras.pc) return;

  const tools = SOURCES.extras.pc.filter(tool => tool[selectedExtras.os]);

  tools.forEach(tool => {
    container.appendChild(createExtraItem(tool, "pc"));
  });
}

// ======================================================
// OS DROPDOWN
// ======================================================
function initOSDropdown() {
  const dropdown = document.getElementById("os-dropdown");

  dropdown.value = selectedExtras.os;

  dropdown.addEventListener("change", () => {
    selectedExtras.os = dropdown.value;
    buildPCList();
  });
}

// ======================================================
// CREATE EXTRA ITEM (MERGE / SEPARATE / OFF)
// ======================================================
function createExtraItem(item, category) {
  const div = document.createElement("div");
  div.className = "extra-item";

  const title = document.createElement("strong");
  title.textContent = item.filename;
  div.appendChild(title);

  const group = document.createElement("div");
  group.className = "extra-select-group";

  // "separateOnly": true in sources.json removes the Merge button, for items
  // that would clash with files in the main bundle (e.g. DSi DumpTool vs TWiLight)
  const modes = item.separateOnly
    ? [{ key: "separate", label: "Separate" }]
    : [
        { key: "merge", label: "Merge" },
        { key: "separate", label: "Separate" }
      ];

  let current = selectedExtras[category][item.filename] || null;

  modes.forEach(mode => {
    const btn = document.createElement("div");
    btn.className = "extra-select-btn";
    btn.textContent = mode.label;

    if (current === mode.key) {
      btn.classList.add("active");
    }

    btn.addEventListener("click", () => {
      if (current === mode.key) {
        current = null;
        delete selectedExtras[category][item.filename];

        group.querySelectorAll(".extra-select-btn")
          .forEach(b => b.classList.remove("active"));

        updateSeparateDownloadButton();
        return;
      }

      current = mode.key;
      selectedExtras[category][item.filename] = mode.key;

      group.querySelectorAll(".extra-select-btn")
        .forEach(b => b.classList.remove("active"));

      btn.classList.add("active");

      updateSeparateDownloadButton();
    });

    group.appendChild(btn);
  });

  div.appendChild(group);
  return div;
}

// ======================================================
// SHOW/HIDE SEPARATE DOWNLOAD BUTTON
// ======================================================
function updateSeparateDownloadButton() {
  const btn = document.getElementById("separate-download-btn");

  const hasSeparate =
    Object.values(selectedExtras.homebrew).includes("separate") ||
    Object.values(selectedExtras.pc).includes("separate");

  btn.style.display = hasSeparate ? "block" : "none";
}

// ======================================================
// FIND EXTRA BY FILENAME
// ======================================================
function findExtraByFilename(name) {
  const hb = SOURCES.extras.homebrew?.find(x => x.filename === name);
  if (hb) return hb;

  const pc = SOURCES.extras.pc?.find(x => x.filename === name);
  if (pc) return pc;

  return null;
}

// ======================================================
// MAIN AIO ZIP BUILDER
// ======================================================
async function buildBundle() {
  const { bundleName, sources } = await loadSources();
  const filters = await loadFilters();

  if (!sources || sources.length === 0) {
    log("ERROR: No sources loaded. Check sources.json.");
    return;
  }

  let finalZip = new JSZip();

  // MAIN SOURCES
  for (const src of sources) {
    log(`Downloading ${src.filename}...`);
    const { rawUrl, downloadUrl } = await resolveSource(src);
    let data = await downloadDirect(downloadUrl);

    const parsed = await tryLoadZipOrReturnRaw(data);

    if (!parsed.isZip) {
      // "path" lets a source place a single file at an exact location
      const finalName = withFolder(src.path || getFinalFilename(src.filename, rawUrl), src);
      finalZip.file(finalName, parsed.raw);
      continue;
    }

    const zipContent = parsed.zip;

    for (const [path, file] of Object.entries(zipContent.files)) {
      if (file.dir) continue;

      if (filters.folders.some(folder => path.startsWith(folder + "/"))) continue;
      if (filters.files.includes(path)) continue;

      const finalPath = mapPath(path, src);
      if (finalPath === null) continue;

      const fileData = await file.async("arraybuffer");
      finalZip.file(finalPath, fileData);
    }
  }

  // MERGED EXTRAS
  for (const [cat, items] of Object.entries(selectedExtras)) {
    if (cat === "os") continue;

    for (const [filename, mode] of Object.entries(items)) {
      if (mode !== "merge") continue;

      const item = findExtraByFilename(filename);
      if (!item) continue;
      if (item.separateOnly) continue; // safety net: never merge these

      log(`Extras: Downloading ${filename}...`);

      const { rawUrl, downloadUrl } = await resolveSource(item);

      const data = await downloadDirect(downloadUrl);
      const parsed = await tryLoadZipOrReturnRaw(data);

      if (!parsed.isZip) {
        const finalName = withFolder(item.path || getFinalFilename(filename, rawUrl), item);
        finalZip.file(finalName, parsed.raw);
        continue;
      }

      const zipContent = parsed.zip;

      for (const [path, file] of Object.entries(zipContent.files)) {
        if (!file.dir) {
          const finalPath = mapPath(path, item);
          if (finalPath === null) continue;

          const fileData = await file.async("arraybuffer");
          finalZip.file(finalPath, fileData);
        }
      }
    }
  }

  // FINAL ZIP
  log("Generating final ZIP...");
  const blob = await finalZip.generateAsync({ type: "blob" });

  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = `${bundleName}.zip`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);

  log("ZIP file ready.");
}

// ======================================================
// SEPARATE EXTRAS ZIP BUILDER
// ======================================================
async function buildExtrasBundle() {
  const { extrasName } = await loadSources();
  const filters = await loadFilters();

  let extrasZip = new JSZip();

  for (const [cat, items] of Object.entries(selectedExtras)) {
    if (cat === "os") continue;

    for (const [filename, mode] of Object.entries(items)) {
      if (mode !== "separate") continue;

      const item = findExtraByFilename(filename);
      if (!item) continue;

      log(`Extras ZIP: Downloading ${filename} seperatly...`);

      const { rawUrl, downloadUrl } = await resolveSource(item);

      const data = await downloadDirect(downloadUrl);
      const parsed = await tryLoadZipOrReturnRaw(data);

      if (!parsed.isZip) {
        const finalName = withFolder(item.path || getFinalFilename(filename, rawUrl), item);
        extrasZip.file(finalName, parsed.raw);
        continue;
      }

      const zipContent = parsed.zip;

      for (const [path, file] of Object.entries(zipContent.files)) {
        if (file.dir) continue;

        if (filters.folders.some(folder => path.startsWith(folder + "/"))) continue;
        if (filters.files.includes(path)) continue;

        const finalPath = mapPath(path, item);
        if (finalPath === null) continue;

        const fileData = await file.async("arraybuffer");
        extrasZip.file(finalPath, fileData);
      }
    }
  }

  if (Object.keys(extrasZip.files).length === 0) return;

  log("Generating final Extras ZIP...");
  const blob = await extrasZip.generateAsync({ type: "blob" });

  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = `${extrasName}.zip`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);

  log("Extras ZIP ready.");
}

// ======================================================
// BUTTON HANDLERS
// ======================================================
document.getElementById("download-btn").addEventListener("click", () => {
  document.getElementById("log").textContent = "";
  buildBundle().catch(err => {
    log("ERROR: " + err.message);
    console.error(err);
  });
});

// FIX: Prevent double-download by resetting listeners
const extrasBtn = document.getElementById("separate-download-btn");
extrasBtn.replaceWith(extrasBtn.cloneNode(true));
const newExtrasBtn = document.getElementById("separate-download-btn");

newExtrasBtn.addEventListener("click", () => {
  buildExtrasBundle().catch(err => console.error(err));
});

// Back button
document.getElementById("back-btn").addEventListener("click", () => {
  window.location.href = "/";
});

// Initialize extras UI
initExtrasUI();
