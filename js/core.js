/* Atelier — socle : configuration, persistance, utilitaires, API HTTP. */
(function (root) {
  'use strict';

  const A = root.Atelier = root.Atelier || {};
  const LS_PREFIX = 'atelier.';

  const DEFAULTS = {
    endpoints: [
      { id: 'lmstudio', name: 'LM Studio', baseUrl: 'http://localhost:1234/v1', apiKey: '' }
    ],
    activeEndpoint: 'lmstudio',
    helperEndpoint: '',
    helpermodel: '',
    chatModel: '',
    embedModel: '',
    toolmode: 'auto',
    yolo: false,
    confirmwrites: true,
    streaming: true,
    failover: true,
    showtrace: false,
    selfcritique: false,
    maxiters: 6,
    timeout: 60000,
    historyturns: 12,
    maxobs: 4000,
    contextwindow: 8192,
    temp: 0.2,
    maxtokens: 1024,
    bm25w: 0.6,
    mmr: 0.3,
    chunksize: 900,
    overlap: 120,
    topk: 6,
    candidates: 30,
    maxperfile: 2,
    snippetchars: 280,
    autocontextchars: 1500,
    neighbors: false,
    autocontext: false,
    queryexpand: false,
    rerank: false,
    extensions: 'html,htm,js,jsx,ts,tsx,css,md,txt,json,py,sh,yml,yaml,toml,xml,java,kt,rs,c,h,cpp,swift',
    exportquant: false,
    scanbase: '192.168.1',
    scanport: 1234,
    scantimeout: 400
  };

  const memoryLS = new Map();
  const Store = {
    get(key, fallback) {
      try {
        const raw = root.localStorage.getItem(LS_PREFIX + key);
        return raw == null ? fallback : JSON.parse(raw);
      } catch (e) {
        return memoryLS.has(key) ? memoryLS.get(key) : fallback;
      }
    },
    set(key, value) {
      try {
        root.localStorage.setItem(LS_PREFIX + key, JSON.stringify(value));
        return true;
      } catch (e) {
        memoryLS.set(key, value);
        return false;
      }
    },
    del(key) {
      try { root.localStorage.removeItem(LS_PREFIX + key); } catch (e) { /* ignore */ }
      memoryLS.delete(key);
    }
  };

  function isPlainObject(v) {
    return v != null && typeof v === 'object' && !Array.isArray(v);
  }

  function deepMerge(base, over) {
    if (!isPlainObject(over)) return base;
    const out = Array.isArray(base) ? base.slice() : Object.assign({}, base);
    for (const k of Object.keys(over)) {
      const b = out[k];
      const o = over[k];
      if (isPlainObject(b) && isPlainObject(o)) out[k] = deepMerge(b, o);
      else if (o !== undefined) out[k] = o;
    }
    return out;
  }

  function loadConfig() {
    return deepMerge(DEFAULTS, Store.get('config', {}));
  }

  function saveConfig(cfg) {
    return Store.set('config', cfg);
  }

  function clone(v) {
    if (v == null) return v;
    if (typeof root.structuredClone === 'function') {
      try { return root.structuredClone(v); } catch (e) { /* fallthrough */ }
    }
    return JSON.parse(JSON.stringify(v));
  }

  /* ------------------------------------------------------------------ */
  /* IndexedDB minimaliste (store unique « kv »), avec repli mémoire.    */
  /* ------------------------------------------------------------------ */
  const MemoryKV = {
    map: new Map(),
    async get(key) { return this.map.has(key) ? clone(this.map.get(key)) : undefined; },
    async set(key, value) { this.map.set(key, clone(value)); },
    async del(key) { this.map.delete(key); },
    async keys() { return Array.from(this.map.keys()); }
  };

  const Idb = {
    _dbp: null,
    _useMemory: false,
    open() {
      if (this._dbp) return this._dbp;
      if (typeof root.indexedDB === 'undefined' || root.indexedDB == null) {
        this._useMemory = true;
        this._dbp = Promise.resolve(null);
        return this._dbp;
      }
      this._dbp = new Promise((resolve) => {
        let req;
        try { req = root.indexedDB.open('atelier', 1); } catch (e) { resolve(null); return; }
        req.onupgradeneeded = () => {
          const db = req.result;
          if (!db.objectStoreNames.contains('kv')) db.createObjectStore('kv');
        };
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => resolve(null);
        req.onblocked = () => resolve(null);
      }).then((db) => {
        if (!db) this._useMemory = true;
        return db;
      });
      return this._dbp;
    },
    async get(key) {
      if (this._useMemory) return MemoryKV.get(key);
      const db = await this.open();
      if (!db) return MemoryKV.get(key);
      return new Promise((resolve, reject) => {
        const tx = db.transaction('kv', 'readonly');
        const req = tx.objectStore('kv').get(key);
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(req.error);
      });
    },
    async set(key, value) {
      if (this._useMemory) return MemoryKV.set(key, value);
      const db = await this.open();
      if (!db) return MemoryKV.set(key, value);
      return new Promise((resolve, reject) => {
        const tx = db.transaction('kv', 'readwrite');
        tx.objectStore('kv').put(value, key);
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error);
      });
    },
    async del(key) {
      if (this._useMemory) return MemoryKV.del(key);
      const db = await this.open();
      if (!db) return MemoryKV.del(key);
      return new Promise((resolve, reject) => {
        const tx = db.transaction('kv', 'readwrite');
        tx.objectStore('kv').delete(key);
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error);
      });
    },
    async keys() {
      if (this._useMemory) return MemoryKV.keys();
      const db = await this.open();
      if (!db) return MemoryKV.keys();
      return new Promise((resolve, reject) => {
        const tx = db.transaction('kv', 'readonly');
        const req = tx.objectStore('kv').getAllKeys();
        req.onsuccess = () => resolve(req.result || []);
        req.onerror = () => reject(req.error);
      });
    }
  };

  /* ------------------------------------------------------------------ */
  /* Utilitaires                                                         */
  /* ------------------------------------------------------------------ */
  function uid(prefix) {
    return (prefix || 'id') + '_' + Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
  }

  function clamp(n, lo, hi) {
    const v = Number(n);
    if (!isFinite(v)) return lo;
    return Math.min(hi, Math.max(lo, v));
  }

  function normalizePath(p) {
    const parts = String(p == null ? '' : p).replace(/\\/g, '/').split('/');
    const out = [];
    for (const part of parts) {
      if (!part || part === '.') continue;
      if (part === '..') { out.pop(); continue; }
      out.push(part);
    }
    return out.join('/');
  }

  function dirname(p) {
    const n = normalizePath(p);
    const i = n.lastIndexOf('/');
    return i === -1 ? '' : n.slice(0, i);
  }

  function basename(p) {
    const n = normalizePath(p);
    const i = n.lastIndexOf('/');
    return i === -1 ? n : n.slice(i + 1);
  }

  function extOf(p) {
    const b = basename(p).toLowerCase();
    const i = b.lastIndexOf('.');
    return i <= 0 ? '' : b.slice(i + 1);
  }

  function joinPath(a, b) {
    return normalizePath((a ? a + '/' : '') + (b || ''));
  }

  function parseExtensions(list) {
    return String(list || '').split(/[\s,;]+/).map((s) => s.trim().toLowerCase().replace(/^\./, '')).filter(Boolean);
  }

  function isTextPath(path, extList) {
    const exts = Array.isArray(extList) ? extList : parseExtensions(extList);
    return exts.indexOf(extOf(path)) !== -1;
  }

  function formatBytes(n) {
    const v = Number(n) || 0;
    if (v < 1024) return v + ' o';
    if (v < 1024 * 1024) return (v / 1024).toFixed(v < 10240 ? 1 : 0) + ' ko';
    return (v / (1024 * 1024)).toFixed(1) + ' Mo';
  }

  function timeAgo(ts) {
    if (!ts) return '—';
    const d = Math.max(0, Date.now() - Number(ts));
    if (d < 60000) return 'à l’instant';
    if (d < 3600000) return 'il y a ' + Math.floor(d / 60000) + ' min';
    if (d < 86400000) return 'il y a ' + Math.floor(d / 3600000) + ' h';
    return 'il y a ' + Math.floor(d / 86400000) + ' j';
  }

  function stamp() {
    const d = new Date();
    const p = (n) => String(n).padStart(2, '0');
    return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate()) + ' ' + p(d.getHours()) + ':' + p(d.getMinutes());
  }

  function fileStamp() {
    const d = new Date();
    const p = (n) => String(n).padStart(2, '0');
    return d.getFullYear() + p(d.getMonth() + 1) + p(d.getDate()) + '-' + p(d.getHours()) + p(d.getMinutes());
  }

  function escapeHtml(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({
      '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
    }[c]));
  }

  function tokenize(s) {
    return String(s == null ? '' : s)
      .toLowerCase()
      .normalize('NFD').replace(/[\u0300-\u036f]/g, '')
      .split(/[^a-z0-9_]+/i)
      .filter((t) => t.length > 1);
  }

  function inlineMd(s) {
    return s
      .replace(/`([^`\n]+)`/g, '<code>$1</code>')
      .replace(/\*\*([^*\n]+)\*\*/g, '<strong>$1</strong>')
      .replace(/(^|[\s(])\*([^*\n]+)\*(?=$|[\s).,!?;:])/g, '$1<em>$2</em>')
      .replace(/\[([^\]\n]+)\]\((https?:\/\/[^\s)]+)\)/g, '<a href="$2" target="_blank" rel="noopener noreferrer">$1</a>');
  }

  function renderMarkdown(input) {
    let src = String(input == null ? '' : input).replace(/\r\n/g, '\n');
    const blocks = [];
    src = src.replace(/```([\w#+.-]*)[ \t]*\n?([\s\S]*?)```/g, (m, lang, code) => {
      const i = blocks.length;
      const cls = lang ? ' class="lang-' + escapeHtml(lang) + '"' : '';
      blocks.push('<pre><code' + cls + '>' + escapeHtml(code.replace(/\n$/, '')) + '</code></pre>');
      return '\n\u0000B' + i + '\u0000\n';
    });
    src = escapeHtml(src);
    const lines = src.split('\n');
    let out = '';
    let para = [];
    let list = null;
    const flushPara = () => {
      if (!para.length) return;
      out += '<p>' + inlineMd(para.join('\n')).replace(/\n/g, '<br>') + '</p>';
      para = [];
    };
    const flushList = () => {
      if (!list) return;
      out += '</' + list + '>';
      list = null;
    };
    for (const line of lines) {
      if (!line.trim()) { flushPara(); flushList(); continue; }
      const ph = line.trim().match(/^\u0000B(\d+)\u0000$/);
      if (ph) { flushPara(); flushList(); out += blocks[Number(ph[1])] || ''; continue; }
      let m;
      if ((m = line.match(/^(#{1,3})\s+(.*)$/))) {
        flushPara(); flushList();
        const n = m[1].length;
        out += '<h' + n + '>' + inlineMd(m[2]) + '</h' + n + '>';
        continue;
      }
      if ((m = line.match(/^\s*[-*]\s+(.*)$/))) {
        flushPara();
        if (list !== 'ul') { flushList(); out += '<ul>'; list = 'ul'; }
        out += '<li>' + inlineMd(m[1]) + '</li>';
        continue;
      }
      if ((m = line.match(/^\s*\d+[.)]\s+(.*)$/))) {
        flushPara();
        if (list !== 'ol') { flushList(); out += '<ol>'; list = 'ol'; }
        out += '<li>' + inlineMd(m[1]) + '</li>';
        continue;
      }
      if ((m = line.match(/^&gt;\s?(.*)$/))) {
        flushPara(); flushList();
        out += '<blockquote>' + inlineMd(m[1]) + '</blockquote>';
        continue;
      }
      para.push(line);
    }
    flushPara(); flushList();
    return out || '<p></p>';
  }

  function diffRows(oldText, newText) {
    const a = String(oldText == null ? '' : oldText).split('\n');
    const b = String(newText == null ? '' : newText).split('\n');
    const n = a.length, m = b.length;
    if (n * m > 1440000) {
      return a.map((t) => ({ type: 'del', text: t })).concat(b.map((t) => ({ type: 'add', text: t })));
    }
    const w = m + 1;
    const dp = new Uint32Array((n + 1) * w);
    for (let i = n - 1; i >= 0; i--) {
      for (let j = m - 1; j >= 0; j--) {
        dp[i * w + j] = a[i] === b[j]
          ? dp[(i + 1) * w + j + 1] + 1
          : Math.max(dp[(i + 1) * w + j], dp[i * w + j + 1]);
      }
    }
    const rows = [];
    let i = 0, j = 0;
    while (i < n && j < m) {
      if (a[i] === b[j]) { rows.push({ type: 'same', text: a[i] }); i++; j++; }
      else if (dp[(i + 1) * w + j] >= dp[i * w + j + 1]) rows.push({ type: 'del', text: a[i++] });
      else rows.push({ type: 'add', text: b[j++] });
    }
    while (i < n) rows.push({ type: 'del', text: a[i++] });
    while (j < m) rows.push({ type: 'add', text: b[j++] });
    return rows;
  }

  function lineDiff(oldText, newText) {
    const rows = diffRows(oldText, newText);
    let add = 0, del = 0, same = 0;
    for (const r of rows) {
      if (r.type === 'add') add++;
      else if (r.type === 'del') del++;
      else same++;
    }
    return { rows, add, del, same };
  }

  function joinUrl(base, path) {
    return String(base || '').replace(/\/+$/, '') + '/' + String(path || '').replace(/^\/+/, '');
  }

  function apiHeaders(endpoint, extra) {
    const h = Object.assign({ 'Content-Type': 'application/json' }, extra || {});
    if (endpoint && endpoint.apiKey) h.Authorization = 'Bearer ' + endpoint.apiKey;
    return h;
  }

  function abortError(message) {
    const e = new Error(message || 'Annulé');
    e.name = 'AbortError';
    e.code = 'ABORTED';
    return e;
  }

  async function fetchWithTimeout(url, options, timeout, externalSignal) {
    const ctrl = new AbortController();
    let timedOut = false;
    const timer = setTimeout(() => { timedOut = true; ctrl.abort(); }, Math.max(500, Number(timeout) || 10000));
    const onAbort = () => ctrl.abort();
    if (externalSignal) {
      if (externalSignal.aborted) ctrl.abort();
      else externalSignal.addEventListener('abort', onAbort, { once: true });
    }
    try {
      return await fetch(url, Object.assign({}, options, { signal: ctrl.signal }));
    } catch (e) {
      if (externalSignal && externalSignal.aborted) throw abortError();
      if (timedOut) {
        const err = new Error('Délai dépassé (' + (Number(timeout) || 10000) + ' ms)');
        err.code = 'TIMEOUT';
        throw err;
      }
      throw e;
    } finally {
      clearTimeout(timer);
      if (externalSignal) externalSignal.removeEventListener('abort', onAbort);
    }
  }

  const Api = {
    headers: apiHeaders,
    joinUrl,
    async listModels(endpoint, opts) {
      const o = opts || {};
      if (!endpoint || !endpoint.baseUrl) throw new Error('Aucune URL de serveur configurée');
      const started = Date.now();
      const res = await fetchWithTimeout(joinUrl(endpoint.baseUrl, 'models'), {
        method: 'GET',
        headers: apiHeaders(endpoint)
      }, o.timeout || 5000, o.signal);
      if (!res.ok) {
        const txt = await res.text().catch(() => '');
        const err = new Error('HTTP ' + res.status + (txt ? ' — ' + txt.slice(0, 200) : ''));
        err.status = res.status;
        throw err;
      }
      const data = await res.json();
      const models = (Array.isArray(data && data.data) ? data.data : Array.isArray(data && data.models) ? data.models : [])
        .map((m) => (typeof m === 'string' ? m : m && (m.id || m.name)))
        .filter(Boolean);
      return { ms: Date.now() - started, models };
    },
    async embed(endpoint, model, input, opts) {
      const o = opts || {};
      if (!endpoint || !endpoint.baseUrl) throw new Error('Aucun serveur d’embedding configuré');
      if (!model) throw new Error('Aucun modèle d’embedding configuré');
      const res = await fetchWithTimeout(joinUrl(endpoint.baseUrl, 'embeddings'), {
        method: 'POST',
        headers: apiHeaders(endpoint),
        body: JSON.stringify({ model: model, input: input })
      }, o.timeout || 60000, o.signal);
      if (!res.ok) {
        const txt = await res.text().catch(() => '');
        const err = new Error('Embedding HTTP ' + res.status + (txt ? ' — ' + txt.slice(0, 200) : ''));
        err.status = res.status;
        throw err;
      }
      const data = await res.json();
      const list = Array.isArray(data.data) ? data.data : [];
      const out = list.map((d) => (Array.isArray(d.embedding) ? d.embedding : [])).filter((v) => v.length);
      if (out.length !== (Array.isArray(input) ? input.length : 1)) throw new Error('Réponse d’embedding incomplète');
      return out;
    }
  };

  /**
   * En APK, les exports partent dans Downloads/Atelier via MediaStore.
   * Aucune permission runtime n'est requise depuis l'API 29.
   */
  function downloadBlob(name, blob) {
    const bridge = root.AtelierNative;
    if (bridge && typeof bridge.saveDownload === 'function' && typeof root.FileReader === 'function') {
      try {
        const reader = new root.FileReader();
        reader.onload = () => {
          try {
            const result = String(reader.result || '');
            const comma = result.indexOf(',');
            const b64 = comma >= 0 ? result.slice(comma + 1) : '';
            const saved = bridge.saveDownload(String(name || 'atelier.bin'),
              (blob && blob.type) || 'application/octet-stream', b64);
            if (!saved && root.console && root.console.log) root.console.log('Atelier : export natif refusé');
          } catch (e) {
            if (root.console && root.console.log) root.console.log('Atelier : export natif échoué ' + e);
          }
        };
        reader.onerror = () => {
          if (root.console && root.console.log) root.console.log('Atelier : lecture du blob échouée');
        };
        reader.readAsDataURL(blob);
        return true;
      } catch (e) { /* repli navigateur */ }
    }
    try {
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = name;
      a.rel = 'noopener';
      document.body.appendChild(a);
      a.click();
      setTimeout(() => { a.remove(); URL.revokeObjectURL(url); }, 1500);
      return true;
    } catch (e) {
      return false;
    }
  }

  async function gzipBlob(blob) {
    if (typeof root.CompressionStream !== 'function') return blob;
    try {
      const stream = blob.stream().pipeThrough(new root.CompressionStream('gzip'));
      return await new Response(stream).blob();
    } catch (e) {
      return blob;
    }
  }

  async function gunzipBuffer(buffer) {
    if (typeof root.DecompressionStream !== 'function') return buffer;
    const bytes = new Uint8Array(buffer);
    if (bytes.length < 2 || bytes[0] !== 0x1f || bytes[1] !== 0x8b) return buffer;
    try {
      const stream = new Blob([bytes]).stream().pipeThrough(new root.DecompressionStream('gzip'));
      return await new Response(stream).arrayBuffer();
    } catch (e) {
      return buffer;
    }
  }

  /**
   * En APK, window.fetch est réécrit vers le proxy natif local. Les serveurs
   * OpenAI-compatibles (LM Studio, Ollama, llama.cpp) exigent souvent CORS ou
   * refusent l'origine de la WebView ; le proxy ajoute les en-têtes CORS et
   * retire l'en-tête Origin avant de joindre le serveur. Le POST et le
   * streaming SSE passent tels quels, le proxy relaie octet par octet.
   */
  function proxiedUrl(url, base) {
    if (!base || typeof url !== 'string') return url;
    if (!/^https?:\/\//i.test(url)) return url;
    if (url.indexOf(base) === 0) return url;
    return base + '?url=' + encodeURIComponent(url);
  }

  function installNativeFetch() {
    const bridge = root.AtelierNative;
    if (!bridge || typeof bridge.proxyBase !== 'function') return;
    if (typeof root.fetch !== 'function') return;
    let base = '';
    try { base = String(bridge.proxyBase() || ''); } catch (e) { base = ''; }
    if (!base) return;
    const original = root.fetch.bind(root);
    root.fetch = function (input, init) {
      if (typeof input === 'string') return original(proxiedUrl(input, base), init);
      return original(input, init);
    };
  }
  installNativeFetch();

  A.DEFAULTS = DEFAULTS;
  A.Store = Store;
  A.proxiedUrl = proxiedUrl;
  A.Idb = Idb;
  A.loadConfig = loadConfig;
  A.saveConfig = saveConfig;
  A.deepMerge = deepMerge;
  A.clone = clone;
  A.uid = uid;
  A.clamp = clamp;
  A.normalizePath = normalizePath;
  A.dirname = dirname;
  A.basename = basename;
  A.extOf = extOf;
  A.joinPath = joinPath;
  A.parseExtensions = parseExtensions;
  A.isTextPath = isTextPath;
  A.formatBytes = formatBytes;
  A.timeAgo = timeAgo;
  A.stamp = stamp;
  A.fileStamp = fileStamp;
  A.escapeHtml = escapeHtml;
  A.tokenize = tokenize;
  A.renderMarkdown = renderMarkdown;
  A.lineDiff = lineDiff;
  A.joinUrl = joinUrl;
  A.abortError = abortError;
  A.fetchWithTimeout = fetchWithTimeout;
  A.Api = Api;
  A.downloadBlob = downloadBlob;
  A.gzipBlob = gzipBlob;
  A.gunzipBuffer = gunzipBuffer;

  if (typeof module === 'object' && module.exports) module.exports = A;
})(typeof globalThis !== 'undefined' ? globalThis : this);
