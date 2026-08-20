const toggle = document.getElementById("enabledToggle");
const statusText = document.getElementById("statusText");
const folderName = document.getElementById("folderName");
const folderState = document.getElementById("folderState");
const chooseFolderButton = document.getElementById("chooseFolder");
const message = document.getElementById("message");

const DB_NAME = "uid-file-system";
const DB_VERSION = 1;
const STORE_NAME = "handles";
const HANDLE_KEY = "download-folder";

init();

async function init() {
  const { enabled } = await chrome.storage.local.get({ enabled: false });
  const handle = await getDirectoryHandle();

  if (enabled && !(await hasWritePermission(handle))) {
    await chrome.storage.local.set({ enabled: false });
    renderEnabled(false);
  } else {
    renderEnabled(Boolean(enabled));
  }

  renderFolder(handle);
}

toggle.addEventListener("change", async () => {
  if (!toggle.checked) {
    await chrome.storage.local.set({ enabled: false });
    renderEnabled(false);
    return;
  }

  toggle.disabled = true;
  clearMessage();

  try {
    let handle = await getDirectoryHandle();

    if (!handle) {
      handle = await chooseFolder({ silentSuccess: true });
      if (!handle) {
        renderEnabled(false);
        return;
      }
    }

    const ready = await ensureWritePermission(handle);
    if (!ready) {
      renderEnabled(false);
      showMessage("Chrome needs folder permission. Click Change Folder and select it again.", "error");
      return;
    }

    await chrome.storage.local.set({ enabled: true });
    renderEnabled(true);
    renderFolder(handle);
  } finally {
    toggle.disabled = false;
  }
});

chooseFolderButton.addEventListener("click", async () => {
  const handle = await chooseFolder({ silentSuccess: false });
  if (!handle) return;

  // Folder changes never force the downloader on. The toggle remains the only ON/OFF control.
  const { enabled } = await chrome.storage.local.get({ enabled: false });
  renderEnabled(Boolean(enabled));
});

async function chooseFolder({ silentSuccess = false } = {}) {
  if (!("showDirectoryPicker" in window)) {
    showMessage("This Chrome version does not support direct folder selection here.", "error");
    return null;
  }

  chooseFolderButton.disabled = true;
  chooseFolderButton.textContent = "Opening…";
  clearMessage();

  try {
    const previous = await getDirectoryHandle();
    const handle = await window.showDirectoryPicker({
      id: "uid-folder",
      mode: "readwrite",
      startIn: previous || "desktop"
    });

    const granted = await ensureWritePermission(handle);
    if (!granted) throw new Error("Write access was not granted.");

    await putDirectoryHandle(handle);
    await chrome.storage.local.set({ selectedFolderName: handle.name });
    renderFolder(handle);

    if (!silentSuccess) showMessage(`Saving directly to “${handle.name}”.`, "success");
    return handle;
  } catch (error) {
    if (error?.name !== "AbortError") {
      showMessage(error?.message || "Could not select that folder.", "error");
    }
    return null;
  } finally {
    chooseFolderButton.disabled = false;
    chooseFolderButton.textContent = (await getDirectoryHandle()) ? "Change Folder" : "Choose Folder";
  }
}

function renderEnabled(enabled) {
  toggle.checked = enabled;
  statusText.textContent = enabled ? "On • download buttons visible everywhere" : "Off";
}

function renderFolder(handle) {
  if (handle) {
    folderName.textContent = handle.name;
    folderState.textContent = "Selected folder";
    chooseFolderButton.textContent = "Change Folder";
  } else {
    folderName.textContent = "No folder selected";
    folderState.textContent = "Choose any folder on your PC";
    chooseFolderButton.textContent = "Choose Folder";
  }
}

function showMessage(text, kind = "") {
  message.textContent = text;
  message.className = `message${kind ? ` ${kind}` : ""}`;
}

function clearMessage() {
  showMessage("");
}

async function hasWritePermission(handle) {
  if (!handle) return false;
  try {
    return (await handle.queryPermission({ mode: "readwrite" })) === "granted";
  } catch (_) {
    return false;
  }
}

async function ensureWritePermission(handle) {
  if (!handle) return false;
  const options = { mode: "readwrite" };
  try {
    if ((await handle.queryPermission(options)) === "granted") return true;
    return (await handle.requestPermission(options)) === "granted";
  } catch (_) {
    return false;
  }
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

async function putDirectoryHandle(handle) {
  const db = await openDB();
  try {
    await new Promise((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, "readwrite");
      tx.objectStore(STORE_NAME).put(handle, HANDLE_KEY);
      tx.oncomplete = resolve;
      tx.onerror = () => reject(tx.error);
      tx.onabort = () => reject(tx.error);
    });
  } finally {
    db.close();
  }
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
