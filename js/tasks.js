/* Atelier — plan de travail : modèle, persistance, transitions. */
(function (root) {
  'use strict';

  const A = root.Atelier = root.Atelier || {};
  const STATUSES = ['todo', 'doing', 'done'];

  function normalize(task) {
    const t = Object.assign({}, task);
    t.id = String(t.id || A.uid('t'));
    t.title = String(t.title || 'Tâche sans titre');
    t.desc = String(t.desc || '');
    t.prereqs = Array.isArray(t.prereqs) ? t.prereqs.map(String) : [];
    t.status = STATUSES.indexOf(t.status) === -1 ? 'todo' : t.status;
    t.createdAt = Number(t.createdAt) || Date.now();
    return t;
  }

  const Tasks = {
    items: [],
    listeners: new Set(),

    init() {
      const saved = A.Store.get('tasks', []);
      this.items = (Array.isArray(saved) ? saved : []).map(normalize);
      return this;
    },

    persist() {
      A.Store.set('tasks', this.items);
      for (const fn of this.listeners) {
        try { fn(this.items); } catch (e) { /* un listener ne casse pas le modèle */ }
      }
    },

    onChange(fn) {
      this.listeners.add(fn);
      return () => this.listeners.delete(fn);
    },

    all() {
      return this.items.slice();
    },

    get(id) {
      return this.items.find((t) => t.id === String(id)) || null;
    },

    add(input) {
      const src = typeof input === 'string' ? { title: input } : (input || {});
      if (!String(src.title || '').trim()) throw new Error('Le titre de la tâche est vide');
      const task = normalize({
        id: src.id || A.uid('t'),
        title: String(src.title).trim(),
        desc: src.desc || src.description || '',
        prereqs: Array.isArray(src.prereqs) ? src.prereqs.map(String)
          : String(src.prereqs || '').split(',').map((s) => s.trim()).filter(Boolean),
        status: src.status || 'todo',
        createdAt: Date.now()
      });
      this.items.push(task);
      this.persist();
      return task;
    },

    remove(id) {
      const before = this.items.length;
      const task = this.get(id);
      if (!task) return false;
      this.items = this.items.filter((t) => t.id !== task.id);
      for (const t of this.items) t.prereqs = t.prereqs.filter((p) => p !== task.id);
      this.persist();
      return this.items.length !== before;
    },

    setStatus(id, status) {
      const task = this.get(id);
      if (!task) return null;
      task.status = STATUSES.indexOf(status) === -1 ? 'todo' : status;
      this.persist();
      return task;
    },

    toggleDone(id) {
      const task = this.get(id);
      if (!task) return null;
      task.status = task.status === 'done' ? 'todo' : 'done';
      this.persist();
      return task;
    },

    isBlocked(task) {
      if (!task || !task.prereqs.length) return false;
      return task.prereqs.some((id) => {
        const p = this.get(id);
        return !p || p.status !== 'done';
      });
    },

    blockedBy(task) {
      return (task && task.prereqs || []).filter((id) => {
        const p = this.get(id);
        return !p || p.status !== 'done';
      });
    },

    summary() {
      const out = { total: this.items.length, todo: 0, doing: 0, blocked: 0, done: 0 };
      for (const t of this.items) {
        if (t.status === 'done') out.done++;
        else if (this.isBlocked(t)) out.blocked++;
        else if (t.status === 'doing') out.doing++;
        else out.todo++;
      }
      out.pct = out.total ? Math.round((out.done / out.total) * 100) : 0;
      return out;
    },

    seedDemo() {
      if (this.items.length) return this.items;
      const a = this.add({ id: 't_demo1', title: 'Corriger la boucle search_docs', status: 'done' });
      const b = this.add({ id: 't_demo2', title: 'Ajouter run_preview / run_js', status: 'doing', prereqs: [a.id] });
      this.add({ id: 't_demo3', title: 'Redessiner l\'interface (Atelier)', status: 'todo', prereqs: [b.id] });
      return this.items;
    },

    clear() {
      this.items = [];
      this.persist();
    }
  };

  A.Tasks = Tasks;
  if (typeof module === 'object' && module.exports) module.exports = Tasks;
})(typeof globalThis !== 'undefined' ? globalThis : this);
