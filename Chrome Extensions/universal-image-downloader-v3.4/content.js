(() => {
  const OVERLAY_ID = "uid-overlay-root";
  const BUTTON_CLASS = "uid-download-button";
  const MIN_RENDERED_SIZE = 72;
  const MIN_NATURAL_SIZE = 64;
  const EDGE_GAP = 7;
  const BUTTON_SIZE = 30;
  const PROBE_STEP = 10;

  let enabled = false;
  let overlay = null;
  let scanQueued = false;
  let layoutQueued = false;
  let downloadedKeys = new Set();
  const buttonMap = new Map();

  init();

  async function init() {
    const state = await chrome.storage.local.get({
      enabled: false,
      downloadedImageKeys: []
    });

    downloadedKeys = new Set(Array.isArray(state.downloadedImageKeys) ? state.downloadedImageKeys : []);
    setEnabled(Boolean(state.enabled));

    chrome.storage.onChanged.addListener((changes, areaName) => {
      if (areaName !== "local") return;
      if (changes.enabled) setEnabled(Boolean(changes.enabled.newValue));
      if (changes.downloadedImageKeys) {
        downloadedKeys = new Set(Array.isArray(changes.downloadedImageKeys.newValue)
          ? changes.downloadedImageKeys.newValue
          : []);
        refreshDownloadedStates();
      }
    });

    const observer = new MutationObserver((records) => {
      if (!enabled) return;

      // Our own buttons change style/class while they are laid out. Ignoring
      // those mutations prevents a permanent scan -> layout -> mutation loop.
      const pageChanged = records.some((record) => {
        const target = record.target;
        return target !== overlay &&
          (!(target instanceof Element) || !target.closest(`#${OVERLAY_ID}`));
      });
      if (!pageChanged) return;

      queueScan();
      queueLayout();
    });

    observer.observe(document.documentElement, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ["src", "srcset", "data-src", "data-srcset", "style", "class", "hidden"]
    });

    document.addEventListener("load", (event) => {
      if (enabled && event.target instanceof HTMLImageElement) {
        queueScan();
        queueLayout();
      }
    }, true);

    document.addEventListener("scroll", queueLayout, true);
    window.addEventListener("resize", queueLayout, { passive: true });
    window.addEventListener("pageshow", () => {
      queueScan();
      queueLayout();
    }, { passive: true });
  }

  function setEnabled(next) {
    enabled = next;
    if (enabled) {
      ensureOverlay();
      scanImages();
      layoutButtons();
    } else {
      destroyOverlay();
    }
  }

  function ensureOverlay() {
    if (overlay?.isConnected) return overlay;
    overlay = document.getElementById(OVERLAY_ID);
    if (!overlay) {
      overlay = document.createElement("div");
      overlay.id = OVERLAY_ID;
      overlay.setAttribute("aria-hidden", "true");
      (document.body || document.documentElement).appendChild(overlay);
    }
    return overlay;
  }

  function queueScan() {
    if (!enabled || scanQueued) return;
    scanQueued = true;
    requestAnimationFrame(() => {
      scanQueued = false;
      scanImages();
    });
  }

  function queueLayout() {
    if (!enabled || layoutQueued) return;
    layoutQueued = true;
    requestAnimationFrame(() => {
      layoutQueued = false;
      layoutButtons();
    });
  }

  function scanImages() {
    if (!enabled) return;
    ensureOverlay();

    document.querySelectorAll("img").forEach((img) => {
      if (isEligibleImage(img)) attachButton(img);
    });

    for (const [img, button] of buttonMap) {
      if (!img.isConnected || !isEligibleImage(img)) removeButton(img, button);
    }
  }

  function isEligibleImage(img) {
    if (!(img instanceof HTMLImageElement) || !img.isConnected) return false;
    if (img.closest(`#${OVERLAY_ID}`)) return false;
    if (!img.complete || img.naturalWidth < MIN_NATURAL_SIZE || img.naturalHeight < MIN_NATURAL_SIZE) return false;
    if (!img.getClientRects().length) return false;

    const rect = img.getBoundingClientRect();
    if (rect.width < MIN_RENDERED_SIZE || rect.height < MIN_RENDERED_SIZE) return false;
    if (!isActuallyVisible(img)) return false;

    return buildCandidates(img).length > 0;
  }

  function attachButton(img) {
    if (buttonMap.has(img)) return;

    const button = document.createElement("button");
    button.type = "button";
    button.className = BUTTON_CLASS;
    // Start hidden so a newly discovered image cannot flash a button at 0,0
    // before its real, verified position has been calculated.
    button.hidden = true;

    const suppress = (event) => {
      event.preventDefault();
      event.stopPropagation();
      event.stopImmediatePropagation();
    };

    button.addEventListener("pointerdown", suppress, true);
    button.addEventListener("mousedown", suppress, true);
    button.addEventListener("click", async (event) => {
      suppress(event);
      if (button.dataset.busy === "1") return;

      const candidates = buildCandidates(img);
      if (!candidates.length) {
        flashError(button);
        return;
      }

      const keys = getDownloadKeys(candidates);
      if (keys.some((key) => downloadedKeys.has(key))) {
        setDownloadedButton(button, true);
        return;
      }

      button.dataset.busy = "1";
      button.classList.add("uid-busy");

      try {
        const result = await chrome.runtime.sendMessage({
          type: "DOWNLOAD_IMAGE",
          candidates,
          downloadKeys: keys,
          pageTitle: getImageTitle(img),
          pageUrl: location.href
        });

        if (!result?.ok) throw new Error(result?.error || "Download failed");
        keys.forEach((key) => downloadedKeys.add(key));
        setDownloadedButton(button, true);
      } catch (error) {
        console.warn("Universal Image Downloader:", error);
        flashError(button);
      } finally {
        button.dataset.busy = "0";
        button.classList.remove("uid-busy");
      }
    }, true);

    ensureOverlay().appendChild(button);
    buttonMap.set(img, button);
    updateButtonForImage(img, button);
    positionButton(img, button);
  }

  function removeButton(img, button) {
    button.remove();
    buttonMap.delete(img);
  }

  function layoutButtons() {
    if (!enabled) return;

    for (const [img, button] of buttonMap) {
      if (!img.isConnected || !isEligibleImage(img)) {
        removeButton(img, button);
        continue;
      }
      positionButton(img, button);
    }
  }

  function positionButton(img, button) {
    const rect = img.getBoundingClientRect();
    if (
      rect.bottom <= 0 || rect.right <= 0 ||
      rect.top >= window.innerHeight || rect.left >= window.innerWidth
    ) {
      hideButton(button);
      return;
    }

    const placement = findRealImagePlacement(img, getPaintedImageRect(img, rect), button);
    if (!placement) {
      hideButton(button);
      return;
    }

    button.style.top = `${Math.round(placement.top)}px`;
    button.style.left = `${Math.round(placement.left)}px`;
    button.hidden = false;
  }

  function hideButton(button) {
    button.hidden = true;
  }

  // IMPORTANT: the button is shown only if the actual IMG element is present at
  // the exact screen point underneath it. No shared-card/ancestor guessing.
  // This is what prevents orphan buttons from remaining over blank Pinterest areas.
  function findRealImagePlacement(img, rect, button) {
    const half = BUTTON_SIZE / 2;
    const minX = Math.max(half + EDGE_GAP, rect.left + half + EDGE_GAP);
    const maxX = Math.min(window.innerWidth - half - EDGE_GAP, rect.right - half - EDGE_GAP);
    const minY = Math.max(half + EDGE_GAP, rect.top + half + EDGE_GAP);
    const maxY = Math.min(window.innerHeight - half - EDGE_GAP, rect.bottom - half - EDGE_GAP);
    if (minX > maxX || minY > maxY) return null;

    const xCandidates = [maxX];
    const fallbackX = Math.max(minX, maxX - Math.min(42, Math.max(0, rect.width - BUTTON_SIZE - EDGE_GAP * 2)));
    if (Math.abs(fallbackX - maxX) >= 18) xCandidates.push(fallbackX);

    for (const x of xCandidates) {
      for (let y = minY; y <= maxY; y += PROBE_STEP) {
        if (pointContainsActualImage(img, x, y, button)) {
          return { left: x - half, top: y - half };
        }
      }
      if (pointContainsActualImage(img, x, maxY, button)) {
        return { left: x - half, top: maxY - half };
      }
    }

    return null;
  }

  function pointContainsActualImage(img, x, y, button) {
    if (x < 0 || y < 0 || x >= window.innerWidth || y >= window.innerHeight) return false;

    const wasHidden = button.hidden;
    button.hidden = true;

    let stack = [];
    try {
      stack = document.elementsFromPoint(x, y);
    } finally {
      button.hidden = wasHidden;
    }

    return stack.includes(img);
  }

  // elementsFromPoint() treats the entire IMG box as the image, including the
  // empty letterbox created by object-fit: contain. Restrict placement to the
  // pixels where the image itself is painted.
  function getPaintedImageRect(img, rect) {
    const style = getComputedStyle(img);
    const fit = style.objectFit;
    if (!fit || fit === "fill" || fit === "cover") return rect;

    const naturalWidth = img.naturalWidth;
    const naturalHeight = img.naturalHeight;
    if (!naturalWidth || !naturalHeight || !rect.width || !rect.height) return rect;

    const containScale = Math.min(rect.width / naturalWidth, rect.height / naturalHeight);
    let scale = containScale;
    if (fit === "none") scale = 1;
    if (fit === "scale-down") scale = Math.min(1, containScale);

    const paintedWidth = naturalWidth * scale;
    const paintedHeight = naturalHeight * scale;
    const [positionX = "50%", positionY = "50%"] = style.objectPosition.split(/\s+/);
    const paintedLeft = rect.left + resolveObjectPosition(positionX, rect.width - paintedWidth);
    const paintedTop = rect.top + resolveObjectPosition(positionY, rect.height - paintedHeight);

    return {
      left: Math.max(rect.left, paintedLeft),
      top: Math.max(rect.top, paintedTop),
      right: Math.min(rect.right, paintedLeft + paintedWidth),
      bottom: Math.min(rect.bottom, paintedTop + paintedHeight),
      width: Math.max(0, Math.min(rect.right, paintedLeft + paintedWidth) - Math.max(rect.left, paintedLeft)),
      height: Math.max(0, Math.min(rect.bottom, paintedTop + paintedHeight) - Math.max(rect.top, paintedTop))
    };
  }

  function resolveObjectPosition(value, freeSpace) {
    const keyword = { left: 0, top: 0, center: 0.5, right: 1, bottom: 1 }[value];
    if (keyword !== undefined) return freeSpace * keyword;
    if (value.endsWith("%")) return freeSpace * ((parseFloat(value) || 0) / 100);
    if (value.endsWith("px")) return parseFloat(value) || 0;
    return freeSpace / 2;
  }

  function isActuallyVisible(img) {
    if (img.hidden || img.getAttribute("aria-hidden") === "true") return false;

    let node = img;
    for (; node; node = node.parentElement) {
      const style = getComputedStyle(node);
      if (style.display === "none" || style.visibility === "hidden" || style.visibility === "collapse") return false;
      if (Number(style.opacity) <= 0.01) return false;
      if (style.contentVisibility === "hidden") return false;
      if (node.getAttribute?.("aria-hidden") === "true") return false;
    }
    return true;
  }

  function buildCandidates(img) {
    const scored = [];
    const add = (value, score = 0) => {
      if (!value) return;
      const url = normalizeCandidateUrl(value);
      if (!url) return;
      scored.push({ url, score });
    };

    let node = img;
    for (let depth = 0; node && depth < 5; depth += 1, node = node.parentElement) {
      if (node instanceof HTMLAnchorElement) {
        addGoogleOriginalFromLink(node.href, add);
        if (looksLikeDirectImageUrl(node.href)) add(node.href, 60000);
      }
    }

    addGoogleOriginalFromLink(location.href, add);

    collectSrcset(img.getAttribute("srcset"), 40000, add);
    collectSrcset(img.getAttribute("data-srcset"), 38000, add);

    [
      "data-original",
      "data-original-src",
      "data-full",
      "data-full-src",
      "data-hires",
      "data-high-res-src",
      "data-lazy-src",
      "data-src"
    ].forEach((name, index) => add(img.getAttribute(name), 35000 - index));

    addPinterestOriginal(img.currentSrc, 70000, add);
    addPinterestOriginal(img.src, 69000, add);

    add(img.currentSrc, 30000);
    add(img.src, 29000);

    const bestByUrl = new Map();
    for (const item of scored) {
      const previous = bestByUrl.get(item.url);
      if (!previous || item.score > previous.score) bestByUrl.set(item.url, item);
    }

    return [...bestByUrl.values()]
      .sort((a, b) => b.score - a.score)
      .map((item) => item.url);
  }

  function collectSrcset(srcset, baseScore, add) {
    if (!srcset) return;
    srcset.split(",").forEach((entry) => {
      const parts = entry.trim().split(/\s+/);
      if (!parts[0]) return;
      const descriptor = parts[1] || "";
      let bonus = 0;
      if (descriptor.endsWith("w")) bonus = parseInt(descriptor, 10) || 0;
      if (descriptor.endsWith("x")) bonus = (parseFloat(descriptor) || 0) * 10000;
      add(parts[0], baseScore + bonus);
    });
  }

  function addGoogleOriginalFromLink(value, add) {
    if (!value) return;
    try {
      const url = new URL(value, location.href);
      ["imgurl", "mediaurl"].forEach((key) => {
        const candidate = url.searchParams.get(key);
        if (candidate) add(candidate, 80000);
      });
    } catch (_) {}
  }

  function addPinterestOriginal(value, score, add) {
    if (!value) return;
    try {
      const url = new URL(value, location.href);
      if (!/(^|\.)pinimg\.com$/i.test(url.hostname)) return;
      const parts = url.pathname.split("/").filter(Boolean);
      if (!parts.length) return;
      if (parts[0].toLowerCase() !== "originals" && /^(\d+x|\d+x\d+|\d+)$/.test(parts[0])) {
        parts[0] = "originals";
        url.pathname = "/" + parts.join("/");
        url.search = "";
      }
      add(url.href, score);
    } catch (_) {}
  }

  function normalizeCandidateUrl(value) {
    try {
      const url = new URL(value, location.href);
      if (["http:", "https:", "data:"].includes(url.protocol)) return url.href;
      return "";
    } catch (_) {
      return "";
    }
  }

  function looksLikeDirectImageUrl(value) {
    try {
      const url = new URL(value, location.href);
      return /\.(jpe?g|png|webp|gif|avif|bmp|svg)(?:$|[?#])/i.test(url.pathname + url.search);
    } catch (_) {
      return false;
    }
  }

  function getImageTitle(img) {
    const alt = (img.alt || "").trim();
    if (alt.length >= 2) return alt;

    const title = (img.title || "").trim();
    if (title.length >= 2) return title;

    const pageTitle = (document.title || "").trim();
    return pageTitle || "image";
  }

  function getDownloadKeys(candidates) {
    const keys = [];
    const seen = new Set();

    for (const candidate of candidates.slice(0, 12)) {
      const identity = canonicalizeForIdentity(candidate);
      if (!identity) continue;
      const key = hashIdentity(identity);
      if (!seen.has(key)) {
        seen.add(key);
        keys.push(key);
      }
    }

    return keys;
  }

  function canonicalizeForIdentity(value) {
    if (!value) return "";
    if (value.startsWith("data:")) return value.length > 4096 ? value.slice(0, 4096) : value;

    try {
      const url = new URL(value, location.href);
      url.hash = "";
      url.hostname = url.hostname.toLowerCase();

      if (/(^|\.)pinimg\.com$/i.test(url.hostname)) {
        const parts = url.pathname.split("/").filter(Boolean);
        if (parts.length && parts[0].toLowerCase() !== "originals" && /^(\d+x|\d+x\d+|\d+)$/.test(parts[0])) {
          parts[0] = "originals";
          url.pathname = "/" + parts.join("/");
        }
        url.search = "";
        return url.href;
      }

      [
        "utm_source", "utm_medium", "utm_campaign", "utm_term", "utm_content",
        "gclid", "fbclid", "igshid", "ref", "referrer"
      ].forEach((key) => url.searchParams.delete(key));

      return url.href;
    } catch (_) {
      return String(value);
    }
  }

  function hashIdentity(text) {
    let h1 = 0x811c9dc5;
    let h2 = 0x9e3779b9;

    for (let i = 0; i < text.length; i += 1) {
      const code = text.charCodeAt(i);
      h1 ^= code;
      h1 = Math.imul(h1, 0x01000193);
      h2 ^= code + ((i + 1) * 131);
      h2 = Math.imul(h2, 0x85ebca6b);
      h2 ^= h2 >>> 13;
    }

    return `${(h1 >>> 0).toString(16).padStart(8, "0")}${(h2 >>> 0).toString(16).padStart(8, "0")}`;
  }

  function refreshDownloadedStates() {
    for (const [img, button] of buttonMap) {
      if (img.isConnected) updateButtonForImage(img, button);
    }
  }

  function updateButtonForImage(img, button) {
    const keys = getDownloadKeys(buildCandidates(img));
    setDownloadedButton(button, keys.some((key) => downloadedKeys.has(key)));
  }

  function setDownloadedButton(button, downloaded) {
    button.classList.toggle("uid-downloaded", downloaded);
    button.setAttribute("aria-label", downloaded ? "Already downloaded" : "Download image");
    button.setAttribute("title", downloaded ? "Already downloaded" : "Download image");

    if (downloaded) {
      button.innerHTML = `
        <svg viewBox="0 0 24 24" aria-hidden="true">
          <path d="M9.1 16.2 4.9 12l-1.4 1.4 5.6 5.6L21 7.1l-1.4-1.4-10.5 10.5Z"/>
        </svg>`;
    } else {
      button.innerHTML = `
        <svg viewBox="0 0 24 24" aria-hidden="true">
          <path d="M12 3a1 1 0 0 1 1 1v9.586l3.293-3.293a1 1 0 1 1 1.414 1.414l-5 5a1 1 0 0 1-1.414 0l-5-5a1 1 0 0 1 1.414-1.414L11 13.586V4a1 1 0 0 1 1-1Z"/>
          <path d="M5 19a1 1 0 0 1 1-1h12a1 1 0 1 1 0 2H6a1 1 0 0 1-1-1Z"/>
        </svg>`;
    }
  }

  function flashError(button) {
    button.classList.remove("uid-error");
    void button.offsetWidth;
    button.classList.add("uid-error");
    setTimeout(() => button.classList.remove("uid-error"), 900);
  }

  function destroyOverlay() {
    for (const button of buttonMap.values()) button.remove();
    buttonMap.clear();
    if (overlay) overlay.remove();
    overlay = null;
  }
})();
