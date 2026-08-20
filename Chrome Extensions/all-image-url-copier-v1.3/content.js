(() => {
  if (window.__ALL_IMAGE_URL_COPIER_V13_LOADED__) return;
  window.__ALL_IMAGE_URL_COPIER_V13_LOADED__ = true;

  const BUTTON_SIZE = 28;
  const MIN_IMAGE_SIZE = 38;
  const overlays = new Map();
  const copiedUrls = new Set();
  let enabled = false;
  let rafPending = false;
  let scanTimer = null;
  let mutationObserver = null;

  const style = document.createElement('style');
  style.id = 'all-image-url-copier-style-v13';
  style.textContent = `
    .aiuc-copy-btn {
      position: fixed !important;
      z-index: 2147483647 !important;
      width: ${BUTTON_SIZE}px !important;
      height: ${BUTTON_SIZE}px !important;
      min-width: ${BUTTON_SIZE}px !important;
      min-height: ${BUTTON_SIZE}px !important;
      padding: 0 !important;
      margin: 0 !important;
      border: 1px solid rgba(0,0,0,.45) !important;
      border-radius: 7px !important;
      background: #f4c430 !important;
      color: #111 !important;
      display: flex !important;
      align-items: center !important;
      justify-content: center !important;
      box-shadow: 0 1px 6px rgba(0,0,0,.35) !important;
      cursor: pointer !important;
      opacity: .96 !important;
      line-height: 1 !important;
      font-family: Arial, sans-serif !important;
      user-select: none !important;
      -webkit-user-select: none !important;
      transform: none !important;
    }
    .aiuc-copy-btn:hover { filter: brightness(1.08) !important; transform: scale(1.06) !important; }
    .aiuc-copy-btn:active { transform: scale(.94) !important; }
    .aiuc-copy-btn.aiuc-working { opacity: .72 !important; cursor: wait !important; }
    .aiuc-copy-btn svg { width: 17px !important; height: 17px !important; pointer-events: none !important; }
    .aiuc-toast {
      position: fixed !important;
      z-index: 2147483647 !important;
      left: 50% !important;
      bottom: 24px !important;
      transform: translateX(-50%) !important;
      background: rgba(20,20,20,.95) !important;
      color: #fff !important;
      border: 1px solid rgba(255,255,255,.18) !important;
      border-radius: 8px !important;
      padding: 8px 12px !important;
      font: 600 13px/1.25 Arial, sans-serif !important;
      box-shadow: 0 2px 12px rgba(0,0,0,.35) !important;
      pointer-events: none !important;
      max-width: min(560px, calc(100vw - 24px)) !important;
      text-align: center !important;
    }
  `;
  (document.head || document.documentElement).appendChild(style);

  function normalizeUrl(raw) {
    if (!raw) return '';
    let value = String(raw).trim().replace(/^['"]|['"]$/g, '');
    if (!value || /^(?:data|blob|javascript|about):/i.test(value)) return '';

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
      const u = new URL(value, location.href);
      if (!/^https?:$/.test(u.protocol)) return '';
      return u.href;
    } catch (_) {
      return '';
    }
  }

  function hostOf(raw) {
    try { return new URL(raw, location.href).hostname.toLowerCase(); }
    catch (_) { return ''; }
  }

  function isGooglePage() {
    return /(^|\.)google\./i.test(location.hostname);
  }

  function isGoogleThumbnail(raw) {
    const url = normalizeUrl(raw);
    if (!url) return false;
    const h = hostOf(url);
    return (
      /(^|\.)encrypted-tbn\d*\.gstatic\.com$/.test(h) ||
      /(^|\.)tbn\d*\.gstatic\.com$/.test(h) ||
      (/gstatic\.com$/.test(h) && /[?&]q=tbn:/i.test(url))
    );
  }

  function looksLikeImagePath(raw) {
    const url = normalizeUrl(raw);
    if (!url) return false;
    try {
      const u = new URL(url);
      return /\.(?:avif|bmp|gif|ico|jpe?g|jxl|png|svg|webp|tiff?)(?:$|[?#])/i.test(u.pathname + u.search + u.hash);
    } catch (_) {
      return false;
    }
  }

  function srcsetUrls(srcset) {
    if (!srcset) return [];
    return srcset
      .split(',')
      .map(part => part.trim())
      .filter(Boolean)
      .map(part => {
        const pieces = part.split(/\s+/);
        const descriptor = pieces[1] || '';
        const score = /w$/i.test(descriptor) ? parseFloat(descriptor) : /x$/i.test(descriptor) ? parseFloat(descriptor) * 10000 : 0;
        return { url: normalizeUrl(pieces[0]), score: Number.isFinite(score) ? score : 0 };
      })
      .filter(x => x.url)
      .sort((a, b) => b.score - a.score)
      .map(x => x.url);
  }

  function urlsFromQuery(raw) {
    const href = normalizeUrl(raw);
    if (!href) return [];
    const out = [];
    try {
      const u = new URL(href);
      const keys = [
        'imgurl', 'imageurl', 'image_url', 'mediaurl', 'media_url', 'iurl', 'ou',
        'original', 'originalurl', 'original_url', 'full', 'fullurl', 'full_url',
        'src', 'source'
      ];
      for (const key of keys) {
        const v = normalizeUrl(u.searchParams.get(key));
        if (v) out.push(v);
      }

      // Generic url/u are only accepted here when they themselves look like an image.
      for (const key of ['url', 'u', 'q']) {
        const v = normalizeUrl(u.searchParams.get(key));
        if (v && looksLikeImagePath(v)) out.push(v);
      }
    } catch (_) {}
    return out;
  }

  function urlsFromText(raw) {
    const text = String(raw || '');
    if (!text) return [];
    const out = [];
    let m;

    const labelled = /(?:imgurl|imageurl|image_url|mediaurl|media_url|iurl|ou|original(?:_?url)?|full(?:_?url)?|src)\s*["'=:\\]+\s*(https?:\\?\/\\?\/[^"'\s,}\]]+)/gi;
    while ((m = labelled.exec(text))) {
      const u = normalizeUrl(m[1]);
      if (u) out.push(u);
    }

    const generic = /https?:\\?\/\\?\/[^"'\s<>\])}]+/gi;
    while ((m = generic.exec(text))) {
      const u = normalizeUrl(m[0]);
      if (u && looksLikeImagePath(u)) out.push(u);
    }

    return out;
  }

  function isWikiFilePage(raw) {
    const url = normalizeUrl(raw);
    if (!url) return false;
    try {
      const u = new URL(url);
      return /(^|\.)(?:wikipedia|wikimedia|wiktionary|wikivoyage|wikibooks|wikiquote|wikinews|wikisource|wikiversity)\.org$/i.test(u.hostname) && /^\/wiki\/File:/i.test(u.pathname);
    } catch (_) {
      return false;
    }
  }

  function collectAttributeCandidates(el, out, includePageLinks = false) {
    if (!(el instanceof Element)) return;

    const priority = [
      'data-iurl', 'data-ou', 'data-imgurl', 'data-image-url', 'data-mediaurl',
      'data-original', 'data-original-src', 'data-full-src', 'data-full-url',
      'data-large-src', 'data-src', 'data-lazy-src', 'src'
    ];

    for (const name of priority) {
      const value = el.getAttribute(name);
      if (!value) continue;
      const direct = normalizeUrl(value);
      if (direct) out.push(direct);
      out.push(...urlsFromText(value), ...urlsFromQuery(value));
    }

    for (const attr of Array.from(el.attributes || [])) {
      if (!/(?:img|image|media|original|full|src|url|ou)/i.test(attr.name)) continue;
      const direct = normalizeUrl(attr.value);
      if (direct && (looksLikeImagePath(direct) || /(?:img|image|media|original|full|src|ou)/i.test(attr.name))) {
        out.push(direct);
      }
      out.push(...urlsFromText(attr.value), ...urlsFromQuery(attr.value));
    }

    if (includePageLinks && el instanceof HTMLAnchorElement) {
      const href = normalizeUrl(el.getAttribute('href'));
      if (href) {
        out.push(...urlsFromQuery(href));
        // Direct image links are safe candidates. Wikimedia File pages are handled
        // specially by the background resolver and converted to the raw media file.
        if (looksLikeImagePath(href) || isWikiFilePage(href)) out.push(href);
      }
    }
  }

  function collectCandidates(img) {
    const out = [];
    const add = value => {
      const u = normalizeUrl(value);
      if (u && !isGoogleThumbnail(u)) out.push(u);
    };

    // Browser-selected source first, then largest srcset/source candidates.
    add(img.currentSrc);
    add(img.src);
    srcsetUrls(img.getAttribute('srcset')).forEach(add);
    srcsetUrls(img.getAttribute('data-srcset')).forEach(add);

    if (img.parentElement instanceof HTMLPictureElement) {
      for (const source of img.parentElement.querySelectorAll('source[srcset]')) {
        srcsetUrls(source.getAttribute('srcset')).forEach(add);
      }
    }

    const own = [];
    collectAttributeCandidates(img, own, false);
    own.forEach(add);

    // Walk only the nearby result/card hierarchy. Do NOT use ordinary webpage links.
    let node = img;
    for (let depth = 0; node && depth < 9; depth++, node = node.parentElement) {
      const local = [];
      collectAttributeCandidates(node, local, true);
      local.forEach(add);

      const anchor = node instanceof HTMLAnchorElement ? node : null;
      if (anchor) {
        const href = normalizeUrl(anchor.getAttribute('href'));
        if (href) {
          urlsFromQuery(href).forEach(add);
          if (looksLikeImagePath(href) || isWikiFilePage(href)) add(href);
        }
      }

      // Search a small local card for explicit image metadata only.
      const dataNodes = node.querySelectorAll?.(
        '[data-iurl],[data-ou],[data-imgurl],[data-image-url],[data-mediaurl],[data-original],[data-original-src],[data-full-src],[data-full-url],[data-large-src]'
      );
      if (dataNodes && dataNodes.length <= 80) {
        for (const el of dataNodes) {
          const localData = [];
          collectAttributeCandidates(el, localData, false);
          localData.forEach(add);
        }
      }

      const anchors = node.querySelectorAll?.('a[href]');
      if (anchors && anchors.length <= 45) {
        for (const a of anchors) {
          const href = normalizeUrl(a.getAttribute('href'));
          if (!href) continue;
          urlsFromQuery(href).forEach(add);
          if (looksLikeImagePath(href) || isWikiFilePage(href)) add(href);
        }
      }

      if ((node.querySelectorAll?.('img').length || 0) > 14) break;
    }

    // ChatGPT/web-search UIs often attach the original URL to sibling wrappers or
    // anchors. We still only submit image-looking/explicit image metadata candidates;
    // the background verifies MIME type before anything is copied.
    if (/^(?:chatgpt\.com|chat\.openai\.com)$/i.test(location.hostname)) {
      const card = img.closest('a,figure,[data-testid],[role="group"],article') || img.parentElement;
      if (card) {
        for (const el of card.querySelectorAll?.('a[href],[data-src],[data-image-url],[data-original],[data-full-src],img[src]') || []) {
          const local = [];
          collectAttributeCandidates(el, local, true);
          local.forEach(add);
        }
      }
    }

    // Stable de-dupe while preserving order.
    return [...new Set(out)].slice(0, 40);
  }

  function showToast(text) {
    document.querySelectorAll('.aiuc-toast').forEach(el => el.remove());
    const toast = document.createElement('div');
    toast.className = 'aiuc-toast';
    toast.textContent = text;
    document.documentElement.appendChild(toast);
    setTimeout(() => toast.remove(), 1700);
  }

  async function copyText(text) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch (_) {
      const ta = document.createElement('textarea');
      ta.value = text;
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
      ta.style.pointerEvents = 'none';
      document.documentElement.appendChild(ta);
      ta.focus();
      ta.select();
      const ok = document.execCommand('copy');
      ta.remove();
      return ok;
    }
  }

  const COPY_ICON = `
    <svg viewBox="0 0 24 24" aria-hidden="true">
      <path fill="currentColor" d="M8 7V5a3 3 0 0 1 3-3h8a3 3 0 0 1 3 3v8a3 3 0 0 1-3 3h-2v3a3 3 0 0 1-3 3H6a4 4 0 0 1-4-4v-7a4 4 0 0 1 4-4h2Zm3-3a1 1 0 0 0-1 1v2h4a3 3 0 0 1 3 3v4h2a1 1 0 0 0 1-1V5a1 1 0 0 0-1-1h-8Zm3 5H6a2 2 0 0 0-2 2v7a2 2 0 0 0 2 2h8a1 1 0 0 0 1-1v-9a1 1 0 0 0-1-1Z"/>
    </svg>`;

  const CHECK_ICON = `
    <svg viewBox="0 0 24 24" aria-hidden="true">
      <path fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round" d="M5 12.5 9.5 17 19 7"/>
    </svg>`;

  const WAIT_ICON = `
    <svg viewBox="0 0 24 24" aria-hidden="true">
      <path fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" d="M12 3a9 9 0 1 0 9 9"/>
    </svg>`;

  function setButtonState(btn, state) {
    btn.classList.toggle('aiuc-working', state === 'working');
    btn.innerHTML = state === 'copied' ? CHECK_ICON : state === 'working' ? WAIT_ICON : COPY_ICON;
    btn.title = state === 'copied' ? 'Direct image address copied' : state === 'working' ? 'Finding direct image address…' : 'Copy direct image address';
    btn.setAttribute('aria-label', btn.title);
  }

  async function resolveDirectImage(candidates) {
    try {
      const response = await chrome.runtime.sendMessage({
        type: 'AIUC_RESOLVE_DIRECT_IMAGE',
        candidates
      });
      return response?.ok ? response.result : null;
    } catch (_) {
      return null;
    }
  }

  function createButton(img) {
    if (overlays.has(img)) return overlays.get(img);

    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'aiuc-copy-btn';
    setButtonState(btn, 'idle');

    btn.addEventListener('pointerdown', e => {
      e.preventDefault();
      e.stopPropagation();
    }, true);

    btn.addEventListener('click', async e => {
      e.preventDefault();
      e.stopPropagation();
      if (btn.classList.contains('aiuc-working')) return;

      setButtonState(btn, 'working');
      const candidates = collectCandidates(img);

      if (!candidates.length) {
        setButtonState(btn, 'idle');
        showToast('No direct image address found');
        return;
      }

      const result = await resolveDirectImage(candidates);
      if (!result?.url) {
        setButtonState(btn, 'idle');
        showToast(isGooglePage() ? 'No original/direct image address exposed for this result' : 'No direct image address found');
        return;
      }

      const ok = await copyText(result.url);
      if (!ok) {
        setButtonState(btn, 'idle');
        showToast('Copy failed');
        return;
      }

      copiedUrls.add(result.url);
      btn.dataset.aiucCopiedUrl = result.url;
      setButtonState(btn, 'copied');
      showToast('Direct image address copied ✓');
    }, true);

    document.documentElement.appendChild(btn);
    overlays.set(img, btn);
    return btn;
  }

  function isEligible(img) {
    if (!(img instanceof HTMLImageElement) || !img.isConnected) return false;
    const rect = img.getBoundingClientRect();
    if (rect.width < MIN_IMAGE_SIZE || rect.height < MIN_IMAGE_SIZE) return false;
    const cs = getComputedStyle(img);
    return cs.display !== 'none' && cs.visibility !== 'hidden' && Number(cs.opacity) !== 0;
  }

  function updatePositions() {
    rafPending = false;
    if (!enabled) return;

    for (const [img, btn] of overlays) {
      if (!img.isConnected) {
        btn.remove();
        overlays.delete(img);
        continue;
      }

      const rect = img.getBoundingClientRect();
      const visible =
        rect.width >= MIN_IMAGE_SIZE && rect.height >= MIN_IMAGE_SIZE &&
        rect.bottom > 0 && rect.right > 0 && rect.top < innerHeight && rect.left < innerWidth;

      if (!visible) {
        btn.style.display = 'none';
        continue;
      }

      btn.style.display = 'flex';
      btn.style.top = `${Math.max(2, rect.top + 6)}px`;
      btn.style.left = `${Math.max(2, Math.min(innerWidth - BUTTON_SIZE - 2, rect.right - BUTTON_SIZE - 6))}px`;
    }
  }

  function requestPositionUpdate() {
    if (rafPending) return;
    rafPending = true;
    requestAnimationFrame(updatePositions);
  }

  function scanImages() {
    if (!enabled) return;
    for (const img of Array.from(document.images || [])) {
      if (isEligible(img)) createButton(img);
    }
    requestPositionUpdate();
  }

  function start() {
    if (enabled) return;
    enabled = true;
    scanImages();

    mutationObserver = new MutationObserver(() => {
      clearTimeout(scanTimer);
      scanTimer = setTimeout(scanImages, 70);
    });
    mutationObserver.observe(document.documentElement, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: [
        'src', 'srcset', 'data-src', 'data-iurl', 'data-ou', 'data-imgurl',
        'data-image-url', 'data-mediaurl', 'data-original', 'data-original-src',
        'data-full-src', 'data-full-url', 'href', 'style', 'class'
      ]
    });

    window.addEventListener('scroll', requestPositionUpdate, true);
    window.addEventListener('resize', requestPositionUpdate, true);
  }

  function stop() {
    if (!enabled) return;
    enabled = false;
    mutationObserver?.disconnect();
    mutationObserver = null;
    clearTimeout(scanTimer);
    for (const [, btn] of overlays) btn.remove();
    overlays.clear();
    window.removeEventListener('scroll', requestPositionUpdate, true);
    window.removeEventListener('resize', requestPositionUpdate, true);
  }

  function setEnabled(value) {
    value ? start() : stop();
  }

  chrome.runtime.onMessage.addListener(message => {
    if (message?.type === 'IMAGE_URL_COPIER_SET_ENABLED') {
      setEnabled(Boolean(message.enabled));
    }
  });

  chrome.storage.local.get({ enabled: false }).then(({ enabled }) => {
    setEnabled(Boolean(enabled));
  });
})();
