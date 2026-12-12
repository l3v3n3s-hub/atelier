/* Atelier — câblage de l’interface : tous les contrôles sont branchés ici. */
(function (root) {
  'use strict';

  const A = root.Atelier = root.Atelier || {};
  if (typeof document === 'undefined') {
    if (typeof module === 'object' && module.exports) module.exports = {};
    return;
  }

  const $ = (id) => document.getElementById(id);
  let cfg = null;
  let chatBusy = false;
  let chatAbort = null;
  let chatHistory = [];
  let selectedFile = '';
  let previewPath = '';
  let previewRaw = '';
  let memoryEditing = false;
  let indexAbort = null;
  let scanAbort = null;
  let scanning = false;
  let writeResolver = null;
  let lastEntries = [];
  let lastScanHits = [];
  let pluginRun = null;
  let readyResolve = null;
  let booted = false;
  let followBottom = true;
  let streamRaf = 0;
  const raf = root.requestAnimationFrame ? root.requestAnimationFrame.bind(root) : (fn) => setTimeout(fn, 16);
  const cancelRaf = root.cancelAnimationFrame ? root.cancelAnimationFrame.bind(root) : clearTimeout;
  const pingResults = new Map();
  const pendingChips = new Map();
  A.ready = new Promise((resolve) => { readyResolve = resolve; });

  const FIELD_MAP = [
    ['cfg-chatmodel', 'chatModel', 'text'],
    ['cfg-embedmodel', 'embedModel', 'text'],
    ['cfg-helper-endpoint', 'helperEndpoint', 'select'],
    ['cfg-helpermodel', 'helpermodel', 'text'],
    ['cfg-toolmode', 'toolmode', 'select'],
    ['cfg-yolo', 'yolo', 'bool'],
    ['cfg-confirmwrites', 'confirmwrites', 'bool'],
    ['cfg-streaming', 'streaming', 'bool'],
    ['cfg-failover', 'failover', 'bool'],
    ['cfg-showtrace', 'showtrace', 'bool'],
    ['cfg-selfcritique', 'selfcritique', 'bool'],
    ['cfg-maxiters', 'maxiters', 'num'],
    ['cfg-timeout', 'timeout', 'num'],
    ['cfg-historyturns', 'historyturns', 'num'],
    ['cfg-maxobs', 'maxobs', 'num'],
    ['cfg-contextwindow', 'contextwindow', 'num'],
    ['cfg-temp', 'temp', 'num'],
    ['cfg-maxtokens', 'maxtokens', 'num'],
    ['cfg-bm25w', 'bm25w', 'num'],
    ['cfg-mmr', 'mmr', 'num'],
    ['cfg-chunksize', 'chunksize', 'num'],
    ['cfg-overlap', 'overlap', 'num'],
    ['cfg-topk', 'topk', 'num'],
    ['cfg-candidates', 'candidates', 'num'],
    ['cfg-maxperfile', 'maxperfile', 'num'],
    ['cfg-snippetchars', 'snippetchars', 'num'],
    ['cfg-autocontextchars', 'autocontextchars', 'num'],
    ['cfg-neighbors', 'neighbors', 'bool'],
    ['cfg-autocontext', 'autocontext', 'bool'],
    ['cfg-queryexpand', 'queryexpand', 'bool'],
    ['cfg-rerank', 'rerank', 'bool'],
    ['cfg-extensions', 'extensions', 'text'],
    ['cfg-exportquant', 'exportquant', 'bool'],
    ['cfg-scanbase', 'scanbase', 'text'],
    ['cfg-scanport', 'scanport', 'num'],
    ['cfg-scantimeout', 'scantimeout', 'num']
  ];

  const SUGGESTIONS = [
    'Résume les documents indexés',
    'Liste les fichiers du dossier',
    'Lance le html et dis-moi si ça marche',
    'Crée une tâche pour la suite'
  ];

  function normalizeCfg() {
    const defaults = A.DEFAULTS;
    if (!Array.isArray(cfg.endpoints) || !cfg.endpoints.length) {
      cfg.endpoints = A.clone(defaults.endpoints);
    }
    cfg.endpoints = cfg.endpoints
      .filter((e) => e && typeof e.baseUrl === 'string' && e.baseUrl.trim())
      .map((e) => ({
        id: String(e.id || A.uid('ep')),
        name: String(e.name || 'Serveur'),
        baseUrl: String(e.baseUrl).trim(),
        apiKey: String(e.apiKey || '')
      }));
    if (!cfg.endpoints.length) cfg.endpoints = A.clone(defaults.endpoints);
    const ids = new Set(cfg.endpoints.map((e) => e.id));
    if (!ids.has(cfg.activeEndpoint)) cfg.activeEndpoint = cfg.endpoints[0].id;
    if (cfg.helperEndpoint && !ids.has(cfg.helperEndpoint)) cfg.helperEndpoint = '';
    cfg.bm25w = A.clamp(cfg.bm25w, 0, 1);
    cfg.mmr = A.clamp(cfg.mmr, 0, 1);
    cfg.chunksize = Math.round(A.clamp(cfg.chunksize, 120, 8000));
    cfg.overlap = Math.round(A.clamp(cfg.overlap, 0, Math.floor(cfg.chunksize / 2)));
    cfg.topk = Math.round(A.clamp(cfg.topk, 1, 30));
    cfg.candidates = Math.round(A.clamp(cfg.candidates, 1, 200));
    cfg.maxperfile = Math.round(A.clamp(cfg.maxperfile, 0, 50));
    cfg.snippetchars = Math.round(A.clamp(cfg.snippetchars, 60, 4000));
    cfg.autocontextchars = Math.round(A.clamp(cfg.autocontextchars, 100, 20000));
    cfg.maxiters = Math.round(A.clamp(cfg.maxiters, 1, 30));
    cfg.timeout = Math.round(A.clamp(cfg.timeout, 1000, 900000));
    cfg.historyturns = Math.round(A.clamp(cfg.historyturns, 1, 80));
    cfg.maxobs = Math.round(A.clamp(cfg.maxobs, 400, 50000));
    cfg.contextwindow = Math.round(A.clamp(cfg.contextwindow, 512, 262144));
    cfg.temp = A.clamp(cfg.temp, 0, 2);
    cfg.maxtokens = Math.round(A.clamp(cfg.maxtokens, 64, 32768));
    cfg.scanport = Math.round(A.clamp(cfg.scanport, 1, 65535));
    cfg.scantimeout = Math.round(A.clamp(cfg.scantimeout, 100, 8000));
  }

  function saveCfg() {
    A.saveConfig(cfg);
  }

  function setStatus(message, isError) {
    const el = $('statusmsg');
    if (!el) return;
    el.textContent = message || '';
    el.style.color = isError ? 'var(--rust)' : '';
  }

  function setStream(message) {
    const el = $('stream-indicator');
    if (el) el.textContent = message || '';
  }

  function setLed(id, state) {
    const el = $(id);
    if (!el) return;
    el.className = 'led' + (state ? ' ' + state : '');
  }

  function docRoot() {
    return document.scrollingElement || document.documentElement || document.body;
  }

  function nearBottom() {
    const r = docRoot();
    if (!r) return true;
    return r.scrollHeight - r.scrollTop - r.clientHeight < 140;
  }

  function updateJumpButton() {
    const b = $('btn-jump-bottom');
    if (b) b.hidden = nearBottom();
  }

  function scrollBottom(force) {
    if (!force && !followBottom) { updateJumpButton(); return; }
    followBottom = true;
    const r = docRoot();
    if (r) r.scrollTop = r.scrollHeight;
    updateJumpButton();
  }

  function on(id, event, handler, opts) {
    const el = $(id);
    if (!el) {
      if (root.console && root.console.warn) root.console.warn('Atelier : #' + id + ' introuvable');
      return null;
    }
    el.addEventListener(event, handler, opts);
    return el;
  }

  function handleError(e) {
    if (e && (e.name === 'AbortError' || e.code === 'ABORTED')) {
      setStatus('Arrêté');
      return;
    }
    setStatus(A.friendlyError ? A.friendlyError(e) : (e && e.message ? e.message : String(e)), true);
  }

  function guard(fn) {
    return async function () {
      try {
        return await fn.apply(this, arguments);
      } catch (e) {
        handleError(e);
      }
    };
  }

  function fillSelect(select, options, value) {
    if (!select) return;
    select.innerHTML = '';
    for (const opt of options) {
      const o = document.createElement('option');
      o.value = String(opt.value);
      o.textContent = opt.label;
      select.appendChild(o);
    }
    if (value != null) {
      select.value = String(value);
      if (select.value !== String(value) && options.length) select.value = String(options[0].value);
    }
  }

  function fileSize(path) {
    const entry = lastEntries.find((e) => e.path === path);
    return entry ? entry.size || 0 : 0;
  }

  /* ------------------------------------------------------------------ */
  /* Messages                                                            */
  /* ------------------------------------------------------------------ */
  function hideEmptyState() {
    const e = $('empty-state');
    if (e) e.style.display = 'none';
  }

  function showEmptyState() {
    const e = $('empty-state');
    if (e) e.style.display = '';
  }

  function addMessage(role, text) {
    hideEmptyState();
    const wrap = document.createElement('div');
    wrap.className = 'msg ' + role;
    const roleEl = document.createElement('div');
    roleEl.className = 'role';
    roleEl.textContent = role === 'user' ? 'vous' : 'atelier';
    const content = document.createElement('div');
    content.className = 'content';
    if (role === 'assistant') content.innerHTML = A.renderMarkdown(text || '');
    else content.innerHTML = A.escapeHtml(text || '').replace(/\n/g, '<br>');
    wrap.appendChild(roleEl);
    wrap.appendChild(content);
    $('messages').appendChild(wrap);
    scrollBottom(true);
    return { wrap: wrap, content: content };
  }

  function ensureChipsHost(msg) {
    let host = msg.wrap.querySelector('.chips-host');
    if (!host) {
      host = document.createElement('div');
      host.className = 'chips-host';
      msg.wrap.insertBefore(host, msg.content);
    }
    return host;
  }

  function addToolChip(msg, name) {
    const host = ensureChipsHost(msg);
    const chip = document.createElement('div');
    chip.className = 'action-chip';
    const dial = document.createElement('span');
    dial.className = 'dial';
    const label = document.createElement('span');
    label.className = 'tool-name';
    label.textContent = name;
    chip.appendChild(dial);
    chip.appendChild(label);
    host.appendChild(chip);
    if (!pendingChips.has(name)) pendingChips.set(name, []);
    pendingChips.get(name).push(chip);
    scrollBottom();
    return chip;
  }

  function finishToolChip(name, ok) {
    const arr = pendingChips.get(name) || [];
    const chip = arr.pop();
    if (chip) chip.classList.add(ok ? 'done' : 'err');
  }

  function renderTrace(msg, trace) {
    if (!trace || !trace.length) return;
    const details = document.createElement('details');
    details.className = 'trace';
    if (cfg.showtrace) details.open = true;
    const summary = document.createElement('summary');
    summary.textContent = 'Trace — ' + trace.length + ' étape(s)';
    details.appendChild(summary);
    for (const step of trace) {
      const div = document.createElement('div');
      div.className = 'trace-step';
      const k = document.createElement('span');
      k.className = 'k';
      k.textContent = step.tool + ' ';
      const args = document.createElement('span');
      args.textContent = JSON.stringify(step.args || {});
      const obs = document.createElement('span');
      obs.className = 'obs';
      const result = step.result;
      obs.textContent = (step.ok === false ? 'ERREUR ' : '') + (typeof result === 'string' ? result : JSON.stringify(result));
      div.appendChild(k);
      div.appendChild(args);
      div.appendChild(obs);
      details.appendChild(div);
    }
    msg.wrap.appendChild(details);
    scrollBottom();
  }

  function renderCritique(msg, text) {
    const details = document.createElement('details');
    details.className = 'trace';
    details.open = true;
    const summary = document.createElement('summary');
    summary.textContent = 'Relecture critique';
    details.appendChild(summary);
    const div = document.createElement('div');
    div.className = 'trace-step';
    div.textContent = text;
    details.appendChild(div);
    msg.wrap.appendChild(details);
    scrollBottom();
  }

  function renderSources(msg, paths) {
    if (!paths || !paths.length) return;
    let host = msg.wrap.querySelector('.sources');
    if (!host) {
      host = document.createElement('div');
      host.className = 'sources';
      msg.wrap.appendChild(host);
    }
    if (!host._seen) host._seen = new Set();
    for (const path of paths) {
      if (host._seen.has(path)) continue;
      host._seen.add(path);
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'src';
      btn.textContent = path;
      btn.addEventListener('click', () => { openSource(path); });
      host.appendChild(btn);
    }
    scrollBottom();
  }

  function renderSuggestions() {
    const host = $('suggestions');
    if (!host) return;
    host.innerHTML = '';
    for (const text of SUGGESTIONS) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.textContent = text;
      btn.addEventListener('click', () => {
        $('input-box').value = text;
        autoSizeInput();
        sendMessage();
      });
      host.appendChild(btn);
    }
  }

  function autoSizeInput() {
    const input = $('input-box');
    if (!input) return;
    input.style.height = 'auto';
    input.style.height = Math.min(180, input.scrollHeight) + 'px';
  }

  /* ------------------------------------------------------------------ */
  /* Panneaux                                                            */
  /* ------------------------------------------------------------------ */
  function openPanel(name) {
    document.querySelectorAll('.panel').forEach((p) => {
      const target = p.dataset.panel === name;
      p.classList.toggle('open', target);
      p.setAttribute('aria-hidden', target ? 'false' : 'true');
    });
    const scrim = $('panel-scrim');
    if (scrim) scrim.classList.add('open');
    document.querySelectorAll('.dock-btn').forEach((b) => {
      const on = b.dataset.panel === name;
      b.classList.toggle('active', on);
      b.setAttribute('aria-expanded', on ? 'true' : 'false');
    });
    if (name === 'files') refreshFiles(false);
    if (name === 'tasks') renderTasks();
    if (name === 'preview') {
      if (!previewPath) {
        const htmlFile = lastEntries.find((e) => /html?$/i.test(A.extOf(e.path)));
        if (htmlFile) previewPath = htmlFile.path;
      }
      if (previewPath) {
        const canvas = $('preview-canvas');
        if (!canvas || !canvas.childElementCount) loadPreview(previewPath);
      }
    }
    if (name === 'plugins') renderPlugins();
  }

  function closeAllPanels() {
    document.querySelectorAll('.panel').forEach((p) => {
      p.classList.remove('open');
      p.setAttribute('aria-hidden', 'true');
    });
    const scrim = $('panel-scrim');
    if (scrim) scrim.classList.remove('open');
    document.querySelectorAll('.dock-btn').forEach((b) => {
      b.classList.remove('active');
      b.setAttribute('aria-expanded', 'false');
    });
  }

  /* ------------------------------------------------------------------ */
  /* Espace de travail                                                   */
  /* ------------------------------------------------------------------ */
  async function afterWorkspaceChange(message) {
    await refreshFiles(true);
    renderWorkspaceUI();
    renderIndexStats();
    if (message) setStatus(message);
  }

  function renderWorkspaceUI() {
    const ws = A.Workspace;
    const info = $('folder-info');
    const mode = $('ws-mode');
    const reconnect = $('btn-reconnect');
    const disconnect = $('btn-disconnect-folder');
    if (info) info.textContent = ws.displayName() + (ws.mode === 'fsa' ? '/' : '');
    if (mode) mode.textContent = ws.label();
    if (ws.mode === 'fsa' && !ws.needsReconnect) setLed('led-folder', 'on-ok');
    else if (ws.mode === 'fsa' && ws.needsReconnect) setLed('led-folder', 'on-err');
    else if (ws.mode === 'import' || ws.mode === 'native') setLed('led-folder', 'on-ok');
    else setLed('led-folder', 'on-warn');
    if (reconnect) {
      const show = !!(ws.pendingHandle && (ws.needsReconnect || ws.mode !== 'fsa'));
      reconnect.style.display = show ? '' : 'none';
    }
    if (disconnect) {
      const show = !!(ws.pendingHandle || ws.mode === 'fsa' || ws.mode === 'native');
      disconnect.style.display = show ? '' : 'none';
    }
    const clearImportedBtn = $('btn-clear-imported');
    if (clearImportedBtn) clearImportedBtn.style.display = ws.mode === 'native' ? 'none' : '';
    const banner = $('mobile-banner');
    if (banner) {
      const dismissed = A.Store.get('banner-dismissed', false);
      banner.style.display = (!ws.supportsFolder() && !dismissed) ? '' : 'none';
    }
    document.title = 'Atelier — ' + ws.displayName();
  }

  async function connectFolder() {
    try {
      setStatus('Choix du dossier…');
      await A.Workspace.connectFolder();
      await afterWorkspaceChange('Dossier « ' + A.Workspace.displayName() + ' » connecté');
    } catch (e) {
      if (e && (e.name === 'AbortError' || e.code === 'ABORTED')) { setStatus('Choix annulé'); return; }
      if (e && e.code === 'UNSUPPORTED') {
        setStatus('Dossier natif indisponible dans ce navigateur : utilisons l’import.');
        const input = $('input-import-files');
        if (input) input.click();
        return;
      }
      handleError(e);
    }
  }

  async function reconnectFolder() {
    try {
      setStatus('Demande de permission…');
      await A.Workspace.reconnect();
      await afterWorkspaceChange('Dossier « ' + A.Workspace.displayName() + ' » reconnecté');
    } catch (e) {
      handleError(e);
    }
  }

  async function disconnectFolder() {
    if (!root.confirm('Déconnecter ce dossier ? L’espace de démonstration reprendra la main.')) return;
    await A.Workspace.disconnectFolder();
    await afterWorkspaceChange('Dossier déconnecté');
  }

  async function importFiles(fileList) {
    if (!fileList || !fileList.length) return;
    try {
      setStatus('Import en cours…');
      const res = await A.Workspace.importFiles(fileList);
      await afterWorkspaceChange(
        res.imported + ' fichier(s) importés (' + A.formatBytes(res.bytes) + ')' +
        (res.skipped ? ' · ' + res.skipped + ' ignoré(s)' : '')
      );
      openPanel('files');
    } catch (e) {
      handleError(e);
    } finally {
      const input = $('input-import-files');
      if (input) input.value = '';
    }
  }

  async function clearImported() {
    if (!root.confirm('Vider les fichiers importés ?')) return;
    await A.Workspace.clearImported();
    await afterWorkspaceChange('Import vidé');
  }

  async function refreshFiles(force) {
    try {
      lastEntries = await A.Workspace.list();
    } catch (e) {
      lastEntries = [];
      const host = $('files-list');
      if (host) {
        host.innerHTML = '';
        const row = document.createElement('div');
        row.className = 'f';
        const span = document.createElement('span');
        span.textContent = e.code === 'RECONNECT' ? 'Permission expirée — cliquez sur Reconnecter.' : e.message;
        row.appendChild(span);
        host.appendChild(row);
      }
      renderWorkspaceUI();
      renderPreviewSelect();
      renderIndexStats();
      return;
    }
    renderFiles();
    renderPreviewSelect();
    renderIndexStats();
    renderWorkspaceUI();
  }

  function renderFiles() {
    const host = $('files-list');
    if (!host) return;
    const filter = String($('files-search') && $('files-search').value || '').trim().toLowerCase();
    host.innerHTML = '';
    const entries = lastEntries.filter((e) => !filter || e.path.toLowerCase().indexOf(filter) !== -1);
    if (!entries.length) {
      const empty = document.createElement('div');
      empty.className = 'f';
      const span = document.createElement('span');
      span.textContent = lastEntries.length ? 'Aucun fichier ne correspond au filtre.' : 'Espace vide — importez des fichiers.';
      empty.appendChild(span);
      host.appendChild(empty);
      return;
    }
    const max = 400;
    for (const entry of entries.slice(0, max)) {
      const row = document.createElement('div');
      row.className = 'f';
      row.tabIndex = 0;
      row.setAttribute('role', 'button');
      const name = document.createElement('span');
      name.textContent = (entry.dir ? '📁 ' : '') + entry.path;
      const meta = document.createElement('b');
      meta.textContent = entry.dir ? 'dossier' : A.formatBytes(entry.size || 0);
      row.appendChild(name);
      row.appendChild(meta);
      if (!entry.dir && entry.path === selectedFile) row.style.background = 'rgba(201,162,106,0.08)';
      const activate = () => {
        if (entry.dir) {
          if ($('files-search')) $('files-search').value = entry.path + '/';
          renderFiles();
        } else {
          openFilePreview(entry.path);
        }
      };
      row.addEventListener('click', activate);
      row.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); activate(); } });
      host.appendChild(row);
    }
    if (entries.length > max) {
      const more = document.createElement('div');
      more.className = 'f';
      const span = document.createElement('span');
      span.textContent = '… ' + (entries.length - max) + ' entrée(s) non affichée(s)';
      more.appendChild(span);
      host.appendChild(more);
    }
    const hint = A.Workspace.truncated ? ' (liste plafonnée)' : '';
    if (hint) setStatus('Fichiers : liste plafonnée' + hint);
  }

  async function openFilePreview(path) {
    try {
      const text = await A.Workspace.readText(path, { max: 400000 });
      selectedFile = path;
      const card = $('files-preview-card');
      if (card) card.style.display = '';
      if ($('files-preview-path')) $('files-preview-path').textContent = path;
      if ($('files-preview-content')) {
        $('files-preview-content').textContent = text + (text.length >= 400000 ? '\n\n[aperçu tronqué — utilisez « éditer » pour lire la suite]' : '');
        $('files-preview-content').style.display = '';
      }
      if ($('files-edit-content')) $('files-edit-content').style.display = 'none';
      if ($('files-edit-actions')) $('files-edit-actions').style.display = 'none';
      if ($('files-edit-toggle')) $('files-edit-toggle').checked = false;
      renderFiles();
    } catch (e) {
      handleError(e);
    }
  }

  async function toggleEdit(on) {
    if (!selectedFile) { if (on) $('files-edit-toggle').checked = false; return; }
    if (!on) {
      if ($('files-preview-content')) $('files-preview-content').style.display = '';
      if ($('files-edit-content')) $('files-edit-content').style.display = 'none';
      if ($('files-edit-actions')) $('files-edit-actions').style.display = 'none';
      return;
    }
    if (fileSize(selectedFile) > 5000000) {
      setStatus('Fichier trop volumineux pour l’édition (5 Mo max)', true);
      $('files-edit-toggle').checked = false;
      return;
    }
    try {
      const full = await A.Workspace.readText(selectedFile, { max: 5000000 });
      $('files-edit-content').value = full;
      $('files-preview-content').style.display = 'none';
      $('files-edit-content').style.display = '';
      $('files-edit-actions').style.display = 'flex';
      $('files-edit-content').focus();
    } catch (e) {
      handleError(e);
      $('files-edit-toggle').checked = false;
    }
  }

  async function saveEditedFile() {
    if (!selectedFile) return;
    try {
      await A.Workspace.writeText(selectedFile, $('files-edit-content').value);
      setStatus('Fichier enregistré : ' + selectedFile);
      $('files-edit-toggle').checked = false;
      if ($('files-edit-content')) $('files-edit-content').style.display = 'none';
      if ($('files-edit-actions')) $('files-edit-actions').style.display = 'none';
      const text = $('files-edit-content').value;
      if ($('files-preview-content')) {
        $('files-preview-content').textContent = text;
        $('files-preview-content').style.display = '';
      }
      await refreshFiles(true);
      queueReindex();
    } catch (e) {
      handleError(e);
    }
  }

  function cancelEdit() {
    $('files-edit-toggle').checked = false;
    toggleEdit(false);
    if (selectedFile && $('files-preview-content')) {
      $('files-preview-content').style.display = '';
    }
  }

  async function makeDir() {
    const input = $('files-mkdir');
    const path = input ? input.value.trim() : '';
    if (!path) { setStatus('Indiquez un chemin de dossier', true); return; }
    try {
      await A.Workspace.mkdir(path);
      if (input) input.value = '';
      setStatus('Dossier créé : ' + A.normalizePath(path));
      await refreshFiles(true);
    } catch (e) {
      handleError(e);
    }
  }

  function queueReindex() {
    if (!A.Indexer.meta) return;
    A.Workspace.entries(true).catch(() => {});
    // L’index est rafraîchi pour le fichier modifié, sans bloquer l’écriture.
    Promise.resolve().then(async () => {
      try {
        await A.Indexer.build({ incremental: true, cfg: cfg });
        renderIndexStats();
      } catch (e) { /* l’index se réparera au prochain indexage manuel */ }
    });
  }

  /* ------------------------------------------------------------------ */
  /* Index                                                               */
  /* ------------------------------------------------------------------ */
  function renderIndexStats() {
    const st = A.Indexer.stats();
    if ($('stat-files')) $('stat-files').textContent = String(st.files);
    if ($('stat-chunks')) $('stat-chunks').textContent = String(st.chunks);
    if ($('stat-vectors')) $('stat-vectors').textContent = String(st.vectors);
    if ($('stat-updated')) $('stat-updated').textContent = st.updated ? A.timeAgo(st.updated) : '—';
    const fix = $('btn-fix-embed');
    if (fix) fix.style.display = (st.chunks && st.vectors < st.chunks && cfg.embedModel) ? '' : 'none';
    const embed = $('embed-status');
    if (embed) {
      let text;
      if (!cfg.embedModel) text = 'Aucun modèle d’embedding : la recherche utilise BM25 seul.';
      else if (st.vectors > 0) text = st.vectors + ' vecteur(s) via ' + cfg.embedModel + '.';
      else if (st.chunks) text = 'Modèle ' + cfg.embedModel + ' configuré, mais l’index n’a pas de vecteurs — lancez « Réaligner l’embedding ».';
      else text = 'Modèle ' + cfg.embedModel + ' configuré ; les vecteurs seront calculés au prochain indexage.';
      if (st.embedError) text += ' Erreur d’embedding : ' + st.embedError;
      if (st.truncated) text += ' Liste de fichiers plafonnée.';
      embed.textContent = text;
    }
  }

  async function runIndex(kind) {
    if (indexAbort) { setStatus('Indexation déjà en cours', true); return; }
    indexAbort = new AbortController();
    const bar = $('index-progress');
    const fill = bar ? bar.querySelector('i') : null;
    if (bar) bar.style.display = '';
    try {
      setStatus('Indexation…');
      const stats = await A.Indexer.build({
        incremental: kind === 'inc',
        vectorsOnly: kind === 'vectors',
        cfg: cfg,
        signal: indexAbort.signal
      }, {
        onProgress: (pct, label) => {
          if (fill) fill.style.width = pct + '%';
          setStatus((label || 'Indexation') + ' — ' + pct + '%');
        }
      });
      renderIndexStats();
      setStatus('Index : ' + stats.chunks + ' passage(s), ' + stats.vectors + ' vecteur(s)');
    } catch (e) {
      handleError(e);
    } finally {
      indexAbort = null;
      setTimeout(() => { if (bar) bar.style.display = 'none'; if (fill) fill.style.width = '0'; }, 800);
    }
  }

  function stopIndex() {
    if (indexAbort) indexAbort.abort();
    else setStatus('Aucune indexation en cours');
  }

  async function clearIndex() {
    if (!root.confirm('Vider complètement l’index de recherche ?')) return;
    await A.Indexer.clear();
    renderIndexStats();
    setStatus('Index vidé');
  }

  async function pruneIndex() {
    try {
      const removed = await A.Indexer.prune();
      renderIndexStats();
      setStatus(removed ? removed + ' passage(s) obsolète(s) supprimé(s)' : 'Rien à nettoyer');
    } catch (e) { handleError(e); }
  }

  async function exportIndex() {
    try {
      if (!A.Indexer.chunks.length) { setStatus('Index vide — rien à exporter', true); return; }
      const out = await A.Indexer.exportIndex(cfg);
      if (!out.blob || !out.blob.size) { setStatus('Index vide — rien à exporter', true); return; }
      A.downloadBlob(out.name, out.blob);
      setStatus('Index exporté : ' + out.name);
    } catch (e) { handleError(e); }
  }

  async function importIndexFile(file) {
    if (!file) return;
    try {
      setStatus('Import de l’index…');
      const stats = await A.Indexer.importFile(file);
      renderIndexStats();
      setStatus('Index importé : ' + stats.chunks + ' passage(s), ' + stats.vectors + ' vecteur(s)');
    } catch (e) { handleError(e); }
  }

  /* ------------------------------------------------------------------ */
  /* Tâches                                                              */
  /* ------------------------------------------------------------------ */
  function renderTasks() {
    const summary = A.Tasks.summary();
    if ($('tasks-summary')) {
      $('tasks-summary').textContent =
        summary.total + ' tâche(s) — à faire ' + summary.todo + ', en cours ' + summary.doing +
        ', bloquées ' + summary.blocked + ', faites ' + summary.done;
    }
    const ring = $('tasks-ring');
    if (ring) ring.style.setProperty('--pct', summary.pct);
    const host = $('tasks-list');
    if (!host) return;
    host.innerHTML = '';
    const tasks = A.Tasks.all();
    if (!tasks.length) {
      const p = document.createElement('p');
      p.className = 'hint';
      p.textContent = 'Aucune tâche. Ajoutez-en une ou semez l’exemple.';
      host.appendChild(p);
      return;
    }
    for (const task of tasks) {
      const blocked = A.Tasks.isBlocked(task);
      const item = document.createElement('div');
      item.className = 'task-item' + (task.status === 'done' ? ' done' : '') + (blocked && task.status !== 'done' ? ' blocked' : '');
      item.dataset.id = task.id;
      const main = document.createElement('div');
      main.className = 'task-main';
      const title = document.createElement('div');
      title.className = 'task-title';
      const cb = document.createElement('input');
      cb.type = 'checkbox';
      cb.checked = task.status === 'done';
      cb.title = 'Marquer comme faite';
      cb.addEventListener('change', () => { A.Tasks.toggleDone(task.id); });
      const span = document.createElement('span');
      span.textContent = task.title;
      title.appendChild(cb);
      title.appendChild(span);
      main.appendChild(title);
      if (task.desc) {
        const desc = document.createElement('div');
        desc.className = 'task-desc';
        desc.textContent = task.desc;
        main.appendChild(desc);
      }
      const meta = document.createElement('div');
      meta.className = 'task-meta';
      let metaText = task.status + ' · ' + task.id;
      if (task.prereqs.length) metaText += ' · prérequis : ' + task.prereqs.join(', ');
      if (blocked && task.status !== 'done') metaText += ' · bloquée par ' + A.Tasks.blockedBy(task).join(', ');
      meta.textContent = metaText;
      main.appendChild(meta);
      const actions = document.createElement('div');
      actions.className = 'task-actions';
      if (task.status !== 'doing' && task.status !== 'done') {
        const doing = document.createElement('button');
        doing.type = 'button';
        doing.className = 'small';
        doing.dataset.act = 'doing';
        doing.textContent = 'en cours';
        actions.appendChild(doing);
      }
      if (task.status !== 'done') {
        const done = document.createElement('button');
        done.type = 'button';
        done.className = 'small';
        done.dataset.act = 'done';
        done.textContent = 'faite';
        actions.appendChild(done);
      } else {
        const reopen = document.createElement('button');
        reopen.type = 'button';
        reopen.className = 'small';
        reopen.dataset.act = 'todo';
        reopen.textContent = 'rouvrir';
        actions.appendChild(reopen);
      }
      const del = document.createElement('button');
      del.type = 'button';
      del.className = 'small danger';
      del.dataset.act = 'del';
      del.textContent = 'suppr.';
      actions.appendChild(del);
      item.appendChild(main);
      item.appendChild(actions);
      host.appendChild(item);
    }
  }

  function addTaskFromForm() {
    const title = $('task-title-input');
    const desc = $('task-desc-input');
    const prereq = $('task-prereq-input');
    if (!title || !title.value.trim()) { setStatus('Le titre de la tâche est vide', true); return; }
    try {
      const task = A.Tasks.add({
        title: title.value,
        description: desc ? desc.value : '',
        prereqs: prereq ? prereq.value : ''
      });
      title.value = '';
      if (desc) desc.value = '';
      if (prereq) prereq.value = '';
      setStatus('Tâche ajoutée : ' + task.title);
    } catch (e) { handleError(e); }
  }

  function onTaskListClick(event) {
    const btn = event.target.closest('button[data-act]');
    if (!btn) return;
    const item = btn.closest('.task-item');
    if (!item) return;
    const id = item.dataset.id;
    const act = btn.dataset.act;
    if (act === 'del') {
      if (!root.confirm('Supprimer cette tâche ?')) return;
      A.Tasks.remove(id);
      setStatus('Tâche supprimée');
      return;
    }
    A.Tasks.setStatus(id, act);
  }

  /* ------------------------------------------------------------------ */
  /* Aperçu                                                              */
  /* ------------------------------------------------------------------ */
  function renderPreviewSelect() {
    const select = $('preview-file');
    if (!select) return;
    const htmlFiles = lastEntries.filter((e) => !e.dir && /^(html?)$/i.test(A.extOf(e.path)));
    const options = htmlFiles.map((f) => ({ value: f.path, label: f.path }));
    if (!options.length) {
      fillSelect(select, [{ value: '', label: 'Aucun fichier HTML' }], '');
      select.disabled = true;
      return;
    }
    select.disabled = false;
    if (previewPath && !htmlFiles.some((f) => f.path === previewPath)) previewPath = '';
    if (!previewPath) previewPath = htmlFiles[0].path;
    fillSelect(select, options, previewPath);
  }

  function attrValue(tag, name) {
    const re = new RegExp('\\b' + name + '\\s*=\\s*("([^"]*)"|\'([^\']*)\'|([^\\s>]+))', 'i');
    const m = tag.match(re);
    if (!m) return '';
    return m[2] != null ? m[2] : m[3] != null ? m[3] : m[4] || '';
  }

  function resolveAsset(ref, baseDir) {
    const clean = String(ref || '').split('#')[0].split('?')[0].trim();
    if (!clean) return '';
    if (/^(https?:)?\/\//i.test(clean) || /^(data|blob|mailto|javascript|tel):/i.test(clean)) return '';
    if (clean.charAt(0) === '/') return A.normalizePath(clean);
    return A.joinPath(baseDir, clean);
  }

  async function buildPreviewDocument(path) {
    const raw = await A.Workspace.readText(path, { max: 900000 });
    const baseDir = A.dirname(path);
    const files = await A.Workspace.files();
    const known = new Set(files.map((f) => f.path));
    const cache = new Map([[path, raw]]);
    const missing = [];
    const getText = async (assetPath) => {
      if (cache.has(assetPath)) return cache.get(assetPath);
      if (!known.has(assetPath)) return null;
      try {
        const text = await A.Workspace.readText(assetPath, { max: 700000 });
        cache.set(assetPath, text);
        return text;
      } catch (e) { return null; }
    };
    let html = raw;
    const links = raw.match(/<link\b[^>]*>/gi) || [];
    for (const tag of links) {
      if (!/rel\s*=\s*["']?stylesheet/i.test(tag)) continue;
      const href = attrValue(tag, 'href');
      if (!href || /^(https?:)?\/\//i.test(href) || /^data:/i.test(href)) continue;
      const asset = resolveAsset(href, baseDir);
      if (!asset) continue;
      const css = await getText(asset);
      if (css == null) { missing.push(asset); continue; }
      html = html.replace(tag, () => '<style>\n' + css.replace(/<\/style/gi, '<\\/style') + '\n</style>');
    }
    const scripts = raw.match(/<script\b[^>]*\bsrc\s*=[^>]*>\s*<\/script>/gi) || [];
    for (const tag of scripts) {
      const src = attrValue(tag, 'src');
      if (!src || /^(https?:)?\/\//i.test(src) || /^data:/i.test(src)) continue;
      const asset = resolveAsset(src, baseDir);
      if (!asset) continue;
      const js = await getText(asset);
      if (js == null) { missing.push(asset); continue; }
      const keepDefer = /\bdefer\b/i.test(tag) ? ' defer' : '';
      html = html.replace(tag, () => '<script' + keepDefer + '>\n' + js.replace(/<\/script/gi, '<\\/script') + '\n<\/script>');
    }
    const images = raw.match(/<img\b[^>]*>/gi) || [];
    for (const tag of images) {
      const src = attrValue(tag, 'src');
      if (!src || /^(https?:)?\/\//i.test(src) || /^data:|^blob:/i.test(src)) continue;
      const asset = resolveAsset(src, baseDir);
      if (asset && !known.has(asset)) missing.push(asset);
    }
    return { html: html, raw: raw, missing: missing };
  }

  function renderPreviewFrame(built) {
    const canvas = $('preview-canvas');
    if (!canvas) return;
    canvas.innerHTML = '';
    const scripts = $('preview-scripts') ? $('preview-scripts').checked : true;
    let html = built.html;
    if (!/\.html?$/i.test(previewPath)) html = '<pre style="white-space:pre-wrap;padding:16px;font:13px ui-monospace,monospace">' + A.escapeHtml(built.raw) + '</pre>';
    const iframe = document.createElement('iframe');
    iframe.setAttribute('title', 'Aperçu de ' + previewPath);
    iframe.setAttribute('sandbox', scripts ? 'allow-scripts allow-forms allow-modals allow-popups' : '');
    iframe.style.height = '420px';
    iframe.style.border = '0';
    iframe.srcdoc = html;
    canvas.appendChild(iframe);
    const notice = $('preview-notice');
    if (notice) {
      const parts = [];
      if (!scripts) parts.push('Scripts désactivés.');
      if (built.missing.length) parts.push('Ressources introuvables : ' + built.missing.slice(0, 6).join(', '));
      notice.textContent = parts.join(' ');
      notice.style.display = parts.length ? '' : 'none';
    }
  }

  async function loadPreview(path, force) {
    if (!path) { setStatus('Aucun fichier HTML à prévisualiser', true); return; }
    try {
      previewPath = path;
      const select = $('preview-file');
      if (select && select.value !== path) select.value = path;
      const built = await buildPreviewDocument(path);
      previewRaw = built.raw;
      renderPreviewFrame(built);
      setStatus('Aperçu : ' + path);
    } catch (e) {
      handleError(e);
    }
  }

  async function copyPreviewHtml() {
    if (!previewRaw) { setStatus('Rien à copier', true); return; }
    try {
      if (navigator.clipboard && navigator.clipboard.writeText) {
        await navigator.clipboard.writeText(previewRaw);
      } else {
        const ta = document.createElement('textarea');
        ta.value = previewRaw;
        document.body.appendChild(ta);
        ta.select();
        document.execCommand('copy');
        ta.remove();
      }
      setStatus('HTML copié');
    } catch (e) {
      setStatus('Copie refusée par le navigateur', true);
    }
  }

  /* ------------------------------------------------------------------ */
  /* Plugins                                                             */
  /* ------------------------------------------------------------------ */
  function renderPlugins() {
    const status = $('plugins-status');
    const views = $('plugins-views');
    if (!status || !views) return;
    status.innerHTML = '';
    views.innerHTML = '';
    const list = A.Plugins.list();
    const files = document.createElement('div');
    files.className = 'filelist';
    for (const plugin of list) {
      const row = document.createElement('div');
      row.className = 'f';
      row.tabIndex = 0;
      row.setAttribute('role', 'button');
      row.dataset.pluginToggle = plugin.id;
      const name = document.createElement('span');
      name.textContent = plugin.name + ' v' + plugin.version;
      const pill = document.createElement('b');
      pill.className = 'pill' + (plugin.enabled ? ' ok' : '');
      pill.textContent = plugin.enabled ? 'actif' : 'inactif';
      row.appendChild(name);
      row.appendChild(pill);
      files.appendChild(row);
      if (plugin.enabled) {
        const card = document.createElement('div');
        card.className = 'card';
        const head = document.createElement('div');
        head.className = 'card-head';
        const title = document.createElement('code');
        title.textContent = plugin.name;
        const run = document.createElement('button');
        run.type = 'button';
        run.className = 'btn-ghost';
        run.dataset.pluginRun = plugin.id;
        run.textContent = 'Exécuter';
        head.appendChild(title);
        head.appendChild(run);
        card.appendChild(head);
        const body = document.createElement('div');
        body.style.padding = '10px 12px';
        const desc = document.createElement('p');
        desc.className = 'hint';
        desc.textContent = plugin.description;
        const out = document.createElement('div');
        out.id = 'plugin-out-' + plugin.id;
        body.appendChild(desc);
        body.appendChild(out);
        card.appendChild(body);
        views.appendChild(card);
      }
    }
    status.appendChild(files);
  }

  async function runPlugin(id, button) {
    if (pluginRun) { setStatus('Un plugin tourne déjà', true); return; }
    pluginRun = new AbortController();
    const out = $('plugin-out-' + id);
    if (out) out.textContent = 'Exécution…';
    if (button) button.disabled = true;
    try {
      const res = await A.Plugins.run(id, {
        workspace: A.Workspace,
        cfg: cfg,
        signal: pluginRun.signal,
        onStatus: setStatus,
        digest: (facts) => A.Agent.digest(facts, cfg)
      });
      if (!out) return;
      out.innerHTML = '';
      if (res && res.text) {
        const p = document.createElement('p');
        p.style.whiteSpace = 'pre-wrap';
        p.style.fontSize = '12.5px';
        p.textContent = res.text;
        out.appendChild(p);
      }
      if (res && Array.isArray(res.items) && res.items.length) {
        const list = document.createElement('div');
        list.className = 'filelist';
        for (const item of res.items.slice(0, 200)) {
          const row = document.createElement('div');
          row.className = 'f';
          row.tabIndex = 0;
          row.setAttribute('role', 'button');
          const label = document.createElement('span');
          label.textContent = item.path + ':' + item.line + '  ' + item.tag + ' ' + (item.text || '');
          row.appendChild(label);
          row.addEventListener('click', () => openSource(item.path));
          row.addEventListener('keydown', (e) => { if (e.key === 'Enter') openSource(item.path); });
          list.appendChild(row);
        }
        out.appendChild(list);
      }
      setStatus('Plugin ' + id + ' terminé');
    } catch (e) {
      if (out) out.textContent = (e && (e.name === 'AbortError' || e.code === 'ABORTED')) ? 'Arrêté' : A.friendlyError(e);
      handleError(e);
    } finally {
      pluginRun = null;
      if (button) button.disabled = false;
    }
  }

  /* ------------------------------------------------------------------ */
  /* Réglages : endpoints                                                */
  /* ------------------------------------------------------------------ */
  function activeEndpoint() {
    return cfg.endpoints.find((e) => e.id === cfg.activeEndpoint) || cfg.endpoints[0] || null;
  }

  function renderEndpoints() {
    const list = $('ep-list');
    if (list) {
      list.innerHTML = '';
      for (const ep of cfg.endpoints) {
        const item = document.createElement('div');
        item.className = 'ep-item' + (ep.id === cfg.activeEndpoint ? ' active' : '');
        item.dataset.epId = ep.id;
        const name = document.createElement('div');
        name.className = 'ep-name';
        const b = document.createElement('b');
        b.textContent = ep.name;
        const small = document.createElement('small');
        small.textContent = ep.baseUrl + (ep.apiKey ? ' · clé' : '');
        name.appendChild(b);
        name.appendChild(small);
        const res = pingResults.get(ep.id);
        const pill = document.createElement('span');
        pill.className = 'pill' + (res ? (res.ok ? ' ok' : ' err') : '');
        pill.textContent = res ? (res.ok ? res.ms + ' ms' : 'hors ligne') : '—';
        item.appendChild(name);
        item.appendChild(pill);
        list.appendChild(item);
      }
    }
    const ep = activeEndpoint();
    if ($('cfg-epname')) $('cfg-epname').value = ep ? ep.name : '';
    if ($('cfg-baseurl')) $('cfg-baseurl').value = ep ? ep.baseUrl : '';
    if ($('cfg-apikey')) $('cfg-apikey').value = ep ? (ep.apiKey || '') : '';
    const quick = $('quick-endpoint');
    if (quick) {
      fillSelect(quick, cfg.endpoints.map((e) => ({ value: e.id, label: e.name })), cfg.activeEndpoint);
    }
    const helper = $('cfg-helper-endpoint');
    if (helper) {
      const opts = [{ value: '', label: 'Serveur actif (' + (ep ? ep.name : 'aucun') + ')' }]
        .concat(cfg.endpoints.map((e) => ({ value: e.id, label: e.name })));
      fillSelect(helper, opts, cfg.helperEndpoint || '');
    }
    const datalist = $('models-datalist');
    if (datalist) {
      const models = new Set();
      for (const res of pingResults.values()) {
        if (res && res.ok && Array.isArray(res.models)) for (const m of res.models) models.add(m);
      }
      if (cfg.chatModel) models.add(cfg.chatModel);
      if (cfg.embedModel) models.add(cfg.embedModel);
      datalist.innerHTML = '';
      for (const m of Array.from(models).sort()) {
        const o = document.createElement('option');
        o.value = m;
        datalist.appendChild(o);
      }
    }
    const res = ep ? pingResults.get(ep.id) : null;
    if ($('quick-ping')) $('quick-ping').textContent = res ? (res.ok ? res.ms + ' ms' : 'hors ligne') : '—';
    setLed('led-lmstudio', res ? (res.ok ? 'on-ok' : 'on-err') : '');
  }

  async function pingEndpoint(ep, silent) {
    if (!ep) return null;
    setLed('led-lmstudio', 'on-busy');
    const res = await A.Agent.ping(ep, cfg);
    pingResults.set(ep.id, res);
    renderEndpoints();
    if (!silent) {
      if (res.ok) setStatus('Serveur « ' + ep.name + ' » : ' + res.ms + ' ms' + (res.models.length ? ' · ' + res.models.length + ' modèle(s)' : ''));
      else setStatus('Serveur « ' + ep.name + ' » : ' + res.error, true);
    }
    return res;
  }

  function pingActive() {
    const ep = activeEndpoint();
    if (ep) pingEndpoint(ep, true);
  }

  async function pingAll() {
    let ok = 0;
    for (const ep of cfg.endpoints) {
      const res = await pingEndpoint(ep, true);
      if (res && res.ok) ok++;
    }
    renderEndpoints();
    setStatus('Serveurs en ligne : ' + ok + '/' + cfg.endpoints.length);
  }

  function selectEndpoint(id) {
    cfg.activeEndpoint = id;
    saveCfg();
    renderEndpoints();
    const ep = activeEndpoint();
    if (ep) pingEndpoint(ep, true);
  }

  function addEndpoint(input, activate) {
    const ep = {
      id: A.uid('ep'),
      name: String(input && input.name || 'Serveur').trim() || 'Serveur',
      baseUrl: String(input && input.baseUrl || 'http://localhost:1234/v1').trim(),
      apiKey: String(input && input.apiKey || '')
    };
    cfg.endpoints.push(ep);
    if (activate !== false) cfg.activeEndpoint = ep.id;
    normalizeCfg();
    saveCfg();
    renderEndpoints();
    pingEndpoint(ep, true);
    return ep;
  }

  function deleteSelectedEndpoint() {
    const ep = activeEndpoint();
    if (!ep) return;
    if (cfg.endpoints.length === 1) { setStatus('Gardez au moins un serveur', true); return; }
    if (!root.confirm('Supprimer le serveur « ' + ep.name + ' » ?')) return;
    cfg.endpoints = cfg.endpoints.filter((e) => e.id !== ep.id);
    normalizeCfg();
    saveCfg();
    renderEndpoints();
    pingActive();
    setStatus('Serveur supprimé');
  }

  /* ------------------------------------------------------------------ */
  /* Réglages : champs                                                   */
  /* ------------------------------------------------------------------ */
  function applyField(id, key, kind) {
    const el = $(id);
    if (!el) return;
    let value;
    if (kind === 'bool') value = !!el.checked;
    else if (kind === 'num') {
      const n = Number(el.value);
      if (!isFinite(n)) return;
      value = n;
    } else value = el.value;
    cfg[key] = value;
    saveCfg();
    if (key === 'bm25w' || key === 'mmr') renderSliderLabels();
    if (key === 'yolo' || key === 'confirmwrites' || key === 'toolmode') updateAgentHints();
    if (key === 'embedModel') renderIndexStats();
  }

  function renderSettingsFields() {
    for (const [id, key, kind] of FIELD_MAP) {
      const el = $(id);
      if (!el) continue;
      if (kind === 'bool') el.checked = !!cfg[key];
      else if (id === 'cfg-helper-endpoint') {
        el.value = cfg.helperEndpoint || '';
      } else el.value = cfg[key] == null ? '' : cfg[key];
    }
    renderSliderLabels();
    updateAgentHints();
  }

  function renderSliderLabels() {
    const bm = $('lbl-bm25w');
    if (bm) bm.textContent = Number(cfg.bm25w).toFixed(2);
    const mmr = $('lbl-mmr');
    if (mmr) mmr.textContent = Number(cfg.mmr).toFixed(2);
  }

  function updateAgentHints() {
    const hint = $('toolmode-hint');
    if (hint) {
      const modes = {
        auto: 'Auto : outils natifs (function calling), bascule en ReAct si le serveur refuse.',
        native: 'Natif : utilise uniquement les appels d’outils OpenAI. Le serveur doit les supporter.',
        react: 'ReAct : le modèle écrit lui-même ses appels JSON dans le texte. Plus lent, très compatible.'
      };
      const write = cfg.yolo
        ? 'Écriture : mode YOLO, aucune confirmation.'
        : cfg.confirmwrites
          ? 'Écriture : confirmation demandée avant chaque fichier modifié.'
          : 'Écriture : automatique, sans confirmation (YOLO désactivé mais confirmation coupée).';
      hint.textContent = (modes[cfg.toolmode] || '') + ' ' + write;
    }
    const yoloBtn = $('btn-yolo');
    if (yoloBtn) yoloBtn.classList.toggle('on', !!cfg.yolo);
  }

  /* ------------------------------------------------------------------ */
  /* Mémoire, notes, archive                                             */
  /* ------------------------------------------------------------------ */
  function currentNotes() {
    const notes = A.Store.get('notes', []);
    return Array.isArray(notes) ? notes : [];
  }

  function saveNotes(notes) {
    A.Store.set('notes', notes);
  }

  function renderMemory() {
    const memory = String(A.Store.get('memory', ''));
    const notes = currentNotes();
    if (!memoryEditing && $('project-memory')) $('project-memory').value = memory;
    if ($('memory-summary')) $('memory-summary').textContent = 'Mémoire : ' + memory.length + ' caractère(s) · ' + notes.length + ' note(s).';
    if ($('notes-count')) $('notes-count').textContent = String(notes.length);
    const host = $('notes-list');
    if (host) {
      host.innerHTML = '';
      notes.forEach((note, index) => {
        const li = document.createElement('li');
        const span = document.createElement('span');
        span.textContent = String(note);
        const del = document.createElement('button');
        del.type = 'button';
        del.textContent = '✕';
        del.title = 'Supprimer la note';
        del.addEventListener('click', () => {
          const next = currentNotes();
          next.splice(index, 1);
          saveNotes(next);
          renderMemory();
        });
        li.appendChild(span);
        li.appendChild(del);
        host.appendChild(li);
      });
    }
    if ($('btn-edit-memory')) $('btn-edit-memory').textContent = memoryEditing ? 'Enregistrer' : 'Modifier';
    if ($('project-memory')) $('project-memory').readOnly = !memoryEditing;
  }

  function toggleMemory() {
    if (!memoryEditing) {
      memoryEditing = true;
      renderMemory();
      if ($('project-memory')) $('project-memory').focus();
      return;
    }
    const value = $('project-memory') ? $('project-memory').value : '';
    A.Store.set('memory', value);
    memoryEditing = false;
    renderMemory();
    setStatus('Mémoire de projet enregistrée');
  }

  function addNote() {
    const input = $('note-input');
    const text = input ? input.value.trim() : '';
    if (!text) { setStatus('Note vide', true); return; }
    const notes = currentNotes();
    notes.push(text);
    saveNotes(notes);
    if (input) input.value = '';
    renderMemory();
    setStatus('Note ajoutée');
  }

  async function loadArchive() {
    const archive = await A.Idb.get('archive');
    return Array.isArray(archive) ? archive : [];
  }

  async function saveArchive(archive) {
    await A.Idb.set('archive', archive.slice(-100));
  }

  async function archiveCurrent() {
    if (!chatHistory.length) return false;
    const archive = await loadArchive();
    archive.push({ id: A.uid('conv'), createdAt: Date.now(), messages: chatHistory.slice() });
    await saveArchive(archive);
    return true;
  }

  function clearTranscript() {
    const messages = $('messages');
    if (messages) messages.querySelectorAll('.msg').forEach((n) => n.remove());
    showEmptyState();
  }

  async function newConversation() {
    if (chatBusy) { setStatus('Une réponse est en cours — arrêtez d’abord', true); return; }
    const archived = await archiveCurrent();
    chatHistory = [];
    clearTranscript();
    setStatus(archived ? 'Conversation archivée, nouvelle conversation' : 'Nouvelle conversation');
  }

  function renderArchiveResults(entries, query) {
    const host = $('archive-results');
    if (!host) return;
    host.innerHTML = '';
    if (!entries.length) {
      host.style.display = 'none';
      setStatus(query ? 'Aucune conversation ne contient « ' + query + ' »' : 'Archive vide');
      return;
    }
    host.style.display = '';
    for (const entry of entries.slice(0, 20)) {
      const row = document.createElement('div');
      row.className = 'f';
      row.tabIndex = 0;
      row.setAttribute('role', 'button');
      const label = document.createElement('span');
      const firstUser = (entry.messages || []).find((m) => m.role === 'user');
      const text = firstUser ? firstUser.content.replace(/\s+/g, ' ').slice(0, 70) : '(sans message)';
      label.textContent = new Date(entry.createdAt).toLocaleString('fr-FR') + ' — ' + text;
      const meta = document.createElement('b');
      meta.textContent = (entry.messages || []).length + ' msg';
      row.appendChild(label);
      row.appendChild(meta);
      const open = () => {
        const transcript = (entry.messages || []).map((m) => (m.role === 'user' ? 'VOUS' : 'ATELIER') + ' :\n' + m.content).join('\n\n');
        showSourceText('Conversation archivée', new Date(entry.createdAt).toLocaleString('fr-FR'), transcript);
      };
      row.addEventListener('click', open);
      row.addEventListener('keydown', (e) => { if (e.key === 'Enter') open(); });
      host.appendChild(row);
    }
  }

  async function searchArchive() {
    const input = $('archive-search');
    const query = input ? input.value.trim() : '';
    const archive = await loadArchive();
    const entries = archive.slice().reverse().filter((entry) => {
      if (!query) return true;
      const transcript = (entry.messages || []).map((m) => m.content).join('\n');
      return transcript.toLowerCase().indexOf(query.toLowerCase()) !== -1;
    });
    renderArchiveResults(entries, query);
  }

  async function clearArchive() {
    if (!root.confirm('Vider toute l’archive des conversations ?')) return;
    try { await A.Idb.del('archive'); } catch (e) { /* ignore */ }
    renderArchiveResults([], '');
    setStatus('Archive vidée');
  }

  /* ------------------------------------------------------------------ */
  /* Découverte réseau                                                   */
  /* ------------------------------------------------------------------ */
  async function probeHost(ip, port, timeout, signal) {
    const url = 'http://' + ip + ':' + port + '/v1/models';
    const attempt = async (mode) => {
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), timeout);
      const onAbort = () => ctrl.abort();
      signal.addEventListener('abort', onAbort, { once: true });
      try {
        const res = await fetch(url, { mode: mode, signal: ctrl.signal });
        if (mode === 'no-cors') return { ip: ip, usable: false, cors: false };
        if (!res.ok) return { ip: ip, usable: false, cors: true, error: 'HTTP ' + res.status };
        let models = [];
        try {
          const data = await res.json();
          const list = Array.isArray(data.data) ? data.data : Array.isArray(data.models) ? data.models : [];
          models = list.map((m) => (typeof m === 'string' ? m : m.id || m.name)).filter(Boolean);
        } catch (e) { /* réponse sans JSON */ }
        return { ip: ip, usable: true, cors: true, models: models };
      } catch (e) {
        return null;
      } finally {
        clearTimeout(timer);
        signal.removeEventListener('abort', onAbort);
      }
    };
    const cors = await attempt('cors');
    if (cors) return cors;
    if (signal.aborted) return null;
    const opaque = await attempt('no-cors');
    return opaque;
  }

  function renderScanHits() {
    const host = $('scan-results');
    if (!host) return;
    host.innerHTML = '';
    for (const hit of lastScanHits) {
      const row = document.createElement('div');
      row.className = 'scan-hit';
      const label = document.createElement('span');
      label.textContent = hit.ip + ':' + hit.port + ' · ' +
        (hit.usable ? 'utilisable' + (hit.models && hit.models[0] ? ' (' + hit.models[0] + ')' : '') : 'présent, CORS à activer');
      const use = document.createElement('button');
      use.type = 'button';
      use.className = 'btn-ghost';
      use.textContent = 'Utiliser';
      use.dataset.scanIp = hit.ip;
      row.appendChild(label);
      row.appendChild(use);
      host.appendChild(row);
    }
  }

  async function scanNetwork() {
    if (scanning) { setStatus('Scan déjà en cours', true); return; }
    const base = String(cfg.scanbase || '').trim().replace(/\.$/, '');
    const port = Math.round(A.clamp(cfg.scanport, 1, 65535));
    const timeout = Math.round(A.clamp(cfg.scantimeout, 100, 8000));
    if (!/^\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(base)) {
      setStatus('Base réseau invalide — exemple : 192.168.1', true);
      return;
    }
    scanning = true;
    scanAbort = new AbortController();
    lastScanHits = [];
    renderScanHits();
    const bar = $('scan-progress');
    const fill = bar ? bar.querySelector('i') : null;
    if (bar) bar.style.display = '';
    const queue = [];
    for (let i = 1; i <= 254; i++) queue.push(base + '.' + i);
    const total = queue.length;
    let done = 0;
    const worker = async () => {
      while (queue.length && !scanAbort.signal.aborted) {
        const ip = queue.shift();
        const hit = await probeHost(ip, port, timeout, scanAbort.signal);
        done++;
        if (fill) fill.style.width = Math.round((done / total) * 100) + '%';
        setStatus('Scan réseau ' + done + '/' + total);
        if (hit) {
          hit.port = port;
          lastScanHits.push(hit);
          renderScanHits();
        }
      }
    };
    try {
      await Promise.all(Array.from({ length: 24 }, worker));
      setStatus(scanAbort.signal.aborted ? 'Scan arrêté' : 'Scan terminé : ' + lastScanHits.length + ' hôte(s)');
    } finally {
      scanning = false;
      scanAbort = null;
      setTimeout(() => { if (bar) bar.style.display = 'none'; }, 800);
    }
  }

  function stopScan() {
    if (scanAbort) scanAbort.abort();
    else setStatus('Aucun scan en cours');
  }

  /* ------------------------------------------------------------------ */
  /* Configuration brute                                                 */
  /* ------------------------------------------------------------------ */
  function exportConfig() {
    const payload = {
      app: 'atelier',
      version: 1,
      exportedAt: Date.now(),
      config: A.clone(cfg),
      memory: A.Store.get('memory', ''),
      notes: currentNotes(),
      tasks: A.Tasks.all(),
      plugins: { enabled: A.Plugins.state.enabled }
    };
    const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
    A.downloadBlob('atelier-config-' + A.fileStamp() + '.json', blob);
    setStatus('Configuration exportée (les clés API sont incluses)');
  }

  async function importConfigFile(file) {
    if (!file) return;
    try {
      const text = await file.text();
      const data = JSON.parse(text);
      if (!data || typeof data !== 'object') throw new Error('Fichier de configuration illisible');
      if (data.config && typeof data.config === 'object') {
        cfg = A.deepMerge(A.DEFAULTS, data.config);
        normalizeCfg();
        saveCfg();
      }
      if (typeof data.memory === 'string') A.Store.set('memory', data.memory);
      if (Array.isArray(data.notes)) A.Store.set('notes', data.notes);
      if (Array.isArray(data.tasks)) { A.Store.set('tasks', data.tasks); A.Tasks.init(); }
      if (data.plugins && data.plugins.enabled) { A.Store.set('plugins', data.plugins); A.Plugins.init(); }
      await renderAll();
      pingActive();
      setStatus('Configuration importée');
    } catch (e) {
      handleError(e);
    } finally {
      const input = $('input-import-config');
      if (input) input.value = '';
    }
  }

  function resetConfig() {
    if (!root.confirm('Réinitialiser la configuration, la mémoire et les notes ? Les tâches et l’espace sont conservés.')) return;
    A.Store.del('config');
    A.Store.del('memory');
    A.Store.del('notes');
    A.Store.del('plugins');
    cfg = A.loadConfig();
    normalizeCfg();
    saveCfg();
    A.Plugins.init();
    memoryEditing = false;
    renderAll();
    pingActive();
    setStatus('Configuration réinitialisée');
  }

  function renderDiag() {
    const el = $('diag-line');
    if (!el) return;
    const parts = [
      'dossier natif : ' + (A.Workspace.supportsFolder() ? 'oui' : 'non'),
      'stockage : ' + (A.Idb._useMemory ? 'mémoire (IndexedDB indisponible)' : 'IndexedDB'),
      'compression : ' + (typeof root.CompressionStream === 'function' ? 'oui' : 'non'),
      'flux SSE : ' + (typeof root.ReadableStream === 'function' ? 'oui' : 'non'),
      'contexte sécurisé : ' + (root.isSecureContext ? 'oui' : 'non'),
      'espace : ' + A.Workspace.label() + ' (' + A.Workspace.displayName() + ')'
    ];
    el.textContent = parts.join(' · ');
  }

  /* ------------------------------------------------------------------ */
  /* Chat                                                                */
  /* ------------------------------------------------------------------ */
  async function sendMessage() {
    if (chatBusy) return;
    const input = $('input-box');
    const text = input ? input.value.trim() : '';
    if (!text) return;
    hideEmptyState();
    addMessage('user', text);
    chatHistory.push({ role: 'user', content: text });
    if (input) { input.value = ''; autoSizeInput(); }
    chatBusy = true;
    chatAbort = new AbortController();
    if ($('btn-stop')) $('btn-stop').style.display = '';
    setStream('L’agent réfléchit…');
    setStatus('Envoi à ' + cfg.chatModel);
    const msg = addMessage('assistant', '');
    msg.content.classList.add('streaming');
    pendingChips.clear();
    let acc = '';
    let sources = [];
    let critique = '';
    streamRaf = 0;
    const flushStream = () => {
      streamRaf = 0;
      msg.content.textContent = acc;
      if (followBottom) scrollBottom();
      else updateJumpButton();
    };
    const cancelStream = () => {
      if (streamRaf) { cancelRaf(streamRaf); streamRaf = 0; }
    };
    try {
      const result = await A.Agent.chat(chatHistory, cfg, {
        onDelta: (delta) => {
          acc += delta;
          if (!streamRaf) streamRaf = raf(flushStream);
        },
        onStatus: (status) => {
          setStatus(status);
          setStream(status);
        },
        onToolStart: (name) => addToolChip(msg, name),
        onToolResult: (name, res, ok) => finishToolChip(name, ok),
        onSources: (paths) => {
          sources = sources.concat(paths || []);
          renderSources(msg, sources);
        },
        confirmWrite: (info) => askWrite(info),
        onFileChanged: async () => {
          await refreshFiles(true);
          queueReindex();
        },
        onTasksChanged: () => renderTasks(),
        onRunPreview: async (path) => {
          previewPath = path;
          openPanel('preview');
          await loadPreview(path);
        },
        onCritique: (textValue) => { critique = textValue; }
      }, { signal: chatAbort.signal });
      if (!acc && result && result.content) acc = result.content;
      if (!acc.trim()) acc = '(réponse vide — le serveur n’a renvoyé aucun texte)';
      cancelStream();
      msg.content.innerHTML = A.renderMarkdown(acc);
      chatHistory.push({ role: 'assistant', content: acc });
      if (result && result.trace && result.trace.length) renderTrace(msg, result.trace);
      if (critique) renderCritique(msg, critique);
      setStatus((result && result.endpoint ? result.endpoint.name + ' · ' : '') + (cfg.chatModel || ''));
    } catch (e) {
      cancelStream();
      if (e && (e.name === 'AbortError' || e.code === 'ABORTED')) {
        if (!acc) acc = '(arrêté)';
        msg.content.innerHTML = A.renderMarkdown(acc);
        if (acc !== '(arrêté)') chatHistory.push({ role: 'assistant', content: acc });
        setStatus('Réponse arrêtée');
      } else {
        const message = A.friendlyError(e);
        msg.content.innerHTML = A.renderMarkdown(acc ? acc + '\n\n---\n**Échec :** ' + message : '**Échec :** ' + message);
        if (acc) chatHistory.push({ role: 'assistant', content: acc });
        setStatus(message, true);
      }
    } finally {
      cancelStream();
      msg.content.classList.remove('streaming');
      chatBusy = false;
      chatAbort = null;
      if ($('btn-stop')) $('btn-stop').style.display = 'none';
      setStream('');
      scrollBottom();
    }
  }

  function stopChat() {
    if (chatAbort) {
      setStream('Arrêt…');
      chatAbort.abort();
    }
  }

  /* ------------------------------------------------------------------ */
  /* Modales                                                             */
  /* ------------------------------------------------------------------ */
  function askWrite(info) {
    return new Promise((resolve) => {
      writeResolver = resolve;
      const modal = $('write-modal');
      if (!modal) { resolve(true); return; }
      if ($('modal-title')) $('modal-title').textContent = info.created ? 'Créer un fichier' : 'Modifier un fichier';
      if ($('modal-path')) $('modal-path').textContent = info.path;
      if ($('modal-diff-stats')) {
        $('modal-diff-stats').innerHTML =
          '<span class="n-add">+' + info.diff.add + '</span> <span class="n-del">−' + info.diff.del + '</span>';
      }
      const host = $('modal-diff');
      if (host) {
        host.innerHTML = '';
        const rows = info.diff.rows || [];
        const max = 500;
        for (let i = 0; i < Math.min(rows.length, max); i++) {
          const row = rows[i];
          const line = document.createElement('div');
          line.className = 'diff-line ' + (row.type === 'add' ? 'add' : row.type === 'del' ? 'del' : '');
          const sign = document.createElement('span');
          sign.className = 'sign';
          sign.textContent = row.type === 'add' ? '+' : row.type === 'del' ? '−' : ' ';
          const content = document.createElement('span');
          content.textContent = row.text;
          line.appendChild(sign);
          line.appendChild(content);
          host.appendChild(line);
        }
        if (rows.length > max) {
          const more = document.createElement('div');
          more.className = 'diff-line';
          more.textContent = '… ' + (rows.length - max) + ' ligne(s) supplémentaire(s)';
          host.appendChild(more);
        }
      }
      modal.classList.add('open');
      const cancel = $('btn-write-cancel');
      if (cancel && typeof cancel.focus === 'function') cancel.focus();
    });
  }

  function resolveWrite(ok) {
    const modal = $('write-modal');
    if (modal) modal.classList.remove('open');
    const resolve = writeResolver;
    writeResolver = null;
    if (resolve) resolve(!!ok);
    const box = $('input-box');
    if (box && typeof box.focus === 'function') box.focus();
  }

  async function openSource(path) {
    const modal = $('src-modal');
    if (!modal) return;
    const title = modal.querySelector('h3');
    if (title) title.textContent = 'Source';
    if ($('src-path')) $('src-path').textContent = path;
    if ($('src-text')) $('src-text').textContent = 'Lecture…';
    modal.classList.add('open');
    try {
      const text = await A.Workspace.readText(path, { max: 400000 });
      if ($('src-text')) $('src-text').textContent = text;
    } catch (e) {
      if ($('src-text')) $('src-text').textContent = A.friendlyError(e);
    }
  }

  function showSourceText(title, path, text) {
    const modal = $('src-modal');
    if (!modal) return;
    const h = modal.querySelector('h3');
    if (h) h.textContent = title;
    if ($('src-path')) $('src-path').textContent = path;
    if ($('src-text')) $('src-text').textContent = text;
    modal.classList.add('open');
  }

  /* ------------------------------------------------------------------ */
  /* Rendu global et câblage                                             */
  /* ------------------------------------------------------------------ */
  async function renderAll() {
    renderSuggestions();
    renderTasks();
    renderPlugins();
    renderSettingsFields();
    renderEndpoints();
    renderMemory();
    renderDiag();
    await refreshFiles(true);
  }

  function bindAll() {
    document.querySelectorAll('.dock-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        const name = btn.dataset.panel;
        const panel = document.querySelector('.panel[data-panel="' + name + '"]');
        if (panel && panel.classList.contains('open')) closeAllPanels();
        else openPanel(name);
      });
    });
    document.querySelectorAll('.panel-close').forEach((b) => b.addEventListener('click', closeAllPanels));
    const scrim = $('panel-scrim');
    if (scrim) scrim.addEventListener('click', closeAllPanels);
    root.addEventListener('scroll', () => {
      followBottom = nearBottom();
      updateJumpButton();
    }, { passive: true });
    const jump = $('btn-jump-bottom');
    if (jump) jump.addEventListener('click', () => scrollBottom(true));
    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') {
        const write = $('write-modal');
        if (write && write.classList.contains('open')) { resolveWrite(false); return; }
        closeAllPanels();
        const modal = $('src-modal');
        if (modal) modal.classList.remove('open');
      }
    });

    // Barre supérieure
    on('btn-open-folder', 'click', connectFolder);
    on('btn-open-folder-2', 'click', connectFolder);
    on('btn-reconnect', 'click', reconnectFolder);
    on('btn-disconnect-folder', 'click', disconnectFolder);
    on('quick-endpoint', 'change', (e) => selectEndpoint(e.target.value));
    on('btn-dismiss-banner', 'click', () => {
      A.Store.set('banner-dismissed', true);
      renderWorkspaceUI();
    });
    const bannerImport = $('btn-banner-import');
    if (bannerImport) bannerImport.addEventListener('click', () => { const input = $('input-import-files'); if (input) input.click(); });

    // Fichiers
    on('files-search', 'input', renderFiles);
    on('btn-files-refresh', 'click', () => refreshFiles(true));
    on('btn-files-mkdir', 'click', makeDir);
    on('files-mkdir', 'keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); makeDir(); } });
    on('files-list', 'click', (e) => {
      // les gestionnaires sont posés par ligne ; ceci ne sert que de repli
    });
    on('files-edit-toggle', 'change', (e) => toggleEdit(e.target.checked));
    on('btn-files-edit-save', 'click', saveEditedFile);
    on('btn-files-edit-cancel', 'click', cancelEdit);
    on('input-import-files', 'change', (e) => importFiles(e.target.files));
    on('btn-clear-imported', 'click', clearImported);
    on('btn-index-inc', 'click', () => runIndex('inc'));
    on('btn-reindex', 'click', () => runIndex('full'));
    on('btn-fix-embed', 'click', () => runIndex('vectors'));
    on('btn-index-stop', 'click', stopIndex);
    on('btn-index-clear', 'click', clearIndex);
    on('btn-prune', 'click', pruneIndex);
    on('btn-export-index', 'click', exportIndex);
    on('input-import-index', 'change', (e) => { if (e.target.files && e.target.files[0]) importIndexFile(e.target.files[0]); });

    // Tâches
    on('btn-add-task', 'click', addTaskFromForm);
    on('btn-task-demo', 'click', () => { A.Tasks.seedDemo(); setStatus('Exemple de plan semé'); });
    on('tasks-list', 'click', onTaskListClick);
    on('task-title-input', 'keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); addTaskFromForm(); } });

    // Aperçu
    on('preview-file', 'change', (e) => loadPreview(e.target.value));
    on('preview-scripts', 'change', () => { if (previewPath) loadPreview(previewPath); });
    on('btn-preview-reload', 'click', () => {
      if (!previewPath) {
        const first = lastEntries.find((e) => /^(html?)$/i.test(A.extOf(e.path)));
        if (first) previewPath = first.path;
      }
      if (previewPath) loadPreview(previewPath, true);
    });
    on('btn-preview-copy', 'click', copyPreviewHtml);

    // Plugins
    on('plugins-status', 'click', (e) => {
      const row = e.target.closest('[data-plugin-toggle]');
      if (!row) return;
      const id = row.dataset.pluginToggle;
      const enabled = A.Plugins.toggle(id);
      renderPlugins();
      setStatus('Plugin ' + id + ' ' + (enabled ? 'activé' : 'désactivé'));
    });
    on('plugins-views', 'click', (e) => {
      const btn = e.target.closest('[data-plugin-run]');
      if (btn) runPlugin(btn.dataset.pluginRun, btn);
    });

    // Réglages : endpoints
    on('ep-list', 'click', (e) => {
      const item = e.target.closest('[data-ep-id]');
      if (item) selectEndpoint(item.dataset.epId);
    });
    on('btn-ep-add', 'click', () => {
      addEndpoint({
        name: ($('cfg-epname') && $('cfg-epname').value) || 'Serveur ' + (cfg.endpoints.length + 1),
        baseUrl: ($('cfg-baseurl') && $('cfg-baseurl').value) || 'http://localhost:1234/v1',
        apiKey: ($('cfg-apikey') && $('cfg-apikey').value) || ''
      }, true);
      setStatus('Serveur ajouté');
    });
    on('btn-ep-add-opencode', 'click', () => {
      addEndpoint({ name: 'OpenCode', baseUrl: 'http://127.0.0.1:4096' }, true);
      setStatus('Serveur OpenCode ajouté — testez sa compatibilité OpenAI');
    });
    on('btn-ep-ping-all', 'click', pingAll);
    on('btn-ep-delete', 'click', deleteSelectedEndpoint);
    on('btn-yolo', 'click', () => {
      cfg.yolo = !cfg.yolo;
      saveCfg();
      if ($('cfg-yolo')) $('cfg-yolo').checked = cfg.yolo;
      updateAgentHints();
      setStatus(cfg.yolo ? 'Mode YOLO activé — écritures sans confirmation' : 'Mode YOLO désactivé');
    });
    for (const id of ['cfg-epname', 'cfg-baseurl', 'cfg-apikey']) {
      const el = $(id);
      if (!el) continue;
      el.addEventListener('change', () => {
        const ep = activeEndpoint();
        if (!ep) return;
        if (id === 'cfg-epname') ep.name = el.value.trim() || ep.name;
        if (id === 'cfg-baseurl') ep.baseUrl = el.value.trim() || ep.baseUrl;
        if (id === 'cfg-apikey') ep.apiKey = el.value;
        saveCfg();
        renderEndpoints();
      });
    }

    // Réglages : champs génériques
    for (const [id, key, kind] of FIELD_MAP) {
      const el = $(id);
      if (!el) continue;
      const event = (kind === 'bool' || kind === 'select') ? 'change' : 'input';
      el.addEventListener(event, () => applyField(id, key, kind));
      if (kind === 'num') {
        el.addEventListener('change', () => {
          normalizeCfg();
          saveCfg();
          el.value = cfg[key];
        });
      }
    }

    // Mémoire / notes / archive
    on('btn-edit-memory', 'click', toggleMemory);
    on('btn-new-conv', 'click', newConversation);
    on('btn-archive-test', 'click', searchArchive);
    on('btn-archive-clear', 'click', clearArchive);
    on('notes-list', 'click', () => { /* boutons liés à la construction */ });
    const notesHost = $('notes-list');
    if (notesHost && !$('note-input')) {
      notesHost.insertAdjacentHTML('afterend',
        '<div class="row-tools"><input type="text" id="note-input" placeholder="Nouvelle note…">' +
        '<button type="button" class="btn-ghost" id="btn-add-note">Ajouter</button></div>');
      on('btn-add-note', 'click', addNote);
      on('note-input', 'keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); addNote(); } });
    }
    const newConv = $('btn-new-conv');
    if (newConv && !$('archive-search')) {
      const row = newConv.closest('.btn-row');
      if (row) {
        row.insertAdjacentHTML('beforebegin', '<input type="text" id="archive-search" placeholder="Chercher dans l’archive (vide = tout)">');
        row.insertAdjacentHTML('afterend', '<div id="archive-results" class="filelist" style="display:none"></div>');
        on('archive-search', 'keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); searchArchive(); } });
      }
    }

    // Scan réseau
    on('btn-scan', 'click', scanNetwork);
    on('btn-scan-stop', 'click', stopScan);
    on('scan-results', 'click', (e) => {
      const btn = e.target.closest('[data-scan-ip]');
      if (!btn) return;
      const hit = lastScanHits.find((h) => h.ip === btn.dataset.scanIp);
      if (!hit) return;
      addEndpoint({
        name: 'LM Studio ' + hit.ip,
        baseUrl: 'http://' + hit.ip + ':' + hit.port + '/v1'
      }, true);
      setStatus('Serveur ajouté : ' + hit.ip + ':' + hit.port);
    });

    // Configuration brute
    on('btn-export-config', 'click', exportConfig);
    on('input-import-config', 'change', (e) => { if (e.target.files && e.target.files[0]) importConfigFile(e.target.files[0]); });
    on('btn-reset-config', 'click', resetConfig);

    // Modales
    on('btn-write-cancel', 'click', () => resolveWrite(false));
    on('btn-write-confirm', 'click', () => resolveWrite(true));
    on('btn-src-close', 'click', () => { const m = $('src-modal'); if (m) m.classList.remove('open'); });

    // Chat
    on('btn-send', 'click', sendMessage);
    on('btn-stop', 'click', stopChat);
    const inputBox = $('input-box');
    if (inputBox) {
      inputBox.addEventListener('input', autoSizeInput);
      inputBox.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
          e.preventDefault();
          sendMessage();
        }
      });
    }
  }

  async function boot() {
    if (booted) return;
    booted = true;
    cfg = A.loadConfig();
    normalizeCfg();
    A.Tasks.init();
    A.Plugins.init();
    try { await A.Idb.open(); } catch (e) { /* repli mémoire */ }
    try { await A.Workspace.init(); } catch (e) { setStatus('Espace : ' + (e.message || e), true); }
    try { await A.Indexer.load(); } catch (e) { /* index vide */ }
    A.Tasks.onChange(renderTasks);
    bindAll();
    await renderAll();
    A.app = {
      get cfg() { return cfg; },
      send: sendMessage,
      openPanel: openPanel,
      loadPreview: loadPreview,
      openSource: openSource,
      renderAll: renderAll,
      state: () => ({ tasks: A.Tasks.summary(), index: A.Indexer.stats(), workspace: { mode: A.Workspace.mode, name: A.Workspace.displayName() } })
    };
    readyResolve(true);
    pingActive();
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', () => {
      boot().catch((e) => {
        if (root.console && root.console.error) root.console.error(e);
        setStatus('Démarrage impossible : ' + (e.message || e), true);
        readyResolve(false);
      });
    });
  } else {
    boot().catch((e) => {
      if (root.console && root.console.error) root.console.error(e);
      setStatus('Démarrage impossible : ' + (e.message || e), true);
      readyResolve(false);
    });
  }

  A.ui = { openPanel: openPanel, closeAllPanels: closeAllPanels, sendMessage: sendMessage, renderAll: renderAll };
  if (typeof module === 'object' && module.exports) module.exports = A.ui;
})(typeof globalThis !== 'undefined' ? globalThis : this);
