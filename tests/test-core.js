#!/usr/bin/env node
'use strict';

const path = require('path');
const A = require(path.join(__dirname, '..', 'js', 'core.js'));
require(path.join(__dirname, '..', 'js', 'tasks.js'));
require(path.join(__dirname, '..', 'js', 'workspace.js'));
require(path.join(__dirname, '..', 'js', 'indexer.js'));
const Agent = require(path.join(__dirname, '..', 'js', 'agent.js'));
require(path.join(__dirname, '..', 'js', 'plugins.js'));

const assert = require('assert');
let passed = 0;
let failed = 0;

async function test(name, fn) {
  try {
    await fn();
    passed++;
    console.log('ok   ' + name);
  } catch (e) {
    failed++;
    console.error('FAIL ' + name);
    console.error('     ' + (e && e.stack ? e.stack.split('\n').slice(0, 4).join('\n     ') : e));
  }
}

function fakeWorkspace(overrides) {
  return Object.assign({
    mode: 'demo',
    truncated: false,
    displayName: () => 'test',
    label: () => 'Démo',
    files: async () => [
      { path: 'a.txt', dir: false, size: 40, mtime: 1 },
      { path: 'b.md', dir: false, size: 40, mtime: 1 }
    ],
    list: async () => [
      { path: 'a.txt', dir: false, size: 40, mtime: 1 },
      { path: 'b.md', dir: false, size: 40, mtime: 1 }
    ],
    entries: async () => ({ files: [], dirs: [] }),
    readText: async (p) => {
      if (p === 'a.txt') return 'chat chien chat chien';
      if (p === 'b.md') return 'voiture moteur vitesse';
      throw new Error('introuvable');
    },
    writeText: async () => {},
    mkdir: async (p) => p
  }, overrides || {});
}

function agentCfg(over) {
  const cfg = A.loadConfig();
  cfg.endpoints = [{ id: 'e1', name: 'E1', baseUrl: 'http://e1/v1' }];
  cfg.activeEndpoint = 'e1';
  cfg.chatModel = 'm';
  cfg.streaming = true;
  cfg.toolmode = 'native';
  cfg.failover = false;
  cfg.maxiters = 3;
  cfg.selfcritique = false;
  cfg.autocontext = false;
  cfg.confirmwrites = false;
  cfg.yolo = true;
  return Object.assign(cfg, over || {});
}

(async () => {
  await test('normalizePath / joinPath / extensions', () => {
    assert.strictEqual(A.normalizePath('/a/./b/../c//d'), 'a/c/d');
    assert.strictEqual(A.joinPath('src', './app.js'), 'src/app.js');
    assert.strictEqual(A.extOf('X.HTML'), 'html');
    assert.deepStrictEqual(A.parseExtensions('.js, md;TXT'), ['js', 'md', 'txt']);
    assert.strictEqual(A.isTextPath('a/b.md', 'js,md'), true);
    assert.strictEqual(A.isTextPath('a/b.png', 'js,md'), false);
  });

  await test('deepMerge remplace les tableaux et garde les défauts', () => {
    const merged = A.deepMerge({ a: 1, b: { c: 2, d: 3 }, list: [1, 2] }, { b: { c: 9 }, list: [7] });
    assert.deepStrictEqual(merged, { a: 1, b: { c: 9, d: 3 }, list: [7] });
  });

  await test('tokenize enlève les accents et ponctuation', () => {
    assert.deepStrictEqual(A.tokenize('École, CHAT_chien !'), ['ecole', 'chat_chien']);
  });

  await test('chunkText couvre tout et chevauche', () => {
    const text = 'ligne '.repeat(120);
    const chunks = A.chunkText(text, 200, 40);
    assert.ok(chunks.length > 1);
    assert.strictEqual(chunks[0].start, 0);
    assert.ok(chunks[1].start < chunks[0].start + 200);
    const last = chunks[chunks.length - 1];
    assert.ok(last.start + last.text.length >= text.trim().length - 2);
  });

  await test('lineDiff compte ajouts et suppressions', () => {
    const d = A.lineDiff('a\nb\nc', 'a\nB\nc\nd');
    assert.strictEqual(d.same, 2);
    assert.strictEqual(d.add, 2);
    assert.strictEqual(d.del, 1);
  });

  await test('renderMarkdown échappe le HTML et rend les blocs', () => {
    const html = A.renderMarkdown('Bonjour **monde**\n\n```js\n<script>x</script>\n```\n\n`code` [lien](https://example.com)');
    assert.ok(html.indexOf('<strong>monde</strong>') !== -1);
    assert.ok(html.indexOf('<pre><code class="lang-js">') !== -1);
    assert.ok(html.indexOf('&lt;script&gt;') !== -1);
    assert.ok(html.indexOf('<script>') === -1);
    assert.ok(html.indexOf('<code>code</code>') !== -1);
    assert.ok(html.indexOf('href="https://example.com"') !== -1);
    const evil = A.renderMarkdown('<img src=x onerror=alert(1)>');
    assert.ok(evil.indexOf('&lt;img') !== -1);
  });

  await test('Store JSON avec repli mémoire', () => {
    A.Store.set('t', { a: 1 });
    assert.deepStrictEqual(A.Store.get('t', null), { a: 1 });
    A.Store.del('t');
    assert.strictEqual(A.Store.get('t', 'absent'), 'absent');
  });

  await test('config par défaut et fusion', () => {
    const cfg = A.loadConfig();
    assert.ok(Array.isArray(cfg.endpoints));
    assert.ok(cfg.endpoints.length >= 1);
    assert.strictEqual(typeof cfg.chunksize, 'number');
    A.Store.set('config', { chunksize: 500 });
    const cfg2 = A.loadConfig();
    assert.strictEqual(cfg2.chunksize, 500);
    assert.ok(cfg2.endpoints.length >= 1);
    A.Store.del('config');
  });

  await test('tâches : dépendances, résumé, suppression nettoie les prérequis', () => {
    A.Store.del('tasks');
    A.Tasks.init();
    A.Tasks.clear();
    const a = A.Tasks.add({ title: 'A' });
    const b = A.Tasks.add({ title: 'B', prereqs: [a.id] });
    assert.strictEqual(A.Tasks.isBlocked(b), true);
    let s = A.Tasks.summary();
    assert.strictEqual(s.total, 2);
    assert.strictEqual(s.blocked, 1);
    A.Tasks.setStatus(a.id, 'done');
    assert.strictEqual(A.Tasks.isBlocked(b), false);
    s = A.Tasks.summary();
    assert.strictEqual(s.done, 1);
    A.Tasks.toggleDone(b.id);
    s = A.Tasks.summary();
    assert.strictEqual(s.done, 2);
    assert.strictEqual(s.pct, 100);
    A.Tasks.remove(a.id);
    assert.strictEqual(A.Tasks.all().length, 1);
    assert.deepStrictEqual(A.Tasks.get(b.id).prereqs, []);
  });

  await test('tâche sans titre refusée', () => {
    A.Store.del('tasks');
    A.Tasks.init();
    A.Tasks.clear();
    assert.throws(() => A.Tasks.add({ title: '   ' }), /titre/);
  });

  await test('workspace : démo, cache, écriture et import', async () => {
    await A.Workspace.init();
    assert.strictEqual(A.Workspace.mode, 'demo');
    assert.strictEqual(A.Workspace.displayName(), 'sandbox-game');
    const fresh = await A.Workspace.entries(true);
    assert.strictEqual(fresh.files.length, 3);
    assert.ok(fresh.dirs.some((d) => d.path === 'sandbox-game'));
    const cached = await A.Workspace.entries();
    assert.strictEqual(cached.files.length, 3);
    assert.notStrictEqual(cached.files, fresh.files);
    await A.Workspace.writeText('sandbox-game/note.txt', 'bonjour');
    assert.strictEqual(await A.Workspace.readText('sandbox-game/note.txt'), 'bonjour');
    assert.strictEqual(await A.Workspace.exists('sandbox-game/note.txt'), true);
    const fake = {
      name: 'x.txt',
      size: 8,
      type: 'text/plain',
      webkitRelativePath: 'dossier/x.txt',
      arrayBuffer: async () => new TextEncoder().encode('importé').buffer,
      text: async () => 'importé'
    };
    const res = await A.Workspace.importFiles([fake]);
    assert.strictEqual(res.imported, 1);
    assert.strictEqual(A.Workspace.mode, 'import');
    assert.strictEqual(await A.Workspace.readText('dossier/x.txt'), 'importé');
    await A.Workspace.clearImported();
    assert.strictEqual(A.Workspace.mode, 'demo');
    assert.strictEqual(await A.Workspace.readText('sandbox-game/note.txt'), 'bonjour');
  });

  await test('workspace natif (pont APK) : liste, I/O, import, déconnexion', async () => {
    const realBridge = globalThis.AtelierNative;
    const files = new Map();
    const dirs = new Set();
    globalThis.AtelierNative = {
      workspaceName: () => 'Espace Atelier',
      list: () => JSON.stringify({
        files: [...files].map(([path, text]) => ({ path: path, size: text.length, mtime: 1 })),
        dirs: [...dirs].map((path) => ({ path: path, mtime: 1 })),
        truncated: false
      }),
      readText: (p, max) => files.has(p) ? files.get(p).slice(0, max) : null,
      writeText: (p, t) => {
        files.set(p, String(t));
        const parts = p.split('/');
        for (let i = 1; i < parts.length; i++) dirs.add(parts.slice(0, i).join('/'));
        return true;
      },
      mkdir: (p) => { dirs.add(p); return true; },
      exists: (p) => files.has(p) || dirs.has(p),
      remove: (p) => { files.delete(p); dirs.delete(p); return true; },
      saveDownload: () => 'atelier.json',
      proxyBase: () => '',
      report: () => {}
    };
    try {
      A.Store.del('native-off');
      await A.Workspace.init();
      assert.strictEqual(A.Workspace.mode, 'native');
      assert.strictEqual(A.Workspace.label(), 'Appareil');
      assert.strictEqual(A.Workspace.supportsFolder(), true);
      await A.Workspace.writeText('src/note.txt', 'bonjour natif');
      assert.strictEqual(await A.Workspace.readText('src/note.txt'), 'bonjour natif');
      assert.strictEqual(await A.Workspace.exists('src/note.txt'), true);
      const entries = await A.Workspace.entries(true);
      assert.ok(entries.files.some((f) => f.path === 'src/note.txt'));
      const file = { name: 'x.txt', size: 5, webkitRelativePath: 'dossier/x.txt', text: async () => 'importé' };
      const res = await A.Workspace.importFiles([file]);
      assert.strictEqual(res.imported, 1);
      assert.strictEqual(await A.Workspace.readText('dossier/x.txt'), 'importé');
      await A.Workspace.mkdir('vide');
      assert.strictEqual(await A.Workspace.exists('vide'), true);
      await A.Workspace.disconnectFolder();
      assert.strictEqual(A.Workspace.mode, 'demo');
      assert.strictEqual(A.Store.get('native-off', false), true);
      await A.Workspace.connectFolder();
      assert.strictEqual(A.Workspace.mode, 'native');
      assert.strictEqual(A.Store.get('native-off', false), false);
    } finally {
      globalThis.AtelierNative = realBridge;
      A.Store.del('native-off');
      await A.Workspace.init();
    }
    assert.strictEqual(A.Workspace.mode, 'demo');
  });

  await test('pont natif : proxiedUrl et export vers Downloads', async () => {
    assert.strictEqual(
      A.proxiedUrl('http://192.168.1.2:1234/v1/models', 'http://127.0.0.1:9/t'),
      'http://127.0.0.1:9/t?url=' + encodeURIComponent('http://192.168.1.2:1234/v1/models')
    );
    assert.strictEqual(A.proxiedUrl('./x', 'http://127.0.0.1:9/t'), './x');
    assert.strictEqual(A.proxiedUrl('http://127.0.0.1:9/t?url=x', 'http://127.0.0.1:9/t'),
      'http://127.0.0.1:9/t?url=x');
    const realBridge = globalThis.AtelierNative;
    const realReader = globalThis.FileReader;
    let saved = null;
    globalThis.AtelierNative = {
      saveDownload: (name, mime, b64) => { saved = { name, mime, b64 }; return name; }
    };
    globalThis.FileReader = class {
      readAsDataURL(blob) {
        blob.arrayBuffer().then((buf) => {
          this.result = 'data:application/json;base64,' + Buffer.from(buf).toString('base64');
          if (this.onload) this.onload();
        });
      }
    };
    try {
      const ok = A.downloadBlob('atelier-config.json', new Blob(['{"a":1}'], { type: 'application/json' }));
      assert.strictEqual(ok, true);
      await new Promise((resolve) => setTimeout(resolve, 20));
      assert.ok(saved && saved.name === 'atelier-config.json');
      assert.strictEqual(saved.mime, 'application/json');
      assert.strictEqual(Buffer.from(saved.b64, 'base64').toString(), '{"a":1}');
    } finally {
      globalThis.AtelierNative = realBridge;
      globalThis.FileReader = realReader;
    }
  });

  await test('indexer : build, BM25, maxperfile, prune, export/import', async () => {
    const realWS = A.Workspace;
    A.Workspace = fakeWorkspace();
    await A.Indexer.clear();
    const cfg = A.loadConfig();
    cfg.extensions = 'txt,md';
    cfg.embedModel = '';
    cfg.chunksize = 200;
    cfg.overlap = 20;
    cfg.topk = 4;
    cfg.candidates = 10;
    cfg.maxperfile = 0;
    cfg.mmr = 0;
    cfg.bm25w = 1;
    cfg.queryexpand = false;
    cfg.neighbors = false;
    cfg.rerank = false;
    try {
      const stats = await A.Indexer.build({ cfg: cfg }, {});
      assert.ok(stats.chunks > 0, 'des passages doivent être produits');
      assert.strictEqual(stats.files, 2);
      let results = await A.Indexer.search('chat', cfg, {});
      assert.ok(results.length >= 1);
      assert.strictEqual(results[0].path, 'a.txt');
      results = await A.Indexer.search('voiture', cfg, {});
      assert.strictEqual(results[0].path, 'b.md');
      results = await A.Indexer.search('inexistant', cfg, {});
      assert.strictEqual(results.length, 0);

      cfg.maxperfile = 1;
      results = await A.Indexer.search('chat', cfg, {});
      const paths = new Set(results.map((r) => r.path));
      assert.strictEqual(paths.size, results.length);

      const out = await A.Indexer.exportIndex(cfg);
      assert.ok(out.blob && out.blob.size > 0);
      await A.Indexer.clear();
      assert.strictEqual(A.Indexer.stats().chunks, 0);
      const fakeFile = { arrayBuffer: () => out.blob.arrayBuffer() };
      const imported = await A.Indexer.importFile(fakeFile);
      assert.ok(imported.chunks > 0);
      assert.strictEqual(imported.files, 2);

      A.Workspace = fakeWorkspace({
        files: async () => [{ path: 'a.txt', dir: false, size: 40, mtime: 1 }]
      });
      const removed = await A.Indexer.prune();
      assert.ok(removed > 0);
      assert.ok(A.Indexer.chunks.every((c) => c.path === 'a.txt'));
    } finally {
      A.Workspace = realWS;
      await A.Indexer.clear();
    }
  });

  await test('RAG : embeddings, MMR, voisins, rerank, export quantifié', async () => {
    const realWS = A.Workspace;
    const realFetch = globalThis.fetch;
    const DIMS = ['chat', 'voiture', 'soupe', 'canape'];
    const SYN = {
      felin: 'chat', chat: 'chat',
      voiture: 'voiture', auto: 'voiture',
      soupe: 'soupe', recette: 'soupe',
      canape: 'canape'
    };
    const vecOf = (text) => {
      const v = [0, 0, 0, 0, 0.15];
      for (const w of A.tokenize(text)) {
        const k = SYN[w];
        if (k) v[DIMS.indexOf(k)] += 1;
      }
      const norm = Math.hypot.apply(Math, v) || 1;
      return v.map((x) => x / norm);
    };
    const calls = [];
    globalThis.fetch = async (url, opts) => {
      const body = JSON.parse(opts.body);
      const input = Array.isArray(body.input) ? body.input : [body.input];
      calls.push({ url: String(url), n: input.length, model: body.model });
      const data = input.map((text, index) => ({ index: index, embedding: vecOf(text) }));
      return new Response(JSON.stringify({ object: 'list', data: data }), { status: 200 });
    };
    const texts = {
      'animal.md': 'Le chat dort sur le canape.',
      'auto.txt': 'La voiture roule sur la route.',
      'soupe.txt': 'La recette de soupe aux legumes.'
    };
    A.Workspace = fakeWorkspace({
      files: async () => Object.keys(texts).map((p) => (
        { path: p, dir: false, size: texts[p].length, mtime: 1 })),
      readText: async (p) => {
        if (!(p in texts)) throw new Error('introuvable');
        return texts[p];
      }
    });
    await A.Indexer.clear();
    const cfg = A.loadConfig();
    cfg.extensions = 'txt,md';
    cfg.chunksize = 120;
    cfg.overlap = 10;
    cfg.topk = 3;
    cfg.candidates = 10;
    cfg.maxperfile = 0;
    cfg.mmr = 0.4;
    cfg.bm25w = 0;
    cfg.queryexpand = false;
    cfg.neighbors = true;
    cfg.rerank = true;
    cfg.snippetchars = 300;
    cfg.embedModel = 'mock-embed';
    cfg.endpoints = [{ id: 'e1', name: 'E1', baseUrl: 'http://embed.local/v1', apiKey: '' }];
    cfg.activeEndpoint = 'e1';
    try {
      const stats = await A.Indexer.build({ cfg: cfg }, {});
      assert.ok(stats.vectors > 0, 'des vecteurs doivent être calculés');
      assert.ok(calls.length >= 1, 'le serveur d’embedding doit être appelé');
      assert.strictEqual(calls[0].model, 'mock-embed');
      assert.ok(A.Indexer.chunks.length >= 3);

      const results = await A.Indexer.search('félin', cfg, {
        embedQuery: async (q) => vecOf(q)
      });
      assert.ok(results.length >= 1);
      assert.strictEqual(results[0].path, 'animal.md');
      assert.ok(results[0].fullText && results[0].fullText.length >= results[0].text.length - 1);
      assert.strictEqual(typeof results[0].rerankScore, 'number');
      for (let i = 1; i < results.length; i++) {
        assert.ok(results[i - 1].rerankScore >= results[i].rerankScore);
      }

      cfg.exportquant = true;
      const out = await A.Indexer.exportIndex(cfg);
      assert.ok(out.blob && out.blob.size > 0);
      await A.Indexer.clear();
      const imported = await A.Indexer.importFile({ arrayBuffer: () => out.blob.arrayBuffer() });
      assert.ok(imported.vectors > 0, 'les vecteurs quantifiés doivent être relus');
      const again = await A.Indexer.search('félin', cfg, {
        embedQuery: async (q) => vecOf(q)
      });
      assert.ok(again.length >= 1 && again[0].path === 'animal.md');
    } finally {
      globalThis.fetch = realFetch;
      A.Workspace = realWS;
      await A.Indexer.clear();
    }
  });

  await test('agent natif : streaming + outil write_file + confirmation', async () => {
    const realWS = A.Workspace;
    const realFetch = globalThis.fetch;
    const writes = [];
    A.Workspace = fakeWorkspace({
      writeText: async (p, t) => { writes.push({ path: p, text: t }); }
    });
    const calls = [];
    let confirmArgs = null;
    globalThis.fetch = async (url, opts) => {
      calls.push({ url: url, body: JSON.parse(opts.body) });
      const sse = (obj) => 'data: ' + JSON.stringify(obj) + '\n\ndata: [DONE]\n\n';
      if (calls.length === 1) {
        const toolCall = {
          index: 0,
          id: 'call_1',
          type: 'function',
          function: { name: 'write_file', arguments: JSON.stringify({ path: 'out.txt', content: 'salut' }) }
        };
        return new Response(sse({ choices: [{ delta: { tool_calls: [toolCall] }, finish_reason: 'tool_calls' }] }), { status: 200 });
      }
      return new Response(sse({ choices: [{ delta: { content: 'fait' }, finish_reason: 'stop' }] }), { status: 200 });
    };
    const cfg = A.loadConfig();
    cfg.endpoints = [{ id: 'e1', name: 'E1', baseUrl: 'http://e1/v1', apiKey: '' }];
    cfg.activeEndpoint = 'e1';
    cfg.chatModel = 'm';
    cfg.streaming = true;
    cfg.toolmode = 'native';
    cfg.confirmwrites = true;
    cfg.yolo = false;
    cfg.failover = false;
    cfg.maxiters = 4;
    cfg.selfcritique = false;
    cfg.autocontext = false;
    cfg.historyturns = 4;
    cfg.contextwindow = 8192;
    let streamed = '';
    try {
      const res = await Agent.chat([{ role: 'user', content: 'écris out.txt' }], cfg, {
        confirmWrite: async (info) => { confirmArgs = info; return true; },
        onDelta: (d) => { streamed += d; },
        onToolStart: () => {},
        onToolResult: () => {}
      }, { signal: new AbortController().signal });
      assert.strictEqual(res.content, 'fait');
      assert.strictEqual(streamed, 'fait');
      assert.strictEqual(calls.length, 2);
      assert.ok(confirmArgs && confirmArgs.path === 'out.txt');
      assert.strictEqual(writes.length, 1);
      assert.strictEqual(writes[0].text, 'salut');
      assert.strictEqual(res.trace.length, 1);
      assert.strictEqual(res.trace[0].tool, 'write_file');
      assert.strictEqual(res.trace[0].ok, true);
      const toolMsg = calls[1].body.messages.find((m) => m.role === 'tool');
      assert.ok(toolMsg && toolMsg.tool_call_id === 'call_1');
    } finally {
      globalThis.fetch = realFetch;
      A.Workspace = realWS;
    }
  });

  await test('agent ReAct : parse un bloc json et exécute list_files', async () => {
    const realWS = A.Workspace;
    const realFetch = globalThis.fetch;
    A.Workspace = fakeWorkspace();
    const calls = [];
    globalThis.fetch = async () => {
      calls.push(1);
      const sse = (content) => 'data: ' + JSON.stringify({ choices: [{ delta: { content: content }, finish_reason: 'stop' }] }) + '\n\ndata: [DONE]\n\n';
      if (calls.length === 1) return new Response(sse('```json\n{"tool":"list_files","args":{}}\n```'), { status: 200 });
      return new Response(sse('terminé'), { status: 200 });
    };
    const cfg = A.loadConfig();
    cfg.endpoints = [{ id: 'e1', name: 'E1', baseUrl: 'http://e1/v1' }];
    cfg.activeEndpoint = 'e1';
    cfg.chatModel = 'm';
    cfg.streaming = true;
    cfg.toolmode = 'react';
    cfg.failover = false;
    cfg.maxiters = 4;
    cfg.selfcritique = false;
    cfg.autocontext = false;
    try {
      const res = await Agent.chat([{ role: 'user', content: 'liste' }], cfg, {
        onToolStart: () => {},
        onToolResult: () => {},
        onDelta: () => {}
      }, { signal: new AbortController().signal });
      assert.strictEqual(calls.length, 2);
      assert.strictEqual(res.trace.length, 1);
      assert.strictEqual(res.trace[0].tool, 'list_files');
      assert.ok(res.content.indexOf('terminé') !== -1);
    } finally {
      globalThis.fetch = realFetch;
      A.Workspace = realWS;
    }
  });

  await test('agent : bascule vers le second serveur', async () => {
    const realWS = A.Workspace;
    const realFetch = globalThis.fetch;
    A.Workspace = fakeWorkspace();
    globalThis.fetch = async (url) => {
      if (String(url).indexOf('http://down/v1') === 0) throw new TypeError('fetch failed');
      const sse = 'data: ' + JSON.stringify({ choices: [{ delta: { content: 'ok' }, finish_reason: 'stop' }] }) + '\n\ndata: [DONE]\n\n';
      return new Response(sse, { status: 200 });
    };
    const cfg = A.loadConfig();
    cfg.endpoints = [
      { id: 'down', name: 'Down', baseUrl: 'http://down/v1' },
      { id: 'up', name: 'Up', baseUrl: 'http://up/v1' }
    ];
    cfg.activeEndpoint = 'down';
    cfg.chatModel = 'm';
    cfg.streaming = true;
    cfg.toolmode = 'native';
    cfg.failover = true;
    cfg.maxiters = 2;
    cfg.selfcritique = false;
    cfg.autocontext = false;
    let switched = false;
    try {
      const res = await Agent.chat([{ role: 'user', content: 'salut' }], cfg, {
        onStatus: (s) => { if (/Bascule/.test(s)) switched = true; },
        onDelta: () => {},
        onToolStart: () => {},
        onToolResult: () => {}
      }, { signal: new AbortController().signal });
      assert.strictEqual(res.content, 'ok');
      assert.strictEqual(res.endpoint.id, 'up');
      assert.strictEqual(switched, true);
    } finally {
      globalThis.fetch = realFetch;
      A.Workspace = realWS;
    }
  });

  await test('agent : arguments d’outil déjà parsés acceptés', async () => {
    const realWS = A.Workspace;
    const realFetch = globalThis.fetch;
    const writes = [];
    A.Workspace = fakeWorkspace({
      writeText: async (p, t) => { writes.push({ path: p, text: t }); }
    });
    let calls = 0;
    globalThis.fetch = async () => {
      calls++;
      if (calls === 1) {
        return new Response(JSON.stringify({
          choices: [{
            message: {
              content: '',
              tool_calls: [{ id: 'call_obj', type: 'function', function: { name: 'write_file', arguments: { path: 'x.txt', content: 'ok' } } }]
            },
            finish_reason: 'tool_calls'
          }]
        }), { status: 200 });
      }
      return new Response(JSON.stringify({ choices: [{ message: { content: 'fini' }, finish_reason: 'stop' }] }), { status: 200 });
    };
    try {
      const res = await Agent.chat([{ role: 'user', content: 'écris x.txt' }], agentCfg({ streaming: false }), {}, { signal: new AbortController().signal });
      assert.strictEqual(res.content, 'fini');
      assert.strictEqual(writes.length, 1);
      assert.strictEqual(writes[0].path, 'x.txt');
      assert.strictEqual(writes[0].text, 'ok');
    } finally {
      globalThis.fetch = realFetch;
      A.Workspace = realWS;
    }
  });

  await test('agent : réessaie un 503 transitoire', async () => {
    const realWS = A.Workspace;
    const realFetch = globalThis.fetch;
    A.Workspace = fakeWorkspace();
    let calls = 0;
    globalThis.fetch = async () => {
      calls++;
      if (calls === 1) return new Response('surchargé', { status: 503 });
      return new Response(JSON.stringify({ choices: [{ message: { content: 'ok' }, finish_reason: 'stop' }] }), { status: 200 });
    };
    try {
      const res = await Agent.chat([{ role: 'user', content: 'salut' }], agentCfg({ streaming: false, maxiters: 2 }), {}, { signal: new AbortController().signal });
      assert.strictEqual(res.content, 'ok');
      assert.strictEqual(calls, 2);
    } finally {
      globalThis.fetch = realFetch;
      A.Workspace = realWS;
    }
  });

  await test('agent : flux lent mais régulier non coupé (inactivité)', async () => {
    const realWS = A.Workspace;
    const realFetch = globalThis.fetch;
    A.Workspace = fakeWorkspace();
    const parts = ['un ', 'deux ', 'trois ', 'quatre ', 'cinq ', 'six ', 'sept ', 'huit'];
    const enc = new TextEncoder();
    let i = 0;
    globalThis.fetch = async (url, opts) => {
      const body = new ReadableStream({
        start(controller) {
          if (opts && opts.signal) {
            opts.signal.addEventListener('abort', () => {
              try { controller.error(new DOMException('Aborted', 'AbortError')); } catch (e) { /* déjà fermé */ }
            }, { once: true });
          }
        },
        async pull(controller) {
          if (i >= parts.length) { controller.close(); return; }
          await new Promise((r) => setTimeout(r, 300));
          controller.enqueue(enc.encode('data: ' + JSON.stringify({ choices: [{ delta: { content: parts[i] }, finish_reason: null }] }) + '\n\n'));
          i++;
        }
      });
      return new Response(body, { status: 200, headers: { 'Content-Type': 'text/event-stream' } });
    };
    try {
      const res = await Agent.chat([{ role: 'user', content: 'salut' }], agentCfg({ timeout: 1000, maxiters: 2 }), {}, { signal: new AbortController().signal });
      assert.strictEqual(res.content, parts.join(''));
    } finally {
      globalThis.fetch = realFetch;
      A.Workspace = realWS;
    }
  });

  await test('agent : flux bloqué coupé par l’inactivité (TIMEOUT)', async () => {
    const realWS = A.Workspace;
    const realFetch = globalThis.fetch;
    A.Workspace = fakeWorkspace();
    const enc = new TextEncoder();
    globalThis.fetch = async () => {
      const body = new ReadableStream({
        start(controller) {
          controller.enqueue(enc.encode('data: ' + JSON.stringify({ choices: [{ delta: { content: 'début' }, finish_reason: null }] }) + '\n\n'));
        },
        pull() {
          return new Promise(() => { /* ne rend jamais la main */ });
        }
      });
      return new Response(body, { status: 200, headers: { 'Content-Type': 'text/event-stream' } });
    };
    const started = Date.now();
    let error = null;
    try {
      await Agent.chat([{ role: 'user', content: 'salut' }], agentCfg({ timeout: 400, maxiters: 2 }), {}, { signal: new AbortController().signal });
    } catch (e) {
      error = e;
    } finally {
      globalThis.fetch = realFetch;
      A.Workspace = realWS;
    }
    assert.ok(error, 'un flux bloqué doit lever une erreur');
    assert.match(error.message, /aucune donnée|Flux interrompu|Délai/i);
    assert.ok(Date.now() - started < 4000, 'la coupure doit être rapide');
  });

  await test('agent natif : boucle d’outils identiques interrompue', async () => {
    const realWS = A.Workspace;
    const realFetch = globalThis.fetch;
    A.Workspace = fakeWorkspace();
    let calls = 0;
    globalThis.fetch = async () => {
      calls++;
      const sse = 'data: ' + JSON.stringify({ choices: [{ delta: { tool_calls: [{ index: 0, id: 'call_rep', type: 'function', function: { name: 'list_files', arguments: '{}' } }] }, finish_reason: 'tool_calls' }] }) + '\n\ndata: [DONE]\n\n';
      return new Response(sse, { status: 200 });
    };
    try {
      const res = await Agent.chat([{ role: 'user', content: 'liste' }], agentCfg({ maxiters: 6 }), {}, { signal: new AbortController().signal });
      assert.strictEqual(calls, 3);
      assert.strictEqual(res.trace.length, 2);
      assert.match(res.content, /répète|Boucle/);
    } finally {
      globalThis.fetch = realFetch;
      A.Workspace = realWS;
    }
  });

  await test('agent : historique long garde début et fin, prompt daté', async () => {
    const realWS = A.Workspace;
    const realFetch = globalThis.fetch;
    A.Workspace = fakeWorkspace();
    let captured = null;
    globalThis.fetch = async (url, opts) => {
      captured = JSON.parse(opts.body);
      return new Response(JSON.stringify({ choices: [{ message: { content: 'ok' }, finish_reason: 'stop' }] }), { status: 200 });
    };
    try {
      const long = 'DEBUT' + 'x'.repeat(6000) + 'FIN';
      const res = await Agent.chat([{ role: 'user', content: long }], agentCfg({
        streaming: false,
        contextwindow: 512,
        historyturns: 4
      }), {}, { signal: new AbortController().signal });
      assert.strictEqual(res.content, 'ok');
      assert.ok(captured, 'requête capturée');
      const system = captured.messages.find((m) => m.role === 'system');
      assert.ok(system && /\d{4}-\d{2}-\d{2}/.test(system.content), 'prompt daté');
      const user = captured.messages.filter((m) => m.role === 'user').pop();
      assert.ok(user, 'message utilisateur présent');
      assert.ok(user.content.indexOf('DEBUT') !== -1, 'début conservé');
      assert.ok(user.content.indexOf('FIN') !== -1, 'fin conservée');
    } finally {
      globalThis.fetch = realFetch;
      A.Workspace = realWS;
    }
  });

  await test('agent : erreurs HTTP traduites en clair', () => {
    const mk = (status) => {
      const e = new Error('corps ' + status);
      e.name = 'HttpError';
      e.status = status;
      return e;
    };
    assert.match(A.friendlyError(mk(401)), /[Cc]lé API/);
    assert.match(A.friendlyError(mk(404)), /introuvable/i);
    assert.match(A.friendlyError(mk(429)), /surcharg/i);
    assert.match(A.friendlyError(mk(500)), /serveur/i);
  });

  await test('plugins : todo-scan et digest local', async () => {
    const realWS = A.Workspace;
    A.Workspace = fakeWorkspace({
      files: async () => [{ path: 'a.txt', dir: false, size: 40, mtime: 1 }],
      readText: async () => 'ligne\n// TODO: corriger ceci\nFIXME autre chose'
    });
    A.Plugins.init();
    try {
      const res = await A.Plugins.run('todo-scan', {
        workspace: A.Workspace,
        cfg: { extensions: 'txt' },
        onStatus: () => {}
      });
      assert.strictEqual(res.items.length, 2);
      assert.strictEqual(res.items[0].tag, 'TODO');
      const digest = await A.Plugins.run('daily-digest', {
        workspace: A.Workspace,
        cfg: { extensions: 'txt' },
        onStatus: () => {}
      });
      assert.ok(digest.text.indexOf('Fichiers : 1') !== -1);
    } finally {
      A.Workspace = realWS;
    }
  });

  await test('plugins : activation persistante, refus et discussion', async () => {
    const realWS = A.Workspace;
    A.Workspace = fakeWorkspace({
      files: async () => [{ path: 'a.txt', dir: false, size: 20, mtime: 1 }],
      readText: async () => 'rien à signaler'
    });
    A.Store.del('plugins');
    A.Plugins.init();
    try {
      assert.deepStrictEqual(A.Plugins.list().map((p) => p.id), ['todo-scan', 'daily-digest']);
      assert.ok(A.Plugins.list().every((p) => p.enabled));

      assert.strictEqual(A.Plugins.toggle('todo-scan'), false);
      assert.strictEqual(A.Plugins.isEnabled('todo-scan'), false);
      assert.strictEqual(A.Store.get('plugins').enabled['todo-scan'], false);

      let refused = false;
      try {
        await A.Plugins.run('todo-scan', { workspace: A.Workspace, cfg: A.loadConfig() });
      } catch (e) { refused = /désactivé/.test(e.message); }
      assert.ok(refused, 'un plugin désactivé doit être refusé');

      let unknown = false;
      try {
        await A.Plugins.run('inconnu', {});
      } catch (e) { unknown = /inconnu/i.test(e.message); }
      assert.ok(unknown, 'un plugin inconnu doit être refusé');

      A.Plugins.init();
      assert.strictEqual(A.Plugins.isEnabled('todo-scan'), false, 'l’état doit survivre à init');

      const digest = await A.Plugins.run('daily-digest', {
        workspace: A.Workspace,
        cfg: A.loadConfig(),
        onStatus: () => {},
        digest: async () => 'RÉSUMÉ PAR LE SERVEUR'
      });
      assert.strictEqual(digest.text, 'RÉSUMÉ PAR LE SERVEUR');

      A.Plugins.setEnabled('todo-scan', true);
      assert.ok(A.Plugins.isEnabled('todo-scan'));
    } finally {
      A.Workspace = realWS;
      A.Store.del('plugins');
      A.Plugins.init();
    }
  });

  console.log('\n' + passed + ' test(s) ok, ' + failed + ' échec(s)');
  process.exit(failed ? 1 : 0);
})();
