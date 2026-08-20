const OFF_ICONS = {
  16: 'icons/off16.png',
  32: 'icons/off32.png',
  48: 'icons/off48.png',
  128: 'icons/off128.png'
};

const ON_ICONS = {
  16: 'icons/on16.png',
  32: 'icons/on32.png',
  48: 'icons/on48.png',
  128: 'icons/on128.png'
};

async function getEnabled() {
  const { enabled = false } = await chrome.storage.local.get('enabled');
  return Boolean(enabled);
}

async function setActionState(enabled) {
  await chrome.action.setIcon({ path: enabled ? ON_ICONS : OFF_ICONS });
  await chrome.action.setTitle({
    title: enabled ? 'All Image URL Copier: ON' : 'All Image URL Copier: OFF'
  });
  await chrome.action.setBadgeText({ text: enabled ? 'ON' : '' });
  if (enabled) {
    await chrome.action.setBadgeBackgroundColor({ color: '#F4C430' });
    await chrome.action.setBadgeTextColor({ color: '#111111' }).catch(() => {});
  }
}

async function sendStateToTab(tabId, enabled) {
  if (!tabId) return;

  try {
    await chrome.tabs.sendMessage(tabId, {
      type: 'IMAGE_URL_COPIER_SET_ENABLED',
      enabled
    });
    return;
  } catch (_) {}

  try {
    await chrome.scripting.executeScript({
      target: { tabId },
      files: ['content.js']
    });
    await chrome.tabs.sendMessage(tabId, {
      type: 'IMAGE_URL_COPIER_SET_ENABLED',
      enabled
    });
  } catch (_) {
    // Chrome internal pages, Web Store, built-in PDF viewer, etc. can block injection.
  }
}

function normalizeHttpUrl(raw) {
  if (!raw) return '';
  let value = String(raw).trim().replace(/^['"]|['"]$/g, '');
  value = value
    .replace(/\\u0026/gi, '&')
    .replace(/\\u003d/gi, '=')
    .replace(/\\u002f/gi, '/')
    .replace(/\\\//g, '/');

  for (let i = 0; i < 3; i++) {
    try {
      const decoded = decodeURIComponent(value);
      if (decoded === value) break;
      value = decoded;
    } catch (_) {
      break;
    }
  }

  try {
    const u = new URL(value);
    if (!/^https?:$/.test(u.protocol)) return '';
    return u.href;
  } catch (_) {
    return '';
  }
}

function hostOf(raw) {
  try { return new URL(raw).hostname.toLowerCase(); }
  catch (_) { return ''; }
}

function isGoogleThumbnail(raw) {
  const url = normalizeHttpUrl(raw);
  if (!url) return false;
  const h = hostOf(url);
  return (
    /(^|\.)encrypted-tbn\d*\.gstatic\.com$/.test(h) ||
    /(^|\.)tbn\d*\.gstatic\.com$/.test(h) ||
    (/gstatic\.com$/.test(h) && /[?&]q=tbn:/i.test(url))
  );
}

function looksLikeImagePath(raw) {
  const url = normalizeHttpUrl(raw);
  if (!url) return false;
  try {
    const u = new URL(url);
    return /\.(?:avif|bmp|gif|ico|jpe?g|jxl|png|svg|webp|tiff?)(?:$|[?#])/i.test(u.pathname + u.search + u.hash);
  } catch (_) {
    return false;
  }
}

function isHtmlContentType(contentType) {
  return /(?:text\/html|application\/xhtml\+xml)/i.test(contentType || '');
}

function isImageContentType(contentType) {
  return /^image\//i.test((contentType || '').trim());
}

function wikimediaRedirectFromFilePage(raw) {
  const url = normalizeHttpUrl(raw);
  if (!url) return '';

  try {
    const u = new URL(url);
    if (!/(^|\.)(?:wikipedia|wikimedia|wiktionary|wikivoyage|wikibooks|wikiquote|wikinews|wikisource|wikiversity)\.org$/i.test(u.hostname)) {
      return '';
    }

    const m = u.pathname.match(/^\/wiki\/File:(.+)$/i);
    if (!m) return '';

    const filename = decodeURIComponent(m[1]).replace(/_/g, ' ');
    return `${u.origin}/wiki/Special:Redirect/file/${encodeURIComponent(filename).replace(/%20/g, '_')}`;
  } catch (_) {
    return '';
  }
}

function nestedImageCandidates(raw) {
  const url = normalizeHttpUrl(raw);
  if (!url) return [];

  const out = [];
  try {
    const u = new URL(url);
    const keys = [
      'imgurl', 'imageurl', 'image_url', 'mediaurl', 'media_url', 'iurl', 'ou',
      'original', 'originalurl', 'original_url', 'full', 'fullurl', 'full_url',
      'src', 'source', 'url', 'u'
    ];
    for (const key of keys) {
      const v = u.searchParams.get(key);
      const n = normalizeHttpUrl(v);
      if (n && n !== url) out.push(n);
    }
  } catch (_) {}
  return out;
}

async function inspectUrl(raw, timeoutMs = 6500) {
  const url = normalizeHttpUrl(raw);
  if (!url || isGoogleThumbnail(url)) return null;

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  try {
    let response;
    try {
      response = await fetch(url, {
        method: 'HEAD',
        redirect: 'follow',
        cache: 'no-store',
        credentials: 'omit',
        signal: controller.signal
      });
    } catch (_) {
      response = null;
    }

    if (response) {
      const finalUrl = normalizeHttpUrl(response.url) || url;
      const type = response.headers.get('content-type') || '';
      if (isImageContentType(type)) {
        return { url: finalUrl, contentType: type, verified: true };
      }
      if (isHtmlContentType(type)) return null;
      if (response.ok && looksLikeImagePath(finalUrl) && !type) {
        return { url: finalUrl, contentType: '', verified: true };
      }
    }

    // Some CDNs reject HEAD. Ask only for the first bytes, inspect headers, then cancel the body.
    response = await fetch(url, {
      method: 'GET',
      redirect: 'follow',
      cache: 'no-store',
      credentials: 'omit',
      headers: { Range: 'bytes=0-1023' },
      signal: controller.signal
    });

    const finalUrl = normalizeHttpUrl(response.url) || url;
    const type = response.headers.get('content-type') || '';
    try { await response.body?.cancel(); } catch (_) {}

    if (isImageContentType(type)) {
      return { url: finalUrl, contentType: type, verified: true };
    }
    if (isHtmlContentType(type)) return null;
    if (response.ok && looksLikeImagePath(finalUrl)) {
      return { url: finalUrl, contentType: type, verified: true };
    }
  } catch (_) {
    // Network errors are handled by trying the next candidate.
  } finally {
    clearTimeout(timer);
  }

  return null;
}

async function resolveDirectImage(candidates) {
  const queue = [];
  const seen = new Set();

  const add = value => {
    const u = normalizeHttpUrl(value);
    if (!u || seen.has(u) || isGoogleThumbnail(u)) return;
    seen.add(u);
    queue.push(u);
  };

  for (const raw of Array.isArray(candidates) ? candidates : []) {
    // Nested source URLs are tried before the wrapper/proxy itself.
    for (const nested of nestedImageCandidates(raw)) add(nested);

    const wikiRedirect = wikimediaRedirectFromFilePage(raw);
    if (wikiRedirect) add(wikiRedirect);

    add(raw);
  }

  // Prefer obvious image paths first, then image endpoints without a file extension.
  queue.sort((a, b) => Number(looksLikeImagePath(b)) - Number(looksLikeImagePath(a)));

  for (const candidate of queue.slice(0, 24)) {
    const result = await inspectUrl(candidate);
    if (result?.url && !isGoogleThumbnail(result.url)) return result;
  }

  return null;
}

chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  if (message?.type !== 'AIUC_RESOLVE_DIRECT_IMAGE') return;

  resolveDirectImage(message.candidates)
    .then(result => sendResponse({ ok: Boolean(result), result: result || null }))
    .catch(() => sendResponse({ ok: false, result: null }));
  return true;
});

chrome.runtime.onInstalled.addListener(async () => {
  const stored = await chrome.storage.local.get('enabled');
  if (typeof stored.enabled !== 'boolean') {
    await chrome.storage.local.set({ enabled: false });
  }
  await setActionState(Boolean(stored.enabled));
});

chrome.runtime.onStartup.addListener(async () => {
  await setActionState(await getEnabled());
});

chrome.action.onClicked.addListener(async tab => {
  const enabled = !(await getEnabled());
  await chrome.storage.local.set({ enabled });
  await setActionState(enabled);

  await sendStateToTab(tab.id, enabled);

  const tabs = await chrome.tabs.query({});
  await Promise.allSettled(
    tabs
      .filter(t => t.id && t.id !== tab.id && /^(?:https?|file):/.test(t.url || ''))
      .map(t => sendStateToTab(t.id, enabled))
  );
});

chrome.tabs.onUpdated.addListener(async (tabId, changeInfo) => {
  if (changeInfo.status !== 'complete') return;
  if (await getEnabled()) await sendStateToTab(tabId, true);
});
