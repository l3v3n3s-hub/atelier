/* Atelier — espace de travail : dossier réel (File System Access), import, démo. */
(function (root) {
  'use strict';

  const A = root.Atelier = root.Atelier || {};
  const SKIP_DIRS = new Set(['node_modules', '.git', '.cache', '.hg', '.svn', '__pycache__']);
  const BINARY_EXT = new Set(['png', 'jpg', 'jpeg', 'gif', 'webp', 'ico', 'bmp', 'avif', 'heic',
    'mp4', 'mov', 'webm', 'mp3', 'wav', 'ogg', 'flac',
    'zip', 'gz', 'tgz', 'bz2', 'xz', '7z', 'rar', 'apk', 'jar', 'class', 'so', 'a', 'o', 'bin', 'exe', 'dll',
    'woff', 'woff2', 'ttf', 'otf', 'pdf', 'sqlite', 'db', 'pyc', 'dex']);
  const MAX_FILES = 1500;
  const MAX_IMPORT_FILES = 400;
  const MAX_IMPORT_BYTES = 12 * 1024 * 1024;
  const MAX_IMPORT_FILE = 2 * 1024 * 1024;
  const MAX_PREVIEW = 400 * 1024;

  /* Le pont est fourni par l'APK (addJavascriptInterface). Il expose des
     méthodes synchrones : list/readText/writeText/mkdir/exists/remove.
     En navigateur, il est absent et tous les modes existants restent intacts. */
  function nativeBridge() {
    const b = root.AtelierNative;
    if (!b || typeof b.list !== 'function' || typeof b.readText !== 'function' ||
        typeof b.writeText !== 'function' || typeof b.mkdir !== 'function') return null;
    return b;
  }

  function nativeName(bridge) {
    try { return String(bridge.workspaceName() || 'Espace Atelier'); } catch (e) { return 'Espace Atelier'; }
  }

  function nativeList(bridge) {
    let data;
    try { data = JSON.parse(bridge.list() || '{}'); } catch (e) { throw new Error('Espace de l’app illisible'); }
    const files = Array.isArray(data.files) ? data.files : [];
    const dirs = Array.isArray(data.dirs) ? data.dirs : [];
    return {
      files: files.map((f) => ({ path: A.normalizePath(f.path), dir: false, size: f.size || 0, mtime: f.mtime || 0 })),
      dirs: dirs.map((d) => ({ path: A.normalizePath(d.path), dir: true, mtime: d.mtime || 0 })),
      truncated: !!data.truncated
    };
  }

  const DEMO = {
    'sandbox-game/index.html': {
      text: `<!doctype html>
<html lang="fr">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Brique cassée</title>
<link rel="stylesheet" href="style.css">
</head>
<body>
<header>
  <span class="tag">sandbox</span>
  <b id="score">0</b>
  <span id="lives">3 vies</span>
</header>
<canvas id="game" width="360" height="520"></canvas>
<button id="restart" type="button">Rejouer</button>
<script src="game.js"></script>
</body>
</html>`
    },
    'sandbox-game/style.css': {
      text: `html, body { height: 100%; margin: 0; }
body {
  display: grid; place-items: center; gap: 10px; padding: 12px;
  background: #16151d; color: #efe9de; font-family: ui-monospace, monospace;
}
header { display: flex; gap: 16px; align-items: center; font-size: 14px; width: 100%; max-width: 360px; }
header b { color: #e0bd8a; margin-left: auto; font-size: 18px; }
.tag { color: #6fb3a6; }
canvas { width: 100%; max-width: 360px; border-radius: 12px; background: #1d1c26; border: 1px solid rgba(239,233,222,.12); touch-action: none; }
button { background: #c9a26a; color: #241d10; border: 0; border-radius: 8px; padding: 8px 18px; font: inherit; font-weight: 600; }
button:active { transform: scale(.97); }`
    },
    'sandbox-game/game.js': {
      text: `(function () {
  'use strict';
  const canvas = document.getElementById('game');
  const ctx = canvas.getContext('2d');
  const scoreEl = document.getElementById('score');
  const livesEl = document.getElementById('lives');
  const restartBtn = document.getElementById('restart');
  const W = canvas.width, H = canvas.height;
  const COLORS = ['#c9a26a', '#6fb3a6', '#8b7bb0', '#c1573f'];

  let paddle, ball, bricks, score, lives, running;

  function reset() {
    paddle = { w: 78, h: 10, x: W / 2 - 39, y: H - 30, speed: 7, left: false, right: false };
    ball = { x: W / 2, y: H - 46, r: 6, vx: 2.6, vy: -3.2 };
    bricks = [];
    score = 0; lives = 3; running = true;
    for (let row = 0; row < 6; row++) {
      for (let col = 0; col < 7; col++) {
        bricks.push({ x: 12 + col * 48, y: 24 + row * 22, w: 42, h: 14, alive: true, color: COLORS[row % COLORS.length] });
      }
    }
    draw();
  }

  function draw() {
    ctx.clearRect(0, 0, W, H);
    for (const b of bricks) {
      if (!b.alive) continue;
      ctx.fillStyle = b.color;
      ctx.globalAlpha = 0.85;
      ctx.beginPath();
      ctx.roundRect(b.x, b.y, b.w, b.h, 3);
      ctx.fill();
    }
    ctx.globalAlpha = 1;
    ctx.fillStyle = '#efe9de';
    ctx.beginPath();
    ctx.roundRect(paddle.x, paddle.y, paddle.w, paddle.h, 5);
    ctx.fill();
    ctx.beginPath();
    ctx.arc(ball.x, ball.y, ball.r, 0, Math.PI * 2);
    ctx.fill();
    if (!running) {
      ctx.fillStyle = 'rgba(22,21,29,.72)';
      ctx.fillRect(0, 0, W, H);
      ctx.fillStyle = '#efe9de';
      ctx.textAlign = 'center';
      ctx.font = '20px ui-monospace, monospace';
      ctx.fillText(lives > 0 ? 'Partie terminée' : 'Perdu', W / 2, H / 2 - 6);
      ctx.font = '12px ui-monospace, monospace';
      ctx.fillText('score ' + score + ' — bouton Rejouer', W / 2, H / 2 + 20);
    }
  }

  function step() {
    if (!running) return;
    if (paddle.left) paddle.x -= paddle.speed;
    if (paddle.right) paddle.x += paddle.speed;
    paddle.x = Math.max(0, Math.min(W - paddle.w, paddle.x));

    ball.x += ball.vx;
    ball.y += ball.vy;
    if (ball.x < ball.r || ball.x > W - ball.r) ball.vx *= -1;
    if (ball.y < ball.r) ball.vy *= -1;

    if (ball.y > H + 20) {
      lives--;
      livesEl.textContent = Math.max(0, lives) + ' vie' + (lives > 1 ? 's' : '');
      if (lives <= 0) { running = false; draw(); return; }
      ball.x = W / 2; ball.y = H - 46; ball.vx = 2.6; ball.vy = -3.2;
    }

    if (ball.vy > 0 && ball.y + ball.r >= paddle.y && ball.y - ball.r <= paddle.y + paddle.h &&
        ball.x >= paddle.x - ball.r && ball.x <= paddle.x + paddle.w + ball.r) {
      ball.vy = -Math.abs(ball.vy);
      ball.vx += ((ball.x - (paddle.x + paddle.w / 2)) / (paddle.w / 2)) * 1.2;
      ball.vx = Math.max(-6, Math.min(6, ball.vx));
    }

    for (const b of bricks) {
      if (!b.alive) continue;
      if (ball.x + ball.r > b.x && ball.x - ball.r < b.x + b.w &&
          ball.y + ball.r > b.y && ball.y - ball.r < b.y + b.h) {
        b.alive = false;
        ball.vy *= -1;
        score += 10;
        scoreEl.textContent = score;
        if (bricks.every((x) => !x.alive)) { running = false; draw(); return; }
        break;
      }
    }
    draw();
  }

  function pointer(x) {
    paddle.x = Math.max(0, Math.min(W - paddle.w, x - paddle.w / 2));
  }
  canvas.addEventListener('pointermove', (e) => {
    const r = canvas.getBoundingClientRect();
    pointer((e.clientX - r.left) * (W / r.width));
  });
  canvas.addEventListener('pointerdown', (e) => {
    const r = canvas.getBoundingClientRect();
    pointer((e.clientX - r.left) * (W / r.width));
  });
  window.addEventListener('keydown', (e) => {
    if (e.key === 'ArrowLeft') paddle.left = true;
    if (e.key === 'ArrowRight') paddle.right = true;
  });
  window.addEventListener('keyup', (e) => {
    if (e.key === 'ArrowLeft') paddle.left = false;
    if (e.key === 'ArrowRight') paddle.right = false;
  });
  restartBtn.addEventListener('click', reset);

  reset();
  setInterval(step, 16);
})();`
    }
  };

  function seedDemo() {
    const map = new Map();
    const now = Date.now();
    for (const [path, entry] of Object.entries(DEMO)) {
      map.set(path, { text: entry.text, mtime: now });
    }
    return { files: map, dirs: new Set(['sandbox-game']) };
  }

  function demoToStore(state) {
    const files = {};
    for (const [path, entry] of state.files) files[path] = { text: entry.text, mtime: entry.mtime };
    return { files: files, dirs: Array.from(state.dirs) };
  }

  function storeToDemo(obj) {
    const map = new Map();
    const files = obj && obj.files ? obj.files : {};
    for (const [path, entry] of Object.entries(files)) {
      const text = entry && typeof entry.text === 'string' ? entry.text : '';
      map.set(path, { text: text, mtime: Number(entry && entry.mtime) || Date.now() });
    }
    return { files: map, dirs: new Set(obj && Array.isArray(obj.dirs) ? obj.dirs : []) };
  }

  const Workspace = {
    mode: 'demo',
    name: 'sandbox-game',
    rootHandle: null,
    pendingHandle: null,
    needsReconnect: false,
    truncated: false,
    _demo: null,
    _imported: null,
    _importMap: null,
    _cache: null,
    _cacheAt: 0,

    async init() {
      try {
        const savedDemo = await A.Idb.get('demo');
        this._demo = savedDemo ? storeToDemo(savedDemo) : seedDemo();
        if (!savedDemo) await A.Idb.set('demo', demoToStore(this._demo));
      } catch (e) {
        this._demo = seedDemo();
      }

      try {
        const savedImport = await A.Idb.get('imported');
        if (savedImport && Array.isArray(savedImport.files) && savedImport.files.length) {
          this._imported = savedImport;
          this._importMap = new Map();
          for (const entry of savedImport.files) {
            this._importMap.set(entry.path, entry);
          }
        }
      } catch (e) {
        this._imported = null;
      }

      let handle = null;
      try { handle = await A.Idb.get('fsa-handle'); } catch (e) { handle = null; }
      if (handle) {
        this.pendingHandle = handle;
        let perm = 'prompt';
        try {
          perm = await handle.queryPermission({ mode: 'readwrite' });
        } catch (e) { perm = 'prompt'; }
        if (perm === 'granted') {
          this.rootHandle = handle;
          this.mode = 'fsa';
          this.name = handle.name || 'dossier';
          this.needsReconnect = false;
        } else {
          this.needsReconnect = true;
        }
      }

      if (this.mode !== 'fsa') {
        const bridge = nativeBridge();
        const nativeOff = A.Store.get('native-off', false);
        if (bridge && !nativeOff) {
          /* Dans l'APK, l'espace de l'app est l'espace par défaut : il survit
             au redémarrage et ne dépend ni de File System Access ni d'IndexedDB. */
          this.mode = 'native';
          this.name = nativeName(bridge);
        } else if (this._importMap && this._importMap.size) {
          this.mode = 'import';
          this.name = (this._imported && this._imported.name) || 'import';
        } else {
          this.mode = 'demo';
          this.name = 'sandbox-game';
        }
      }
      return this;
    },

    supportsFolder() {
      return !!nativeBridge() || typeof root.showDirectoryPicker === 'function';
    },

    label() {
      return this.mode === 'native' ? 'Appareil'
        : this.mode === 'fsa' ? 'Dossier'
        : this.mode === 'import' ? 'Import' : 'Démo';
    },

    displayName() {
      return this.name || (this.mode === 'native' ? 'Espace Atelier'
        : this.mode === 'fsa' ? 'dossier'
        : this.mode === 'import' ? 'import' : 'sandbox-game');
    },

    _invalidate() {
      this._cache = null;
      this._cacheAt = 0;
    },

    async connectFolder() {
      const bridge = nativeBridge();
      if (bridge) {
        this.mode = 'native';
        this.name = nativeName(bridge);
        this.rootHandle = null;
        this.pendingHandle = null;
        this.needsReconnect = false;
        this._invalidate();
        A.Store.set('native-off', false);
        return this;
      }
      if (!this.supportsFolder()) {
        const e = new Error('Ce navigateur ne permet pas de connecter un dossier réel');
        e.code = 'UNSUPPORTED';
        throw e;
      }
      const handle = await root.showDirectoryPicker({ mode: 'readwrite' });
      const perm = await handle.requestPermission({ mode: 'readwrite' }).catch(() => 'denied');
      if (perm !== 'granted') throw new Error('Permission refusée sur le dossier');
      this.rootHandle = handle;
      this.pendingHandle = handle;
      this.needsReconnect = false;
      this.mode = 'fsa';
      this.name = handle.name || 'dossier';
      this._invalidate();
      await A.Idb.set('fsa-handle', handle);
      return this;
    },

    async reconnect() {
      const bridge = nativeBridge();
      if (bridge) {
        this.mode = 'native';
        this.name = nativeName(bridge);
        this.needsReconnect = false;
        this._invalidate();
        return this;
      }
      const handle = this.rootHandle || this.pendingHandle;
      if (!handle) throw new Error('Aucun dossier à reconnecter');
      const perm = await handle.requestPermission({ mode: 'readwrite' }).catch(() => 'denied');
      if (perm !== 'granted') throw new Error('Permission refusée');
      this.rootHandle = handle;
      this.needsReconnect = false;
      this.mode = 'fsa';
      this.name = handle.name || 'dossier';
      this._invalidate();
      await A.Idb.set('fsa-handle', handle);
      return this;
    },

    async _walk(dirHandle, prefix, depth, out) {
      if (depth > 10 || out.files.length >= MAX_FILES) { this.truncated = true; return; }
      const entries = [];
      for await (const pair of dirHandle.entries()) entries.push(pair);
      entries.sort((a, b) => (a[1].kind === b[1].kind ? a[0].localeCompare(b[0]) : a[1].kind === 'directory' ? -1 : 1));
      for (const [name, handle] of entries) {
        if (out.files.length >= MAX_FILES) { this.truncated = true; return; }
        const path = prefix ? prefix + '/' + name : name;
        if (handle.kind === 'directory') {
          if (SKIP_DIRS.has(name)) continue;
          out.dirs.push({ path: path, dir: true });
          await this._walk(handle, path, depth + 1, out);
        } else {
          try {
            const file = await handle.getFile();
            out.files.push({ path: path, dir: false, size: file.size, mtime: file.lastModified });
          } catch (e) {
            out.files.push({ path: path, dir: false, size: 0, mtime: 0 });
          }
        }
      }
    },

    async entries(force) {
      if (this._cache && !force && Date.now() - this._cacheAt < 2000) return { files: this._cache.files.slice(), dirs: this._cache.dirs.slice() };
      const out = { files: [], dirs: [] };
      if (this.mode === 'fsa') {
        if (!this.rootHandle) throw new Error('Dossier non connecté');
        if (this.needsReconnect) {
          const e = new Error('Permission du dossier expirée — cliquez sur Reconnecter');
          e.code = 'RECONNECT';
          throw e;
        }
        this.truncated = false;
        await this._walk(this.rootHandle, '', 0, out);
      } else if (this.mode === 'native') {
        const bridge = nativeBridge();
        if (!bridge) throw new Error('Espace de l’app indisponible — relance l’application');
        const listed = nativeList(bridge);
        out.files = listed.files;
        out.dirs = listed.dirs;
        this.truncated = listed.truncated;
      } else if (this.mode === 'import') {
        for (const entry of this._importMap.values()) {
          if (entry.dir) out.dirs.push({ path: entry.path, dir: true });
          else out.files.push({ path: entry.path, dir: false, size: entry.size || (entry.data ? entry.data.byteLength : 0), mtime: entry.mtime || 0 });
        }
      } else {
        for (const path of this._demo.dirs) out.dirs.push({ path: path, dir: true });
        for (const [path, entry] of this._demo.files) {
          let size = 0;
          try { size = new TextEncoder().encode(entry.text).length; } catch (e) { size = entry.text.length; }
          out.files.push({ path: path, dir: false, size: size, mtime: entry.mtime || 0 });
        }
      }
      out.files.sort((a, b) => a.path.localeCompare(b.path));
      out.dirs.sort((a, b) => a.path.localeCompare(b.path));
      this._cache = out;
      this._cacheAt = Date.now();
      return { files: out.files.slice(), dirs: out.dirs.slice() };
    },

    async list() {
      const e = await this.entries();
      return e.dirs.concat(e.files).sort((a, b) => a.path.localeCompare(b.path));
    },

    async files() {
      return (await this.entries()).files;
    },

    async exists(path) {
      const p = A.normalizePath(path);
      if (!p) return false;
      if (this.mode === 'demo') return this._demo.files.has(p) || this._demo.dirs.has(p);
      if (this.mode === 'import') return this._importMap.has(p);
      if (this.mode === 'native') {
        const bridge = nativeBridge();
        if (!bridge || typeof bridge.exists !== 'function') return false;
        try { return !!bridge.exists(p); } catch (e) { return false; }
      }
      try {
        const parts = p.split('/');
        let dir = this.rootHandle;
        for (let i = 0; i < parts.length - 1; i++) dir = await dir.getDirectoryHandle(parts[i]);
        await dir.getFileHandle(parts[parts.length - 1]);
        return true;
      } catch (e) {
        return false;
      }
    },

    async readText(path, opts) {
      const p = A.normalizePath(path);
      const max = (opts && opts.max) || MAX_PREVIEW;
      if (!p) throw new Error('Chemin vide');
      if (this.mode === 'demo') {
        const entry = this._demo.files.get(p);
        if (!entry) throw new Error('Fichier introuvable : ' + p);
        return entry.text.length > max ? entry.text.slice(0, max) : entry.text;
      }
      if (this.mode === 'import') {
        const entry = this._importMap.get(p);
        if (!entry) throw new Error('Fichier introuvable : ' + p);
        const buf = entry.data instanceof ArrayBuffer ? entry.data : new Uint8Array(entry.data || []).buffer;
        const slice = max && buf.byteLength > max * 4 ? buf.slice(0, max * 4) : buf;
        const text = new TextDecoder('utf-8', { fatal: false }).decode(slice);
        return max && text.length > max ? text.slice(0, max) : text;
      }
      if (this.mode === 'native') {
        const bridge = nativeBridge();
        if (!bridge) throw new Error('Espace de l’app indisponible — relance l’application');
        const text = bridge.readText(p, max);
        if (text == null) throw new Error('Fichier introuvable : ' + p);
        return String(text);
      }
      let file;
      try {
        const parts = p.split('/');
        let dir = this.rootHandle;
        for (let i = 0; i < parts.length - 1; i++) dir = await dir.getDirectoryHandle(parts[i]);
        const fh = await dir.getFileHandle(parts[parts.length - 1]);
        file = await fh.getFile();
      } catch (e) {
        throw new Error('Fichier introuvable : ' + p);
      }
      if (file.size > max * 4) {
        const text = await file.slice(0, max * 4).text();
        return text.slice(0, max);
      }
      return file.text();
    },

    async _ensureDirFsa(path) {
      if (!path) return;
      const parts = A.normalizePath(path).split('/').filter(Boolean);
      let dir = this.rootHandle;
      for (const part of parts) dir = await dir.getDirectoryHandle(part, { create: true });
    },

    async writeText(path, text) {
      const p = A.normalizePath(path);
      if (!p) throw new Error('Chemin vide');
      const content = String(text == null ? '' : text);
      if (this.mode === 'demo') {
        this._demo.files.set(p, { text: content, mtime: Date.now() });
        const parts = p.split('/');
        for (let i = 1; i < parts.length; i++) this._demo.dirs.add(parts.slice(0, i).join('/'));
        this._invalidate();
        await A.Idb.set('demo', demoToStore(this._demo));
        return;
      }
      if (this.mode === 'import') {
        const data = new TextEncoder().encode(content).buffer;
        this._importMap.set(p, { path: p, dir: false, data: data, size: data.byteLength, mtime: Date.now() });
        this._imported = { name: this.name, files: Array.from(this._importMap.values()) };
        this._invalidate();
        await A.Idb.set('imported', this._imported);
        return;
      }
      if (this.mode === 'native') {
        const bridge = nativeBridge();
        if (!bridge) throw new Error('Espace de l’app indisponible — relance l’application');
        if (!bridge.writeText(p, content)) throw new Error('Écriture impossible : ' + p);
        this._invalidate();
        return;
      }
      const parts = p.split('/');
      await this._ensureDirFsa(parts.slice(0, -1).join('/'));
      const fh = await this.rootHandle.getFileHandle(parts[parts.length - 1], { create: true });
      const writable = await fh.createWritable();
      await writable.write(content);
      await writable.close();
      this._invalidate();
    },

    async mkdir(path) {
      const p = A.normalizePath(path);
      if (!p) throw new Error('Chemin vide');
      if (this.mode === 'demo') {
        this._demo.dirs.add(p);
        this._invalidate();
        await A.Idb.set('demo', demoToStore(this._demo));
        return p;
      }
      if (this.mode === 'import') {
        this._importMap.set(p, { path: p, dir: true, mtime: Date.now() });
        this._imported = { name: this.name, files: Array.from(this._importMap.values()) };
        this._invalidate();
        await A.Idb.set('imported', this._imported);
        return p;
      }
      if (this.mode === 'native') {
        const bridge = nativeBridge();
        if (!bridge) throw new Error('Espace de l’app indisponible — relance l’application');
        if (!bridge.mkdir(p)) throw new Error('Création impossible : ' + p);
        this._invalidate();
        return p;
      }
      await this._ensureDirFsa(p);
      this._invalidate();
      return p;
    },

    async importFiles(fileList) {
      const files = Array.from(fileList || []);
      if (!files.length) throw new Error('Aucun fichier sélectionné');
      const bridge = nativeBridge();
      if (bridge) return this._importToNative(bridge, files);
      const entries = this._importMap ? new Map(this._importMap) : new Map();
      let imported = 0, skipped = 0, bytes = 0;
      let rootName = '';
      for (const file of files) {
        if (imported >= MAX_IMPORT_FILES || bytes >= MAX_IMPORT_BYTES) { skipped++; continue; }
        const rel = file.webkitRelativePath || file.name;
        const path = A.normalizePath(rel) || file.name;
        if (!rootName && rel.indexOf('/') !== -1) rootName = rel.split('/')[0];
        if (SKIP_DIRS.has(path.split('/')[0])) { skipped++; continue; }
        if (BINARY_EXT.has(A.extOf(path))) { skipped++; continue; }
        if (file.size > MAX_IMPORT_FILE) { skipped++; continue; }
        try {
          const data = await file.arrayBuffer();
          entries.set(path, { path: path, dir: false, data: data, size: data.byteLength, mtime: file.lastModified || Date.now() });
          imported++;
          bytes += data.byteLength;
        } catch (e) {
          skipped++;
        }
      }
      if (!imported) throw new Error('Aucun fichier texte importable (limites : 2 Mo/fichier, 12 Mo au total)');
      this._importMap = entries;
      this._imported = { name: rootName || 'import', files: Array.from(entries.values()) };
      this.mode = 'import';
      this.name = this._imported.name;
      this.needsReconnect = false;
      this._invalidate();
      await A.Idb.set('imported', this._imported);
      return { imported: imported, skipped: skipped, bytes: bytes, name: this.name };
    },

    /* L'import dans l'APK copie les fichiers dans l'espace de l'app : ils
       survivent au rechargement, contrairement au mode import en mémoire. */
    async _importToNative(bridge, files) {
      let imported = 0, skipped = 0, bytes = 0, rootName = '';
      for (const file of files) {
        if (imported >= MAX_IMPORT_FILES || bytes >= MAX_IMPORT_BYTES) { skipped++; continue; }
        const rel = file.webkitRelativePath || file.name;
        const path = A.normalizePath(rel) || file.name;
        if (!rootName && rel.indexOf('/') !== -1) rootName = rel.split('/')[0];
        if (SKIP_DIRS.has(path.split('/')[0])) { skipped++; continue; }
        if (BINARY_EXT.has(A.extOf(path))) { skipped++; continue; }
        if (file.size > MAX_IMPORT_FILE) { skipped++; continue; }
        try {
          const text = await file.text();
          if (!bridge.writeText(path, text)) { skipped++; continue; }
          imported++;
          bytes += file.size || text.length;
        } catch (e) {
          skipped++;
        }
      }
      if (!imported) throw new Error('Aucun fichier texte importable (limites : 2 Mo/fichier, 12 Mo au total)');
      this.mode = 'native';
      this.name = rootName || nativeName(bridge);
      this.needsReconnect = false;
      this._invalidate();
      A.Store.set('native-off', false);
      return { imported: imported, skipped: skipped, bytes: bytes, name: this.name };
    },

    async clearImported() {
      if (this.mode === 'native') return;
      this._importMap = null;
      this._imported = null;
      try { await A.Idb.del('imported'); } catch (e) { /* ignore */ }
      const handle = this.rootHandle || this.pendingHandle;
      if (handle) {
        this.mode = 'fsa';
        this.rootHandle = handle;
        this.name = handle.name || 'dossier';
        let perm = 'prompt';
        try { perm = await handle.queryPermission({ mode: 'readwrite' }); } catch (e) { /* ignore */ }
        this.needsReconnect = perm !== 'granted';
      } else {
        this.mode = 'demo';
        this.name = 'sandbox-game';
      }
      this._invalidate();
    },

    async disconnectFolder() {
      if (nativeBridge()) {
        this.mode = 'demo';
        this.name = 'sandbox-game';
        this._invalidate();
        A.Store.set('native-off', true);
        return;
      }
      this.rootHandle = null;
      this.pendingHandle = null;
      this.needsReconnect = false;
      try { await A.Idb.del('fsa-handle'); } catch (e) { /* ignore */ }
      if (this._importMap && this._importMap.size) {
        this.mode = 'import';
        this.name = (this._imported && this._imported.name) || 'import';
      } else {
        this.mode = 'demo';
        this.name = 'sandbox-game';
      }
      this._invalidate();
    },

    async totals() {
      try {
        const files = await this.files();
        return { count: files.length, bytes: files.reduce((n, f) => n + (f.size || 0), 0) };
      } catch (e) {
        return { count: 0, bytes: 0 };
      }
    }
  };

  A.Workspace = Workspace;
  if (typeof module === 'object' && module.exports) module.exports = Workspace;
})(typeof globalThis !== 'undefined' ? globalThis : this);
