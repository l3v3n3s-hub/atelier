/* Atelier — plugins clients : registre, activation persistante, exécution. */
(function (root) {
  'use strict';

  const A = root.Atelier = root.Atelier || {};

  const TODO_RE = /\b(TODO|FIXME|XXX|HACK)\b[:\s-]*(.{0,140})/gi;

  const PLUGINS = [
    {
      id: 'todo-scan',
      name: 'todo-scan',
      version: '1.0.0',
      description: 'Relève les TODO, FIXME, XXX et HACK dans les fichiers texte de l’espace.',
      async run(ctx) {
        const ws = ctx.workspace;
        const files = await ws.files();
        const exts = A.parseExtensions(ctx.cfg.extensions);
        const scannable = files.filter((f) => A.isTextPath(f.path, exts) && (f.size || 0) <= 500000);
        const items = [];
        let scanned = 0;
        for (let i = 0; i < scannable.length; i++) {
          if (ctx.signal && ctx.signal.aborted) throw A.abortError();
          const file = scannable[i];
          ctx.onStatus('todo-scan ' + (i + 1) + '/' + scannable.length);
          let text = '';
          try { text = await ws.readText(file.path, { max: 500000 }); } catch (e) { continue; }
          scanned++;
          const lines = text.split('\n');
          for (let ln = 0; ln < lines.length; ln++) {
            TODO_RE.lastIndex = 0;
            let m;
            while ((m = TODO_RE.exec(lines[ln])) !== null) {
              items.push({ path: file.path, line: ln + 1, tag: m[1].toUpperCase(), text: m[2].trim() });
              if (items.length >= 300) break;
            }
            if (items.length >= 300) break;
          }
          if (items.length >= 300) break;
        }
        const byTag = {};
        for (const it of items) byTag[it.tag] = (byTag[it.tag] || 0) + 1;
        return {
          title: 'Analyse des TODO',
          text: items.length
            ? items.length + ' marqueur(s) dans ' + scanned + ' fichier(s) — ' +
              Object.keys(byTag).map((k) => k + ' : ' + byTag[k]).join(', ')
            : 'Aucun TODO/FIXME dans ' + scanned + ' fichier(s) texte.',
          items: items
        };
      }
    },
    {
      id: 'daily-digest',
      name: 'daily-digest',
      version: '1.0.0',
      description: 'Digest de l’état du projet : volume, types, index, tâches. Résumé par le serveur d’appoint si configuré.',
      async run(ctx) {
        const ws = ctx.workspace;
        const files = await ws.files();
        const total = files.reduce((n, f) => n + (f.size || 0), 0);
        const byExt = {};
        for (const f of files) {
          const e = A.extOf(f.path) || 'sans-extension';
          byExt[e] = (byExt[e] || 0) + 1;
        }
        const tasks = A.Tasks.summary();
        const index = A.Indexer.stats();
        const topExt = Object.keys(byExt).sort((a, b) => byExt[b] - byExt[a]).slice(0, 5)
          .map((e) => e + ' : ' + byExt[e]).join(', ');
        const facts = [
          'Espace : ' + ws.displayName() + ' (' + ws.label() + ')',
          'Fichiers : ' + files.length + ' — ' + A.formatBytes(total),
          'Types : ' + (topExt || 'aucun'),
          'Index : ' + index.chunks + ' passage(s), ' + index.vectors + ' vecteur(s), ' + (index.updated ? A.timeAgo(index.updated) : 'jamais construit'),
          'Tâches : ' + tasks.total + ' — à faire ' + tasks.todo + ', en cours ' + tasks.doing + ', bloquées ' + tasks.blocked + ', faites ' + tasks.done
        ];
        let text = '';
        if (typeof ctx.digest === 'function') {
          try {
            ctx.onStatus('Rédaction du digest');
            text = await ctx.digest(facts.join('\n'));
          } catch (e) { text = ''; }
        }
        if (!text) text = facts.join('\n');
        return { title: 'Digest du projet', text: text };
      }
    }
  ];

  const Plugins = {
    state: { enabled: {} },

    init() {
      const saved = A.Store.get('plugins', null);
      this.state = { enabled: {} };
      for (const p of PLUGINS) this.state.enabled[p.id] = true;
      if (saved && saved.enabled && typeof saved.enabled === 'object') {
        for (const id of Object.keys(saved.enabled)) this.state.enabled[id] = !!saved.enabled[id];
      }
      return this;
    },

    list() {
      return PLUGINS.map((p) => Object.assign({}, p, { enabled: this.isEnabled(p.id) }));
    },

    isEnabled(id) {
      return !!this.state.enabled[id];
    },

    setEnabled(id, on) {
      this.state.enabled[id] = !!on;
      A.Store.set('plugins', this.state);
    },

    toggle(id) {
      const next = !this.isEnabled(id);
      this.setEnabled(id, next);
      return next;
    },

    async run(id, ctx) {
      const plugin = PLUGINS.find((p) => p.id === id);
      if (!plugin) throw new Error('Plugin inconnu : ' + id);
      if (!this.isEnabled(id)) throw new Error('Plugin désactivé : ' + id);
      return plugin.run(ctx || {});
    }
  };

  A.Plugins = Plugins;
  if (typeof module === 'object' && module.exports) module.exports = Plugins;
})(typeof globalThis !== 'undefined' ? globalThis : this);
