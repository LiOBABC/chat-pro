/* ------------------------------------------------------------------
   DeepSeek UI enhancements
   - Client-side image optimization before upload (faster uploads)
   - Siri-style breathing service connection indicator
   - Defense-in-depth DOM / link hardening

   This file is intentionally independent from the hashed application
   bundle so it can be updated without touching the build output.
   ------------------------------------------------------------------ */
(function () {
  'use strict';

  var API_ORIGIN = 'https://api.deepseek.com';
  var API_KEY_STORAGE = 'chat-demo:api-key';
  var MAX_IMAGE_EDGE = 2048;
  var SKIP_IMAGE_BYTES = 120 * 1024;
  var SKIP_RECODE_BYTES = 700 * 1024;
  var JPEG_QUALITY = 0.84;
  var PNG_QUALITY = 0.9;
  var MAX_SOURCE_PIXELS = 50000000;

  var IMAGE_TYPES = {
    'image/jpeg': true,
    'image/jpg': true,
    'image/png': true,
    'image/webp': true,
    'image/bmp': true,
    'image/avif': true,
    'image/tiff': true,
    'image/heic': true,
    'image/heif': true
  };

  var state = {
    root: null,
    titleEl: null,
    subtitleEl: null,
    hideTimer: 0,
    bootTimer: 0,
    active: new Map(),
    requestSeq: 0,
    optimizeCache: new WeakMap(),
    stats: { optimizedFiles: 0, originalBytes: 0, optimizedBytes: 0 },
    // Session preservation
    preservedSessionId: null,
    preservedScrollTop: 0,
    // Conversation loading
    loadingOverlay: null,
    // Delete context
    deleteModal: null,
    selectedMessageIds: new Set(),
    deleteMode: false
  };

  function now() {
    return typeof performance !== 'undefined' && performance.now ? performance.now() : Date.now();
  }

  function clearHideTimer() {
    if (state.hideTimer) {
      window.clearTimeout(state.hideTimer);
      state.hideTimer = 0;
    }
  }

  function mountPresence() {
    if (state.root || !document.body) return;
    var root = document.createElement('div');
    root.className = 'ds-service-presence';
    root.dataset.mode = 'connecting';
    root.dataset.visible = 'false';
    root.setAttribute('role', 'status');
    root.setAttribute('aria-live', 'polite');
    root.setAttribute('aria-atomic', 'true');
    root.innerHTML =
      '<span class="ds-service-presence__badge" aria-hidden="true">' +
        '<span class="ds-service-presence__halo"></span>' +
        '<span class="ds-service-presence__orb">' +
          '<span class="ds-service-presence__swirl"></span>' +
          '<span class="ds-service-presence__swirl ds-service-presence__swirl--alt"></span>' +
          '<span class="ds-service-presence__blob ds-service-presence__blob--a"></span>' +
          '<span class="ds-service-presence__blob ds-service-presence__blob--b"></span>' +
          '<span class="ds-service-presence__blob ds-service-presence__blob--c"></span>' +
          '<span class="ds-service-presence__shine"></span>' +
        '</span>' +
      '</span>' +
      '<span class="ds-service-presence__copy">' +
        '<span class="ds-service-presence__title"></span>' +
        '<span class="ds-service-presence__subtitle"></span>' +
      '</span>';
    document.body.appendChild(root);
    state.root = root;
    state.titleEl = root.querySelector('.ds-service-presence__title');
    state.subtitleEl = root.querySelector('.ds-service-presence__subtitle');
  }

  function emitStatus(mode, title, subtitle) {
    try {
      window.dispatchEvent(new CustomEvent('ds-service-status', {
        detail: { mode: mode, title: title, subtitle: subtitle }
      }));
    } catch (_) {
      /* CustomEvent is available in all supported browsers. */
    }
  }

  function setPresence(mode, title, subtitle, options) {
    mountPresence();
    if (!state.root) return;
    options = options || {};
    clearHideTimer();
    state.root.dataset.mode = mode;
    state.root.dataset.visible = 'true';
    state.titleEl.textContent = title;
    state.subtitleEl.textContent = subtitle || '';
    state.root.setAttribute('aria-live', mode === 'error' || mode === 'offline' ? 'assertive' : 'polite');
    emitStatus(mode, title, subtitle);
    if (options.hold && options.hold > 0) {
      state.hideTimer = window.setTimeout(function () {
        state.hideTimer = 0;
        if (!state.active.size) hidePresence();
      }, options.hold);
    }
  }

  function hidePresence() {
    clearHideTimer();
    if (!state.root) return;
    state.root.dataset.visible = 'false';
  }

  function describeActive() {
    var records = Array.from(state.active.values());
    if (!records.length) return null;
    var uploads = records.filter(function (r) { return r.kind === 'upload'; });
    if (uploads.length) {
      var optimizing = uploads.some(function (r) { return r.stage === 'optimize'; });
      var count = uploads.length;
      if (optimizing) {
        return {
          mode: 'working',
          title: count > 1 ? '正在优化 ' + count + ' 张图片' : '正在优化图片',
          subtitle: '压缩后上传，速度更快'
        };
      }
      return {
        mode: 'working',
        title: count > 1 ? '正在上传 ' + count + ' 个文件' : '正在上传文件',
        subtitle: '图片已优化，正在发送'
      };
    }
    return {
      mode: 'connecting',
      title: '正在连接服务',
      subtitle: '正在建立安全连接'
    };
  }

  function refreshActivity() {
    var description = describeActive();
    if (description) {
      setPresence(description.mode, description.title, description.subtitle);
      return true;
    }
    return false;
  }

  function startRequest(kind) {
    var id = ++state.requestSeq;
    state.active.set(id, { kind: kind, stage: kind === 'upload' ? 'optimize' : 'connect' });
    refreshActivity();
    return id;
  }

  function updateRequest(id, stage) {
    var record = state.active.get(id);
    if (!record) return;
    record.stage = stage;
    if (!refreshActivity()) {
      var description = describeActive();
      if (description) setPresence(description.mode, description.title, description.subtitle);
    }
  }

  function finishRequest(id, outcome, meta) {
    var record = state.active.get(id);
    state.active.delete(id);
    if (state.active.size) {
      refreshActivity();
      return;
    }
    if (outcome === 'aborted') {
      hidePresence();
      return;
    }
    if (outcome === 'error') {
      setPresence('error', '连接中断', '请检查网络后重试', { hold: 4800 });
      return;
    }
    if (record && record.kind === 'upload') {
      setPresence('connected', '上传完成', '图片已优化，发送更快', { hold: 1600 });
      return;
    }
    if (meta && meta.status >= 500) {
      setPresence('error', '服务暂不可用', '连接正常，服务正在恢复', { hold: 4200 });
      return;
    }
    setPresence('connected', '服务已连接', '可以开始对话了', { hold: 1600 });
  }

  function isOffline() {
    return typeof navigator !== 'undefined' && navigator.onLine === false;
  }

  /* ------------------------------------------------------------------
     Image optimization
     ------------------------------------------------------------------ */

  function fileExtension(name) {
    var dot = name.lastIndexOf('.');
    return dot > 0 ? name.slice(dot + 1).toLowerCase() : '';
  }

  function isCompressibleImage(file) {
    if (!(file instanceof File)) return false;
    var type = (file.type || '').toLowerCase();
    if (!IMAGE_TYPES[type]) {
      var ext = fileExtension(file.name || '');
      if (!(ext === 'jpg' || ext === 'jpeg' || ext === 'png' || ext === 'webp' || ext === 'bmp' || ext === 'avif' || ext === 'tif' || ext === 'tiff')) {
        return false;
      }
    }
    return file.size >= SKIP_IMAGE_BYTES;
  }

  function loadImage(file) {
    if (typeof createImageBitmap === 'function') {
      return createImageBitmap(file, { imageOrientation: 'from-image' }).catch(function () {
        return createImageBitmap(file);
      });
    }
    return new Promise(function (resolve, reject) {
      var url = URL.createObjectURL(file);
      var img = new Image();
      img.onload = function () {
        URL.revokeObjectURL(url);
        resolve(img);
      };
      img.onerror = function () {
        URL.revokeObjectURL(url);
        reject(new Error('Cannot decode image'));
      };
      img.src = url;
    });
  }

  function canvasToBlob(canvas, type, quality) {
    return new Promise(function (resolve) {
      if (canvas.toBlob) {
        canvas.toBlob(resolve, type, quality);
      } else {
        resolve(null);
      }
    });
  }

  function drawToCanvas(image, width, height) {
    var canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    var ctx = canvas.getContext('2d', { alpha: true });
    if (!ctx) return null;
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(image, 0, 0, width, height);
    return canvas;
  }

  async function compressImage(file) {
    if (!isCompressibleImage(file)) return file;
    var image;
    try {
      image = await loadImage(file);
    } catch (_) {
      return file;
    }

    var width = image.width || image.naturalWidth || 0;
    var height = image.height || image.naturalHeight || 0;
    if (!width || !height || width * height > MAX_SOURCE_PIXELS) {
      if (image.close) image.close();
      return file;
    }

    var longestEdge = Math.max(width, height);
    var scale = Math.min(1, MAX_IMAGE_EDGE / longestEdge);
    if (scale === 1 && file.size <= SKIP_RECODE_BYTES) {
      if (image.close) image.close();
      return file;
    }

    var targetWidth = Math.max(1, Math.round(width * scale));
    var targetHeight = Math.max(1, Math.round(height * scale));
    var canvas = drawToCanvas(image, targetWidth, targetHeight);
    if (image.close) image.close();
    if (!canvas) return file;

    var isPng = file.type === 'image/png';
    var type = 'image/webp';
    var quality = isPng ? PNG_QUALITY : JPEG_QUALITY;
    var blob = await canvasToBlob(canvas, type, quality);
    if (!blob) {
      blob = await canvasToBlob(canvas, isPng ? 'image/png' : 'image/jpeg', quality);
    }
    canvas.width = 0;
    canvas.height = 0;

    if (!blob || blob.size >= file.size * 0.96) return file;

    var extension = blob.type === 'image/webp' ? 'webp' : blob.type === 'image/png' ? 'png' : 'jpg';
    var baseName = (file.name || 'image').replace(/\.[^.]+$/, '') || 'image';
    return new File([blob], baseName + '.' + extension, {
      type: blob.type || type,
      lastModified: file.lastModified || Date.now()
    });
  }

  function optimizeImage(file) {
    var cached = state.optimizeCache.get(file);
    if (cached) return cached;
    var promise = compressImage(file).then(function (result) {
      if (result === file) state.optimizeCache.delete(file);
      return result;
    }).catch(function () {
      state.optimizeCache.delete(file);
      return file;
    });
    state.optimizeCache.set(file, promise);
    return promise;
  }

  function getSignal(input, init) {
    if (init && init.signal) return init.signal;
    if (typeof Request !== 'undefined' && input instanceof Request) return input.signal;
    return null;
  }

  function abortError(signal) {
    if (signal && signal.reason) return signal.reason;
    try {
      return new DOMException('The operation was aborted.', 'AbortError');
    } catch (_) {
      var error = new Error('The operation was aborted.');
      error.name = 'AbortError';
      return error;
    }
  }

  async function optimizeFormData(body, signal, id) {
    var entries = Array.from(body.entries());
    var images = entries.filter(function (entry) { return isCompressibleImage(entry[1]); });
    if (!images.length) return { body: body, optimized: false };

    updateRequest(id, 'optimize');
    var next = new FormData();
    var optimized = false;
    for (var i = 0; i < entries.length; i += 1) {
      var key = entries[i][0];
      var value = entries[i][1];
      if (isCompressibleImage(value)) {
        if (signal && signal.aborted) throw abortError(signal);
        var result = await optimizeImage(value);
        if (signal && signal.aborted) throw abortError(signal);
        if (result !== value) {
          optimized = true;
          state.stats.optimizedFiles += 1;
          state.stats.originalBytes += value.size;
          state.stats.optimizedBytes += result.size;
        }
        next.append(key, result, result.name);
      } else {
        next.append(key, value);
      }
    }
    updateRequest(id, 'upload');
    return { body: next, optimized: optimized };
  }

  /* ------------------------------------------------------------------
     Network activity tracking + API origin pinning
     ------------------------------------------------------------------ */

  function classifyRequest(url) {
    try {
      var parsed = new URL(url, window.location.href);
      if (parsed.origin !== API_ORIGIN) return null;
      if (/\/files\/?$/.test(parsed.pathname)) return 'upload';
      if (/\/messages\/?$/.test(parsed.pathname)) return 'chat';
      return 'service';
    } catch (_) {
      return null;
    }
  }

  function patchFetch() {
    if (typeof window.fetch !== 'function') return;
    var nativeFetch = window.fetch.bind(window);

    window.fetch = async function (input, init) {
      var url = typeof input === 'string' ? input : input instanceof Request ? input.url : String(input);
      var kind = classifyRequest(url);
      if (!kind) return nativeFetch(input, init);

      var signal = getSignal(input, init);
      if (signal && signal.aborted) throw abortError(signal);

      var id = startRequest(kind);
      try {
        var requestInit = init;
        if (kind === 'upload' && init && init.body instanceof FormData) {
          var result = await optimizeFormData(init.body, signal, id);
          if (result.optimized) {
            requestInit = Object.assign({}, init, { body: result.body });
          }
        }
        if (signal && signal.aborted) throw abortError(signal);
        var response = await nativeFetch(input, requestInit);
        finishRequest(id, 'success', { status: response.status });
        return response;
      } catch (error) {
        if (error && error.name === 'AbortError') finishRequest(id, 'aborted');
        else finishRequest(id, 'error');
        throw error;
      }
    };
  }

  /* ------------------------------------------------------------------
     Security hardening
     ------------------------------------------------------------------ */

  var BLOCKED_TAGS = { SCRIPT: true, IFRAME: true, OBJECT: true, EMBED: true, BASE: true };
  var DANGEROUS_URL = /^\s*(?:javascript|vbscript|data:text\/html)/i;
  var URL_ATTRIBUTES = { href: true, src: true, action: true, formaction: true, 'xlink:href': true };

  function isDangerousUrl(value, attributeName, tagName) {
    if (!value) return false;
    if (DANGEROUS_URL.test(value)) return true;
    if (tagName === 'A' && attributeName === 'href' && /^\s*data:/i.test(value)) return true;
    return false;
  }

  function sanitizeAttributes(element) {
    if (element.hasAttribute('srcdoc')) element.removeAttribute('srcdoc');
    var attrs = Array.from(element.attributes || []);
    for (var i = 0; i < attrs.length; i += 1) {
      var name = attrs[i].name.toLowerCase();
      if (name.indexOf('on') === 0) {
        element.removeAttribute(attrs[i].name);
      } else if (URL_ATTRIBUTES[name] && isDangerousUrl(attrs[i].value, name, element.tagName)) {
        element.removeAttribute(attrs[i].name);
      }
    }
  }

  function hardenAnchor(anchor) {
    if (!(anchor instanceof HTMLAnchorElement)) return;
    if (anchor.target === '_blank') {
      var rel = (anchor.getAttribute('rel') || '').split(/\s+/).filter(Boolean);
      if (rel.indexOf('noopener') === -1) rel.push('noopener');
      if (rel.indexOf('noreferrer') === -1) rel.push('noreferrer');
      anchor.setAttribute('rel', rel.join(' '));
    }
    var href = anchor.getAttribute('href') || '';
    if (isDangerousUrl(href, 'href', 'A')) anchor.removeAttribute('href');
  }

  function sanitizeElement(element) {
    if (!(element instanceof Element)) return;
    if (BLOCKED_TAGS[element.tagName]) {
      element.remove();
      return;
    }
    sanitizeAttributes(element);
    if (element.tagName === 'A') hardenAnchor(element);
    var nodes = element.querySelectorAll('*');
    for (var j = 0; j < nodes.length; j += 1) {
      var node = nodes[j];
      if (BLOCKED_TAGS[node.tagName]) {
        node.remove();
        continue;
      }
      sanitizeAttributes(node);
      if (node.tagName === 'A') hardenAnchor(node);
    }
  }

  function hardenApiKeyInput(input) {
    if (!(input instanceof HTMLInputElement)) return;
    var hint = [
      input.getAttribute('placeholder') || '',
      input.getAttribute('aria-label') || '',
      input.getAttribute('name') || '',
      input.id || ''
    ].join(' ').toLowerCase();
    if (hint.indexOf('api') === -1 && hint.indexOf('密钥') === -1 && hint.indexOf('key') === -1) return;
    input.setAttribute('autocomplete', 'off');
    input.setAttribute('autocapitalize', 'off');
    input.setAttribute('spellcheck', 'false');
    input.setAttribute('data-lpignore', 'true');
    input.setAttribute('data-1p-ignore', 'true');
  }

  function hardenDom(root) {
    root = root || document;
    if (root instanceof HTMLInputElement) hardenApiKeyInput(root);
    if (root instanceof Element) {
      var inputs = root.querySelectorAll ? root.querySelectorAll('input') : [];
      for (var i = 0; i < inputs.length; i += 1) hardenApiKeyInput(inputs[i]);
      var anchors = root.querySelectorAll ? root.querySelectorAll('a') : [];
      for (var j = 0; j < anchors.length; j += 1) hardenAnchor(anchors[j]);
    }
  }

  function installDomGuard() {
    if (typeof MutationObserver !== 'function') return;
    var queued = new Set();
    var scheduled = false;
    function flush() {
      scheduled = false;
      queued.forEach(function (node) {
        if (node.isConnected) sanitizeElement(node);
        hardenDom(node);
      });
      queued.clear();
    }
    function schedule() {
      if (scheduled) return;
      scheduled = true;
      if (typeof requestIdleCallback === 'function') requestIdleCallback(flush, { timeout: 400 });
      else window.setTimeout(flush, 0);
    }
    var observer = new MutationObserver(function (records) {
      for (var i = 0; i < records.length; i += 1) {
        if (records[i].type === 'attributes') {
          sanitizeAttributes(records[i].target);
          if (records[i].target.tagName === 'A') hardenAnchor(records[i].target);
          continue;
        }
        var added = records[i].addedNodes;
        for (var j = 0; j < added.length; j += 1) {
          if (added[j] instanceof Element) queued.add(added[j]);
        }
      }
      if (queued.size) schedule();
    });
    observer.observe(document.body, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ['href', 'src', 'xlink:href', 'srcdoc', 'onerror', 'onload', 'onclick', 'onmouseover', 'onfocus', 'onpointerover']
    });
    hardenDom(document);

    document.addEventListener('click', function (event) {
      var target = event.target;
      var anchor = target && target.closest ? target.closest('a[href]') : null;
      if (!anchor) return;
      var href = anchor.getAttribute('href') || '';
      if (isDangerousUrl(href, 'href', 'A')) {
        event.preventDefault();
        event.stopPropagation();
        return;
      }
      if (anchor.target === '_blank') hardenAnchor(anchor);
    }, true);
  }

  function installNetworkSignal() {
    window.addEventListener('offline', function () {
      setPresence('offline', '网络已断开', '恢复网络后将自动重连');
    });
    window.addEventListener('online', function () {
      if (isOffline()) return;
      setPresence('connecting', '正在恢复连接', '请稍候', { hold: 2200 });
      if (state.active.size) refreshActivity();
    });
  }

  /* ------------------------------------------------------------------
   Session preservation - restore active session on reload
   ------------------------------------------------------------------ */
  function setCookie(name, value, days) {
    try {
      var expires = new Date(Date.now() + days * 86400000).toUTCString();
      document.cookie = name + '=' + encodeURIComponent(value) +
        '; expires=' + expires + '; path=/; SameSite=Lax';
    } catch (_) {}
  }

  function getCookie(name) {
    try {
      var prefix = name + '=';
      var parts = document.cookie ? document.cookie.split('; ') : [];
      for (var i = 0; i < parts.length; i += 1) {
        if (parts[i].indexOf(prefix) === 0) {
          return decodeURIComponent(parts[i].slice(prefix.length));
        }
      }
    } catch (_) {}
    return null;
  }

  function saveSessionState() {
    try {
      var activeId = null;
      // Try to get active session from React state
      if (window.__dsEnhance && window.__dsEnhance.getActiveSessionId) {
        activeId = window.__dsEnhance.getActiveSessionId();
      }
      // Fallback: check URL or localStorage
      if (!activeId) {
        var match = window.location.pathname.match(/\/session\/([^/]+)/);
        if (match) activeId = match[1];
      }
      if (!activeId) {
        activeId = sessionStorage.getItem('ds:active-session');
      }
      
      if (activeId) {
        state.preservedSessionId = activeId;
        setCookie('ds_active_session', activeId, 365);
        try { sessionStorage.setItem('ds:active-session', activeId); } catch (_) {}
      }
      
      // Save scroll position
      var messagesContainer = document.querySelector('[data-messages-container]') ||
                              document.querySelector('.ds-messages') ||
                              document.querySelector('[role="log"]');
      if (messagesContainer) {
        state.preservedScrollTop = messagesContainer.scrollTop;
        sessionStorage.setItem('ds:scroll-top', state.preservedScrollTop.toString());
      }
    } catch (_) {}
  }

  function restoreSessionState() {
    var savedId = null;
    var savedScroll = null;
    try {
      savedId = getCookie('ds_active_session') || sessionStorage.getItem('ds:active-session');
      savedScroll = sessionStorage.getItem('ds:scroll-top');
    } catch (_) {}

    var restoreTries = 0;
    function doRestore() {
      if (!savedId || !window.__dsApp) return;
      var appState = window.__dsApp.getState();
      var exists = appState && Array.isArray(appState.sessions) &&
        appState.sessions.some(function (session) { return session.id === savedId; });
      if (exists) {
        if (appState.activeId !== savedId) {
          window.dispatchEvent(new CustomEvent('ds-restore-session', {
            detail: { sessionId: savedId }
          }));
        }
        state.preservedSessionId = savedId;
        return;
      }
      restoreTries += 1;
      if (restoreTries < 150) window.setTimeout(doRestore, 100);
    }

    // Main bundle exposes window.__dsApp after it executes; wait for it
    // and for the session list to finish loading.
    if (window.__dsApp) {
      doRestore();
    } else {
      var tries = 0;
      var timer = setInterval(function () {
        tries++;
        if (window.__dsApp) {
          clearInterval(timer);
          doRestore();
        } else if (tries > 100) {
          clearInterval(timer);
        }
      }, 50);
    }

    if (savedScroll) {
      state.preservedScrollTop = parseInt(savedScroll, 10);
      setTimeout(function() {
        var messagesContainer = document.querySelector('[data-messages-container]') ||
                                document.querySelector('.ds-messages') ||
                                document.querySelector('[role="log"]');
        if (messagesContainer) {
          messagesContainer.scrollTop = state.preservedScrollTop;
        }
      }, 300);
    }
  }

  /* ------------------------------------------------------------------
     Breathing loading animation for conversation loading
     ------------------------------------------------------------------ */
  function createLoadingOverlay() {
    if (state.loadingOverlay) return state.loadingOverlay;
    
    var overlay = document.createElement('div');
    overlay.className = 'ds-conv-loading-overlay';
    overlay.setAttribute('role', 'status');
    overlay.setAttribute('aria-live', 'polite');
    overlay.innerHTML = 
      '<div class="ds-conv-loading__backdrop"></div>' +
      '<div class="ds-conv-loading__content">' +
        '<div class="ds-conv-loading__spinner">' +
          '<div class="ds-conv-loading__orb">' +
            '<div class="ds-conv-loading__swirl"></div>' +
            '<div class="ds-conv-loading__swirl ds-conv-loading__swirl--alt"></div>' +
            '<div class="ds-conv-loading__blob ds-conv-loading__blob--a"></div>' +
            '<div class="ds-conv-loading__blob ds-conv-loading__blob--b"></div>' +
            '<div class="ds-conv-loading__blob ds-conv-loading__blob--c"></div>' +
            '<div class="ds-conv-loading__shine"></div>' +
          '</div>' +
          '<div class="ds-conv-loading__ring"></div>' +
        '</div>' +
        '<div class="ds-conv-loading__text">' +
          '<span class="ds-conv-loading__title">正在加载对话</span>' +
          '<span class="ds-conv-loading__subtitle">正在恢复上下文...</span>' +
        '</div>' +
      '</div>';
    
    document.body.appendChild(overlay);
    state.loadingOverlay = overlay;
    return overlay;
  }

  function showConversationLoading(title, subtitle) {
    var overlay = createLoadingOverlay();
    if (title) overlay.querySelector('.ds-conv-loading__title').textContent = title;
    if (subtitle) overlay.querySelector('.ds-conv-loading__subtitle').textContent = subtitle;
    overlay.dataset.visible = 'true';
    document.body.style.overflow = 'hidden';
  }

  function hideConversationLoading() {
    if (state.loadingOverlay) {
      state.loadingOverlay.dataset.visible = 'false';
      document.body.style.overflow = '';
    }
  }

  /* ------------------------------------------------------------------
     Delete context functionality
     ------------------------------------------------------------------ */
  function createDeleteModal() {
    if (state.deleteModal) return state.deleteModal;
    
    var modal = document.createElement('div');
    modal.className = 'ds-delete-context-modal';
    modal.setAttribute('role', 'dialog');
    modal.setAttribute('aria-modal', 'true');
    modal.setAttribute('aria-labelledby', 'ds-delete-title');
    modal.innerHTML = 
      '<div class="ds-delete-context-modal__backdrop"></div>' +
      '<div class="ds-delete-context-modal__panel">' +
        '<div class="ds-delete-context-modal__header">' +
          '<h2 id="ds-delete-title" class="ds-delete-context-modal__title">删除上下文</h2>' +
          '<button type="button" class="ds-delete-context-modal__close" aria-label="关闭">' +
            '<svg width="20" height="20" viewBox="0 0 20 20" fill="none" aria-hidden="true">' +
              '<path d="M5 5L15 15M15 5L5 15" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/>' +
            '</svg>' +
          '</button>' +
        '</div>' +
        '<div class="ds-delete-context-modal__body">' +
          '<div class="ds-delete-context-modal__message">' +
            '<span class="ds-delete-context-modal__count">已选择 <strong>0</strong> 轮对话</span>' +
            '<p class="ds-delete-context-modal__hint">将同时删除用户和 AI 的消息，此操作不可撤销</p>' +
          '</div>' +
          '<div class="ds-delete-context-modal__options">' +
            '<label class="ds-delete-context-modal__option">' +
              '<input type="checkbox" id="ds-delete-select-all" />' +
              '<span>全选所有对话</span>' +
            '</label>' +
          '</div>' +
          '<div class="ds-delete-context-modal__list" role="listbox" aria-multiselectable="true"></div>' +
        '</div>' +
        '<div class="ds-delete-context-modal__footer">' +
          '<button type="button" class="ds-delete-context-modal__btn ds-delete-context-modal__btn--cancel">取消</button>' +
          '<button type="button" class="ds-delete-context-modal__btn ds-delete-context-modal__btn--delete" disabled>删除 (0)</button>' +
        '</div>' +
      '</div>';
    
    document.body.appendChild(modal);
    state.deleteModal = modal;
    
    // Event listeners
    var closeBtn = modal.querySelector('.ds-delete-context-modal__close');
    var cancelBtn = modal.querySelector('.ds-delete-context-modal__btn--cancel');
    var deleteBtn = modal.querySelector('.ds-delete-context-modal__btn--delete');
    var selectAll = modal.querySelector('#ds-delete-select-all');
    var list = modal.querySelector('.ds-delete-context-modal__list');
    
    function closeModal() {
      modal.dataset.visible = 'false';
      state.deleteMode = false;
      state.selectedMessageIds.clear();
      document.body.style.overflow = '';
    }
    
    closeBtn.addEventListener('click', closeModal);
    cancelBtn.addEventListener('click', closeModal);
    modal.querySelector('.ds-delete-context-modal__backdrop').addEventListener('click', closeModal);
    
    deleteBtn.addEventListener('click', function() {
      if (state.selectedMessageIds.size === 0) return;
      performDeleteContext(Array.from(state.selectedMessageIds));
      closeModal();
    });
    
    selectAll.addEventListener('change', function() {
      var checkboxes = list.querySelectorAll('input[type="checkbox"]');
      checkboxes.forEach(function(cb) {
        cb.checked = selectAll.checked;
        var msgId = cb.dataset.messageId;
        if (selectAll.checked) {
          state.selectedMessageIds.add(msgId);
        } else {
          state.selectedMessageIds.delete(msgId);
        }
      });
      updateDeleteModalUI();
    });
    
    list.addEventListener('change', function(e) {
      if (e.target.type === 'checkbox') {
        var msgId = e.target.dataset.messageId;
        if (e.target.checked) {
          state.selectedMessageIds.add(msgId);
        } else {
          state.selectedMessageIds.delete(msgId);
        }
        updateDeleteModalUI();
      }
    });
    
    function updateDeleteModalUI() {
      var count = state.selectedMessageIds.size;
      modal.querySelector('.ds-delete-context-modal__count').innerHTML = '已选择 <strong>' + count + '</strong> 轮对话';
      deleteBtn.textContent = '删除 (' + count + ')';
      deleteBtn.disabled = count === 0;
      selectAll.checked = count > 0 && count === list.querySelectorAll('input[type="checkbox"]').length;
    }
    
    return modal;
  }

  function openDeleteContextModal(messages) {
    var modal = createDeleteModal();
    var list = modal.querySelector('.ds-delete-context-modal__list');
    
    // Filter to user-assistant pairs
    var pairs = [];
    for (var i = 0; i < messages.length - 1; i++) {
      if (messages[i].role === 'user' && messages[i + 1].role === 'assistant') {
        pairs.push({
          user: messages[i],
          assistant: messages[i + 1],
          index: i
        });
        i++; // Skip the assistant message
      }
    }
    
    if (pairs.length === 0) {
      list.innerHTML = '<div class="ds-delete-context-modal__empty">没有可删除的对话轮次</div>';
    } else {
      list.innerHTML = pairs.map(function(pair, idx) {
        var userText = pair.user.content || '[图片/文件]';
        var assistantText = pair.assistant.content || '[图片/文件]';
        var preview = userText.length > 60 ? userText.slice(0, 60) + '...' : userText;
        return (
          '<div class="ds-delete-context-modal__item" role="option" aria-selected="false">' +
            '<input type="checkbox" data-message-id="' + pair.user.id + '" id="ds-del-' + idx + '" />' +
            '<label for="ds-del-' + idx + '" class="ds-delete-context-modal__item-content">' +
              '<span class="ds-delete-context-modal__item-role">用户</span>' +
              '<span class="ds-delete-context-modal__item-text">' + escapeHtml(preview) + '</span>' +
            '</label>' +
            '<span class="ds-delete-context-modal__item-role assistant">AI</span>' +
          '</div>'
        );
      }).join('');
    }
    
    state.deleteMode = true;
    state.selectedMessageIds.clear();
    modal.dataset.visible = 'true';
    document.body.style.overflow = 'hidden';
    modal.querySelector('#ds-delete-select-all').checked = false;
  }

  function escapeHtml(text) {
    var div = document.createElement('div');
    div.textContent = text;
    return div.innerHTML;
  }

  function performDeleteContext(messageIds) {
    // Dispatch event for the main app to handle
    window.dispatchEvent(new CustomEvent('ds-delete-context', {
      detail: { messageIds: messageIds }
    }));
  }

  function installDeleteContextObserver() {
    if (typeof MutationObserver !== 'function') return;
    
    var observer = new MutationObserver(function(records) {
      for (var i = 0; i < records.length; i++) {
        var record = records[i];
        if (record.type === 'childList') {
          // Check for message elements being added
          for (var j = 0; j < record.addedNodes.length; j++) {
            var node = record.addedNodes[j];
            if (node instanceof Element && node.matches('[data-message-id]')) {
              installTrashButton(node);
            }
          }
        }
      }
    });
    
    observer.observe(document.body, {
      childList: true,
      subtree: true
    });
    
    // Initial scan
    document.querySelectorAll('[data-message-id]').forEach(installTrashButton);
  }

  function installTrashButton(messageEl) {
    if (messageEl.dataset.trashInstalled === 'true') return;
    messageEl.dataset.trashInstalled = 'true';
    
    // Find the action buttons container (where copy, regenerate, etc. are)
    var actionContainer = messageEl.querySelector('.ds-message-actions, .message-actions, [class*="action"]') ||
                         messageEl.querySelector('button[tooltip="复制"], button[tooltip="复制"], button[aria-label*="复制"]')?.parentElement ||
                         messageEl.querySelector('.ds-assistant-message-main-content + div, .ds-user-message + div');
    
    if (!actionContainer) return;
    
    var trashBtn = document.createElement('button');
    trashBtn.type = 'button';
    trashBtn.className = 'ds-trash-btn';
    trashBtn.setAttribute('aria-label', '删除上下文');
    trashBtn.setAttribute('title', '删除上下文');
    trashBtn.innerHTML = 
      '<svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden="true">' +
        '<path d="M4 4L12 12M12 4L4 12" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/>' +
      '</svg>';
    
    trashBtn.addEventListener('click', function(e) {
      e.preventDefault();
      e.stopPropagation();
      openDeleteContextModalForSession();
    });
    
    actionContainer.appendChild(trashBtn);
  }

  function openDeleteContextModalForSession() {
    // Get current session messages from React state
    var messages = [];
    try {
      if (window.__dsEnhance && window.__dsEnhance.getSessionMessages) {
        messages = window.__dsEnhance.getSessionMessages() || [];
      } else {
        // Fallback: extract from DOM
        var messageEls = document.querySelectorAll('[data-message-id]');
        messageEls.forEach(function(el) {
          var role = el.dataset.messageRole || (el.classList.contains('user') ? 'user' : 'assistant');
          var contentEl = el.querySelector('[data-message-content], .ds-message-content, [class*="message-content"]');
          var content = contentEl ? contentEl.textContent : '';
          messages.push({
            id: el.dataset.messageId,
            role: role,
            content: content
          });
        });
      }
    } catch (_) {}
    
    if (messages.length > 0) {
      openDeleteContextModal(messages);
    }
  }

  /* ------------------------------------------------------------------
     Conversation loading optimization (lazy load, pagination)
     ------------------------------------------------------------------ */
  function installConversationOptimizations() {
    // IntersectionObserver for lazy loading older messages
    if (typeof IntersectionObserver === 'function') {
      var observer = new IntersectionObserver(function(entries) {
        entries.forEach(function(entry) {
          if (entry.isIntersecting) {
            var el = entry.target;
            if (el.dataset.lazyLoad === 'true') {
              el.dataset.lazyLoad = 'loaded';
              window.dispatchEvent(new CustomEvent('ds-load-more-messages', {
                detail: { direction: 'before', anchorId: el.dataset.messageId }
              }));
            }
          }
        });
      }, { rootMargin: '200px', threshold: 0.1 });
      
      // Observe first message for loading older
      var firstMsg = document.querySelector('[data-message-id]');
      if (firstMsg) {
        firstMsg.dataset.lazyLoad = 'true';
        observer.observe(firstMsg);
      }
    }
    
    // Debounced scroll save
    var scrollSaveTimer = 0;
    var messagesContainer = document.querySelector('[data-messages-container]') ||
                            document.querySelector('.ds-messages') ||
                            document.querySelector('[role="log"]');
    if (messagesContainer) {
      messagesContainer.addEventListener('scroll', function() {
        clearTimeout(scrollSaveTimer);
        scrollSaveTimer = setTimeout(saveSessionState, 100);
      }, { passive: true });
    }
  }


  function installPromptResize() {
    if (window.__dsPromptResizeInstalled) return;
    window.__dsPromptResizeInstalled = true;

    document.addEventListener('pointerdown', function (event) {
      var grip = event.target && event.target.closest ? event.target.closest('.ds-provider-prompt-resize') : null;
      if (!grip) return;
      var wrap = grip.closest('.ds-provider-prompt-wrap');
      var textarea = wrap && wrap.querySelector('.ds-provider-prompt');
      if (!textarea) return;

      event.preventDefault();
      var startY = event.clientY;
      var startHeight = textarea.getBoundingClientRect().height;

      function onMove(moveEvent) {
        var height = Math.max(132, startHeight + (moveEvent.clientY - startY));
        textarea.style.height = height + 'px';
      }

      function onUp() {
        document.removeEventListener('pointermove', onMove);
        document.removeEventListener('pointerup', onUp);
        document.removeEventListener('pointercancel', onUp);
      }

      document.addEventListener('pointermove', onMove);
      document.addEventListener('pointerup', onUp);
      document.addEventListener('pointercancel', onUp);
    });
  }

  function boot() {
    mountPresence();
    if (!state.root) return;
    patchFetch();
    installPromptResize();
    window.addEventListener('beforeunload', saveSessionState);
    window.addEventListener('pagehide', saveSessionState);
    document.addEventListener('visibilitychange', function () {
      if (document.visibilityState === 'hidden') saveSessionState();
    });
    installDomGuard();
    installNetworkSignal();
    installDeleteContextObserver();
    installConversationOptimizations();
    restoreSessionState();

    if (isOffline()) {
      setPresence('offline', '网络已断开', '恢复网络后将自动重连', { hold: 5200 });
      return;
    }

    state.bootTimer = window.setTimeout(function () {
      state.bootTimer = 0;
      if (state.active.size) return;
      var hasKey = false;
      try { hasKey = Boolean(window.localStorage.getItem(API_KEY_STORAGE)); } catch (_) {}
      if (hasKey) {
        setPresence('connecting', '正在准备服务', '安全连接即将就绪', { hold: 1800 });
      }
    }, 320);
  }

  window.__dsEnhance = {
    version: '1.0.0',
    optimizeFile: optimizeImage,
    compressImage: compressImage,
    getStats: function () { return Object.assign({}, state.stats); },
    showServiceStatus: function (mode, title, subtitle, hold) {
      setPresence(mode || 'connecting', title || '正在连接服务', subtitle || '', { hold: hold || 0 });
    },
    hideServiceStatus: hidePresence,
    // Session preservation
    saveSessionState: saveSessionState,
    restoreSessionState: restoreSessionState,
    // Conversation loading
    showConversationLoading: showConversationLoading,
    hideConversationLoading: hideConversationLoading,
    // Delete context
    openDeleteContextModal: openDeleteContextModalForSession,
    // API for main app to integrate
    getActiveSessionId: function() {
      try {
        if (window.__dsApp) {
          var st = window.__dsApp.getState();
          if (st && st.activeId) return st.activeId;
        }
      } catch (_) {}
      return state.preservedSessionId;
    },
    getSessionMessages: function() {
      try {
        if (window.__dsApp) {
          var id = window.__dsEnhance.getActiveSessionId();
          if (id) {
            var cache = window.__dsApp.getSession(id);
            if (cache && Array.isArray(cache.messages)) return cache.messages;
          }
        }
      } catch (_) {}
      return [];
    },
    // Event hooks
    onDeleteContext: function(callback) {
      window.addEventListener('ds-delete-context', function(e) {
        callback(e.detail.messageIds);
      });
    },
    onRestoreSession: function(callback) {
      window.addEventListener('ds-restore-session', function(e) {
        callback(e.detail.sessionId);
      });
    },
    onLoadMoreMessages: function(callback) {
      window.addEventListener('ds-load-more-messages', function(e) {
        callback(e.detail);
      });
    }
  };

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', boot, { once: true });
  } else {
    boot();
  }
})();
