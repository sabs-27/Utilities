const DEFAULT_STATE = {
  enabled: false,
  selectedFolderName: "",
  downloadedImageKeys: []
};

const DB_NAME = "uid-file-system";
const DB_VERSION = 1;
const STORE_NAME = "handles";
const HANDLE_KEY = "download-folder";
const MAX_DOWNLOADED_KEYS = 12000;

chrome.runtime.onInstalled.addListener(async () => {
  const stored = await chrome.storage.local.get(DEFAULT_STATE);
  await chrome.storage.local.set({
    enabled: Boolean(stored.enabled),
    downloadedImageKeys: Array.isArray(stored.downloadedImageKeys) ? stored.downloadedImageKeys : []
  });
  await validateEnabledState();
});

chrome.runtime.onStartup.addListener(validateEnabledState);

chrome.storage.onChanged.addListener((changes, areaName) => {
  if (areaName === "local" && changes.enabled) {
    updateBadge(Boolean(changes.enabled.newValue));
  }
});

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (message?.type !== "DOWNLOAD_IMAGE") return;

  saveImageToChosenFolder(message)
    .then((result) => sendResponse({ ok: true, ...result }))
    .catch((error) => sendResponse({
      ok: false,
      code: error?.code || "DOWNLOAD_FAILED",
      error: error?.message || String(error)
    }));

  return true;
});

async function validateEnabledState() {
  const { enabled } = await chrome.storage.local.get({ enabled: false });
  if (!enabled) {
    await updateBadge(false);
    return;
  }

  const handle = await getDirectoryHandle();
  const ready = await hasWritePermission(handle);
  if (!ready) {
    await chrome.storage.local.set({ enabled: false });
    await updateBadge(false);
    return;
  }

  await updateBadge(true);
}

async function updateBadge(enabled) {
  await chrome.action.setBadgeText({ text: enabled ? "ON" : "" });
  await chrome.action.setBadgeBackgroundColor({ color: "#E60023" });
}

async function hasWritePermission(handle) {
  if (!handle) return false;
  try {
    return (await handle.queryPermission({ mode: "readwrite" })) === "granted";
  } catch (_) {
    return false;
  }
}

async function saveImageToChosenFolder({ candidates = [], pageTitle = "image", downloadKeys = [] }) {
  const directoryHandle = await getDirectoryHandle();
  if (!directoryHandle) {
    throw codedError("NO_FOLDER", "Choose a folder from the extension first.");
  }

  if (!(await hasWritePermission(directoryHandle))) {
    throw codedError("FOLDER_PERMISSION", "Open the extension and turn the toggle ON again to restore folder access.");
  }

  const urls = [...new Set(candidates.filter(isAllowedImageUrl))];
  if (!urls.length) throw codedError("NO_IMAGE_URL", "No downloadable image URL found.");

  const best = await fetchBestImage(urls);
  const extension = getExtension(best.url, best.blob.type);
  const safeTitle = sanitizeFilename(pageTitle).slice(0, 90) || "image";
  const filename = await createUniqueFilename(directoryHandle, safeTitle, extension);
  const fileHandle = await directoryHandle.getFileHandle(filename, { create: true });
  const writable = await fileHandle.createWritable();

  try {
    await writable.write(best.blob);
  } finally {
    await writable.close();
  }

  await rememberDownloadedKeys(downloadKeys);

  return {
    filename,
    folder: directoryHandle.name,
    url: best.url
  };
}

async function rememberDownloadedKeys(keys) {
  const clean = [...new Set((Array.isArray(keys) ? keys : []).filter(
    (key) => typeof key === "string" && key.length <= 64
  ))];
  if (!clean.length) return;

  const { downloadedImageKeys } = await chrome.storage.local.get({ downloadedImageKeys: [] });
  const merged = [...new Set([...(Array.isArray(downloadedImageKeys) ? downloadedImageKeys : []), ...clean])];
  const trimmed = merged.length > MAX_DOWNLOADED_KEYS ? merged.slice(-MAX_DOWNLOADED_KEYS) : merged;
  await chrome.storage.local.set({ downloadedImageKeys: trimmed });
}

async function fetchBestImage(urls) {
  let lastError = null;

  for (const url of urls) {
    try {
      if (url.startsWith("data:")) {
        const blob = await (await fetch(url)).blob();
        if (blob.size > 0) return { url, blob };
        continue;
      }

      const response = await fetch(url, {
        method: "GET",
        cache: "no-store",
        credentials: "include",
        redirect: "follow"
      });

      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const blob = await response.blob();
      const type = (blob.type || response.headers.get("content-type") || "").toLowerCase();
      if (!type.startsWith("image/") && !looksLikeDirectImageUrl(url)) {
        throw new Error("Response is not an image");
      }
      if (!blob.size) throw new Error("Empty image response");
      return { url: response.url || url, blob };
    } catch (error) {
      lastError = error;
    }
  }

  throw codedError("FETCH_FAILED", `Could not fetch this image${lastError?.message ? `: ${lastError.message}` : "."}`);
}

async function createUniqueFilename(directoryHandle, base, extension) {
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  const stem = `${base}_${stamp}`;
  let candidate = `${stem}.${extension}`;

  for (let i = 1; i < 1000; i += 1) {
    try {
      await directoryHandle.getFileHandle(candidate, { create: false });
      candidate = `${stem}_${i}.${extension}`;
    } catch (error) {
      if (error?.name === "NotFoundError") return candidate;
      throw error;
    }
  }

  return `${stem}_${crypto.randomUUID().slice(0, 8)}.${extension}`;
}

function openDB() {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, DB_VERSION);
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains(STORE_NAME)) db.createObjectStore(STORE_NAME);
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

async function getDirectoryHandle() {
  const db = await openDB();
  try {
    return await new Promise((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, "readonly");
      const request = tx.objectStore(STORE_NAME).get(HANDLE_KEY);
      request.onsuccess = () => resolve(request.result || null);
      request.onerror = () => reject(request.error);
    });
  } finally {
    db.close();
  }
}

function codedError(code, message) {
  const error = new Error(message);
  error.code = code;
  return error;
}

function isAllowedImageUrl(value) {
  try {
    const url = new URL(value);
    return ["http:", "https:", "data:"].includes(url.protocol);
  } catch (_) {
    return false;
  }
}

function looksLikeDirectImageUrl(value) {
  try {
    const url = new URL(value);
    return /\.(jpe?g|png|webp|gif|avif|bmp|svg)(?:$|[?#])/i.test(url.pathname + url.search);
  } catch (_) {
    return false;
  }
}

function getExtension(url, mimeType = "") {
  const mimeMap = {
    "image/jpeg": "jpg",
    "image/jpg": "jpg",
    "image/png": "png",
    "image/webp": "webp",
    "image/gif": "gif",
    "image/avif": "avif",
    "image/bmp": "bmp",
    "image/svg+xml": "svg"
  };

  const normalizedMime = mimeType.split(";")[0].trim().toLowerCase();
  if (mimeMap[normalizedMime]) return mimeMap[normalizedMime];

  try {
    const match = new URL(url).pathname.match(/\.([a-z0-9]{2,5})$/i);
    if (match && /^(jpe?g|png|webp|gif|avif|bmp|svg)$/i.test(match[1])) {
      return match[1].toLowerCase().replace("jpeg", "jpg");
    }
  } catch (_) {}

  return "jpg";
}

function sanitizeFilename(value) {
  return String(value || "image")
    .replace(/[<>:"/\\|?*\x00-\x1F]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .replace(/[. ]+$/g, "") || "image";
}
