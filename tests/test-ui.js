#!/usr/bin/env node
'use strict';

const fs = require('fs');
const path = require('path');
const assert = require('assert');
const { JSDOM } = require('jsdom');

const ROOT = path.join(__dirname, '..');
const html = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
const scripts = ['core.js', 'tasks.js', 'workspace.js', 'indexer.js', 'agent.js', 'plugins.js', 'ui.js'];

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
    console.error('     ' + (e && e.stack ? e.stack.split('\n').slice(0, 5).join('\n     ') : e));
  }
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function waitFor(fn, label, timeout) {
  const limit = timeout || 10000;
  const start = Date.now();
  let last = null;
  while (Date.now() - start < limit) {
    try {
      const value = await fn();
      if (value) return value;
    } catch (e) { last = e; }
    await sleep(20);
  }
  throw new Error('Délai dépassé : ' + (label || 'condition') + (last ? ' — ' + last.message : ''));
}

function streamResponse(text) {
  const bytes = new TextEncoder().encode(text);
  let sent = false;
  return {
    ok: true,
    status: 200,
    headers: { get: () => 'text/event-stream' },
    body: {
      getReader() {
        return {
          read: async () => {
            if (sent) return { done: true, value: undefined };
            sent = true;
            return { done: false, value: bytes };
          },
          cancel: async () => {}
        };
      }
    },
    text: async () => text,
    json: async () => JSON.parse(text)
  };
}

function boot() {
  const dom = new JSDOM(html, {
    url: 'http://127.0.0.1:8788/',
    runScripts: 'outside-only',
    pretendToBeVisual: true
  });
  const w = dom.window;
  const errors = [];
  w.addEventListener('error', (e) => errors.push(e.error || e.message));
  w.confirm = () => true;
  w.alert = () => {};
  w.TextEncoder = global.TextEncoder;
  w.TextDecoder = global.TextDecoder;
  w.fetch = async () => { throw new TypeError('offline (test)'); };
  for (const name of scripts) {
    w.eval(fs.readFileSync(path.join(ROOT, 'js', name), 'utf8'));
  }
  w.document.dispatchEvent(new w.Event('DOMContentLoaded'));
  return { dom, w, errors };
}

(async () => {
  const { dom, w, errors } = boot();
  const doc = w.document;
  const A = w.Atelier;
  const $ = (id) => doc.getElementById(id);

  const booted = await A.ready;
  assert.strictEqual(booted, true, 'le démarrage doit réussir');

  await test('démarrage : démo chargée, 3 fichiers, bannière visible', () => {
    assert.strictEqual(A.Workspace.mode, 'demo');
    assert.strictEqual(A.Workspace.displayName(), 'sandbox-game');
    assert.strictEqual($('folder-info').textContent, 'sandbox-game');
    assert.strictEqual($('ws-mode').textContent, 'Démo');
    assert.ok($('files-list').querySelectorAll('.f').length >= 3);
    assert.notStrictEqual($('mobile-banner').style.display, 'none');
    assert.ok(A.app && typeof A.app.state === 'function');
  });

  await test('accessibilité : log, statut, panneaux et modales annotés', () => {
    assert.strictEqual($('messages').getAttribute('role'), 'log');
    const status = $('statusmsg');
    assert.strictEqual(status.getAttribute('aria-live'), 'polite');
    assert.ok($('composer').contains(status), 'statut dans le composer');
    const close = doc.querySelector('.panel .panel-close');
    assert.ok(close && close.getAttribute('aria-label'), 'fermeture nommée');
    const write = $('write-modal');
    assert.strictEqual(write.getAttribute('role'), 'dialog');
    assert.strictEqual(write.getAttribute('aria-modal'), 'true');
    const send = $('btn-send');
    assert.ok(send && send.getAttribute('aria-label'), 'bouton envoyer nommé');
    assert.ok($('btn-jump-bottom'), 'bouton aller en bas');
  });

  await test('dock : aria-expanded suit l’ouverture des panneaux', () => {
    const btn = doc.querySelector('.dock-btn[data-panel="files"]');
    assert.strictEqual(btn.getAttribute('aria-expanded'), 'false');
    A.app.openPanel('files');
    assert.strictEqual(btn.getAttribute('aria-expanded'), 'true');
    assert.strictEqual(doc.querySelector('.panel[data-panel="files"]').getAttribute('aria-hidden'), 'false');
    A.ui.closeAllPanels();
    assert.strictEqual(btn.getAttribute('aria-expanded'), 'false');
  });

  await test('tâches : ajout par le formulaire, résumé et anneau', () => {
    $('task-title-input').value = 'Vérifier le câblage';
    $('task-desc-input').value = 'test UI';
    $('btn-add-task').click();
    assert.strictEqual(A.app.state().tasks.total, 1);
    assert.ok($('tasks-list').textContent.indexOf('Vérifier le câblage') !== -1);
    assert.ok($('tasks-summary').textContent.indexOf('1 tâche') !== -1);
    const box = $('tasks-list').querySelector('input[type="checkbox"]');
    assert.ok(box);
    box.click();
    assert.strictEqual(A.app.state().tasks.done, 1);
    const ring = $('tasks-ring');
    assert.ok(ring.style.getPropertyValue('--pct') !== '');
  });

  await test('réglages : modèle de chat persisté et YOLO basculé par le bouton', () => {
    const field = $('cfg-chatmodel');
    field.value = 'modele-test';
    field.dispatchEvent(new w.Event('input', { bubbles: true }));
    assert.strictEqual(A.app.cfg.chatModel, 'modele-test');
    assert.strictEqual(A.loadConfig().chatModel, 'modele-test');
    const before = A.app.cfg.yolo;
    $('btn-yolo').click();
    assert.strictEqual(A.app.cfg.yolo, !before);
    assert.strictEqual($('cfg-yolo').checked, A.app.cfg.yolo);
    $('btn-yolo').click();
    field.value = '';
    field.dispatchEvent(new w.Event('input', { bubbles: true }));
  });

  await test('fichiers : clic sur une ligne ouvre l’aperçu du code', async () => {
    const row = Array.from($('files-list').querySelectorAll('.f'))
      .find((r) => r.textContent.indexOf('sandbox-game/index.html') !== -1);
    assert.ok(row, 'ligne index.html présente');
    row.click();
    await waitFor(() => {
      const card = $('files-preview-card');
      const content = $('files-preview-content');
      return card.style.display !== 'none' && content.textContent.indexOf('<canvas') !== -1;
    }, 'aperçu du fichier');
    assert.strictEqual($('files-preview-path').textContent, 'sandbox-game/index.html');
  });

  await test('aperçu : CSS et JS sont intégrés dans l’iframe sandbox', async () => {
    A.app.openPanel('preview');
    await A.app.loadPreview('sandbox-game/index.html');
    const iframe = await waitFor(() => $('preview-canvas').querySelector('iframe'), 'iframe');
    const srcdoc = iframe.getAttribute('srcdoc') || '';
    assert.ok(srcdoc.length > 1000);
    assert.ok(srcdoc.indexOf('<canvas id="game"') !== -1);
    assert.ok(srcdoc.indexOf('setInterval(step, 16)') !== -1);
    assert.ok(srcdoc.indexOf('src="game.js"') === -1);
    assert.ok(srcdoc.indexOf('href="style.css"') === -1);
    assert.strictEqual(iframe.getAttribute('sandbox'), 'allow-scripts allow-forms allow-modals allow-popups');
    assert.ok(srcdoc.indexOf('paddle') !== -1);
  });

  await test('index : le bouton Indexer remplit l’index et la recherche répond', async () => {
    $('btn-index-inc').click();
    await waitFor(() => A.app.state().index.chunks > 0, 'indexation');
    await waitFor(() => Number($('stat-chunks').textContent) > 0, 'statistiques');
    const results = await A.Indexer.search('canvas brique', A.app.cfg, {});
    assert.ok(results.length >= 1);
    assert.ok(results[0].text.length > 0);
  });

  await test('plugins : todo-scan voit un TODO réel et l’affiche', async () => {
    const gamePath = 'sandbox-game/game.js';
    const original = await A.Workspace.readText(gamePath);
    await A.Workspace.writeText(gamePath, original + '\n// TODO: vérifier le câblage\n');
    A.app.openPanel('plugins');
    const btn = await waitFor(() => doc.querySelector('[data-plugin-run="todo-scan"]'), 'bouton plugin');
    btn.click();
    await waitFor(() => {
      const out = $('plugin-out-todo-scan');
      return out && out.querySelectorAll('.f').length >= 1;
    }, 'sortie du plugin');
    assert.ok($('plugin-out-todo-scan').textContent.indexOf('TODO') !== -1);
  });

  await test('chat sans modèle : l’erreur est affichée, pas de blocage', async () => {
    const suggestion = doc.querySelector('#suggestions button');
    assert.ok(suggestion, 'suggestions présentes');
    suggestion.click();
    await waitFor(() => {
      const msgs = $('messages').querySelectorAll('.msg.assistant');
      return msgs.length && /Échec|Aucun modèle/.test(msgs[msgs.length - 1].textContent);
    }, 'message d’erreur du chat');
    assert.strictEqual($('btn-stop').style.display, 'none');
    assert.ok(A.app.cfg.chatModel === '');
  });

  await test('chat avec outil : la modale de confirmation applique l’écriture', async () => {
    const modelField = $('cfg-chatmodel');
    modelField.value = 'modele-test';
    modelField.dispatchEvent(new w.Event('input', { bubbles: true }));
    let calls = 0;
    const sse = (obj) => 'data: ' + JSON.stringify(obj) + '\n\ndata: [DONE]\n\n';
    w.fetch = async () => {
      calls++;
      if (calls === 1) {
        const toolCall = {
          index: 0,
          id: 'call_ui',
          type: 'function',
          function: {
            name: 'write_file',
            arguments: JSON.stringify({ path: 'sandbox-game/agent.txt', content: 'écrit par le test' })
          }
        };
        return streamResponse(sse({ choices: [{ delta: { tool_calls: [toolCall] }, finish_reason: 'tool_calls' }] }));
      }
      return streamResponse(sse({ choices: [{ delta: { content: 'fait' }, finish_reason: 'stop' }] }));
    };
    $('input-box').value = 'crée sandbox-game/agent.txt';
    $('btn-send').click();
    await waitFor(() => $('write-modal').classList.contains('open'), 'modale d’écriture');
    assert.strictEqual($('modal-path').textContent, 'sandbox-game/agent.txt');
    assert.ok($('modal-diff').textContent.indexOf('écrit par le test') !== -1);
    $('btn-write-confirm').click();
    await waitFor(() => A.Workspace.exists('sandbox-game/agent.txt'), 'écriture du fichier');
    await waitFor(() => !$('write-modal').classList.contains('open'), 'fermeture de la modale');
    assert.strictEqual(await A.Workspace.readText('sandbox-game/agent.txt'), 'écrit par le test');
    const assistants = $('messages').querySelectorAll('.msg.assistant');
    assert.ok(assistants.length >= 1);
    assert.ok(/fait/.test(assistants[assistants.length - 1].textContent));
    assert.strictEqual(calls, 2);
    assert.ok(doc.querySelector('.action-chip'));
    modelField.value = '';
    modelField.dispatchEvent(new w.Event('input', { bubbles: true }));
  });

  await test('fichiers : édition et enregistrement dans l’espace', async () => {
    const row = Array.from($('files-list').querySelectorAll('.f'))
      .find((r) => r.textContent.indexOf('sandbox-game/index.html') !== -1);
    assert.ok(row, 'ligne index.html');
    row.click();
    await waitFor(() => $('files-preview-path').textContent === 'sandbox-game/index.html', 'aperçu');
    const toggle = $('files-edit-toggle');
    toggle.checked = true;
    toggle.dispatchEvent(new w.Event('change', { bubbles: true }));
    await waitFor(() => $('files-edit-content').style.display !== 'none', 'éditeur');
    const next = '<!doctype html>\n<title>Édité par le test</title>';
    $('files-edit-content').value = next;
    $('btn-files-edit-save').click();
    await waitFor(async () => (await A.Workspace.readText('sandbox-game/index.html')) === next, 'écriture');
    await waitFor(() => $('files-preview-content').textContent.indexOf('Édité par le test') !== -1, 'aperçu mis à jour');
    assert.strictEqual(toggle.checked, false);
  });

  await test('mémoire : édition et persistance', async () => {
    $('btn-edit-memory').click();
    await waitFor(() => $('project-memory').readOnly === false, 'mode édition');
    $('project-memory').value = 'Mémoire de test atelier';
    $('btn-edit-memory').click();
    await waitFor(() => A.Store.get('memory') === 'Mémoire de test atelier', 'mémoire enregistrée');
    assert.strictEqual($('project-memory').readOnly, true);
    assert.strictEqual($('btn-edit-memory').textContent, 'Modifier');
  });

  await test('archive : sauvegarde, recherche et purge', async () => {
    $('btn-new-conv').click();
    await waitFor(() => $('messages').querySelectorAll('.msg').length === 0, 'transcript vidé');
    await waitFor(async () => {
      const archive = await A.Idb.get('archive');
      return Array.isArray(archive) && archive.length >= 1;
    }, 'conversation archivée');
    $('btn-archive-test').click();
    await waitFor(() => $('archive-results') && $('archive-results').style.display !== 'none', 'résultats');
    assert.ok($('archive-results').querySelectorAll('.f').length >= 1);
    const search = $('archive-search');
    search.value = 'zzz-introuvable';
    search.dispatchEvent(new w.KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    await waitFor(() => $('archive-results').style.display === 'none', 'recherche vide');
    search.value = '';
    search.dispatchEvent(new w.KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    await waitFor(() => $('archive-results').style.display !== 'none', 'résultats rétablis');
    $('btn-archive-clear').click();
    await waitFor(() => $('archive-results').style.display === 'none', 'archive vidée');
    const archive = await A.Idb.get('archive');
    assert.ok(!archive || archive.length === 0);
  });

  await test('réseau : scan, hôte trouvé et ajout d’endpoint', async () => {
    let probes = 0;
    w.fetch = async (url) => {
      probes++;
      if (String(url) === 'http://127.0.0.1:9/v1/models') {
        return { ok: true, status: 200, json: async () => ({ data: [{ id: 'scan-modele' }] }) };
      }
      throw new TypeError('offline (test)');
    };
    try {
      const base = $('cfg-scanbase');
      base.value = '127.0.0';
      base.dispatchEvent(new w.Event('input', { bubbles: true }));
      const port = $('cfg-scanport');
      port.value = '9';
      port.dispatchEvent(new w.Event('input', { bubbles: true }));
      port.dispatchEvent(new w.Event('change', { bubbles: true }));
      const timeout = $('cfg-scantimeout');
      timeout.value = '100';
      timeout.dispatchEvent(new w.Event('input', { bubbles: true }));
      timeout.dispatchEvent(new w.Event('change', { bubbles: true }));
      $('btn-scan').click();
      await waitFor(() => $('scan-results').textContent.indexOf('127.0.0.1:9') !== -1, 'hôte détecté', 30000);
      await waitFor(() => /Scan terminé/.test($('statusmsg').textContent), 'scan terminé', 30000);
      assert.ok(probes > 200);
      const use = $('scan-results').querySelector('button[data-scan-ip]');
      assert.ok(use, 'bouton Utiliser');
      use.click();
      await waitFor(() => A.app.cfg.endpoints.some((e) => e.baseUrl === 'http://127.0.0.1:9/v1'), 'endpoint ajouté');
      const ep = A.app.cfg.endpoints.find((e) => e.baseUrl === 'http://127.0.0.1:9/v1');
      assert.strictEqual(A.app.cfg.activeEndpoint, ep.id);
    } finally {
      w.fetch = async () => { throw new TypeError('offline (test)'); };
    }
  });

  await test('configuration : export, import et réinitialisation', async () => {
    const realDownload = A.downloadBlob;
    let captured = null;
    A.downloadBlob = (name, blob) => { captured = { name: name, blob: blob }; };
    try {
      $('btn-export-config').click();
      assert.ok(captured, 'export déclenché');
      assert.ok(/^atelier-config-.*\.json$/.test(captured.name));
      const payload = JSON.parse(await captured.blob.text());
      assert.strictEqual(payload.app, 'atelier');
      assert.strictEqual(payload.version, 1);
      assert.ok(payload.config && Array.isArray(payload.config.endpoints));
      assert.ok(payload.plugins && payload.plugins.enabled);
      assert.strictEqual(payload.memory, 'Mémoire de test atelier');

      payload.config.chatModel = 'modele-importe';
      payload.config.temp = 0.66;
      payload.config.endpoints = [{ id: 'ep-import', name: 'Import', baseUrl: 'http://127.0.0.1:9999/v1', apiKey: '' }];
      payload.config.activeEndpoint = 'ep-import';
      const file = new w.File([JSON.stringify(payload)], 'config.json', { type: 'application/json' });
      const input = $('input-import-config');
      Object.defineProperty(input, 'files', { configurable: true, value: [file] });
      input.dispatchEvent(new w.Event('change', { bubbles: true }));
      await waitFor(() => A.loadConfig().chatModel === 'modele-importe', 'import config');
      assert.strictEqual(A.loadConfig().temp, 0.66);
      assert.strictEqual(A.app.cfg.endpoints[0].baseUrl, 'http://127.0.0.1:9999/v1');
      assert.strictEqual(A.app.cfg.activeEndpoint, 'ep-import');

      $('btn-reset-config').click();
      await waitFor(() => A.loadConfig().chatModel === '' && A.app.cfg.temp === 0.2, 'réinitialisation');
      assert.strictEqual(A.Store.get('memory', ''), '');
      assert.ok(A.Plugins.list().every((p) => p.enabled), 'plugins réactivés après reset');
    } finally {
      A.downloadBlob = realDownload;
    }
  });

  await test('aucune erreur JS non capturée pendant le smoke test', () => {
    if (errors.length) {
      throw new Error(errors.map((e) => (e && e.stack) || e).join('\n'));
    }
  });

  console.log('\n' + passed + ' test(s) ok, ' + failed + ' échec(s)');
  dom.window.close();
  process.exit(failed ? 1 : 0);
})().catch((e) => {
  console.error('ERREUR FATALE', e);
  process.exit(2);
});
