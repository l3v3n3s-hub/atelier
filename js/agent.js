/* Atelier — agent : endpoints OpenAI-compatibles, streaming, outils natifs, ReAct. */
(function (root) {
  'use strict';

  const A = root.Atelier = root.Atelier || {};

  const TOOLS = [
    {
      name: 'list_files',
      description: 'Liste les fichiers et dossiers de l’espace de travail. Utilise un préfixe pour restreindre.',
      parameters: { type: 'object', properties: { path: { type: 'string', description: 'Préfixe de chemin, vide pour tout' } } }
    },
    {
      name: 'read_file',
      description: 'Lit le contenu texte d’un fichier de l’espace de travail.',
      parameters: { type: 'object', properties: { path: { type: 'string' } }, required: ['path'] }
    },
    {
      name: 'write_file',
      description: 'Écrit (ou crée) un fichier texte dans l’espace de travail. Remplace tout le contenu.',
      parameters: { type: 'object', properties: { path: { type: 'string' }, content: { type: 'string' } }, required: ['path', 'content'] }
    },
    {
      name: 'make_dir',
      description: 'Crée un dossier dans l’espace de travail.',
      parameters: { type: 'object', properties: { path: { type: 'string' } }, required: ['path'] }
    },
    {
      name: 'search_docs',
      description: 'Cherche des passages pertinents dans l’index documentaire local (BM25 + vecteurs).',
      parameters: { type: 'object', properties: { query: { type: 'string' } }, required: ['query'] }
    },
    {
      name: 'run_preview',
      description: 'Ouvre un fichier HTML dans le panneau Aperçu et l’exécute.',
      parameters: { type: 'object', properties: { path: { type: 'string' } }, required: ['path'] }
    },
    {
      name: 'list_tasks',
      description: 'Liste le plan de travail et l’état des tâches.',
      parameters: { type: 'object', properties: {} }
    },
    {
      name: 'add_task',
      description: 'Ajoute une tâche au plan de travail.',
      parameters: {
        type: 'object',
        properties: {
          title: { type: 'string' },
          description: { type: 'string' },
          prereqs: { type: 'array', items: { type: 'string' } }
        },
        required: ['title']
      }
    },
    {
      name: 'set_task_status',
      description: 'Change l’état d’une tâche : todo, doing ou done.',
      parameters: {
        type: 'object',
        properties: { id: { type: 'string' }, status: { type: 'string', enum: ['todo', 'doing', 'done'] } },
        required: ['id', 'status']
      }
    }
  ];

  function toolSchemas() {
    return TOOLS.map((t) => ({
      type: 'function',
      function: { name: t.name, description: t.description, parameters: t.parameters }
    }));
  }

  function httpError(status, body) {
    const e = new Error('HTTP ' + status + (body ? ' — ' + String(body).slice(0, 300) : ''));
    e.name = 'HttpError';
    e.status = status;
    e.body = body || '';
    return e;
  }

  const RETRYABLE_STATUS = new Set([408, 425, 429, 500, 502, 503, 504]);

  function timeoutError(message) {
    const e = new Error(message);
    e.code = 'TIMEOUT';
    return e;
  }

  function delay(ms, signal) {
    return new Promise((resolve, reject) => {
      if (signal && signal.aborted) { reject(A.abortError()); return; }
      const timer = setTimeout(() => { cleanup(); resolve(); }, ms);
      function cleanup() {
        clearTimeout(timer);
        if (signal) signal.removeEventListener('abort', onAbort);
      }
      function onAbort() { cleanup(); reject(A.abortError()); }
      if (signal) signal.addEventListener('abort', onAbort, { once: true });
    });
  }

  function readChunk(reader, timeout, external, ctrl) {
    return new Promise((resolve, reject) => {
      let settled = false;
      const timer = setTimeout(() => {
        if (settled) return;
        settled = true;
        cleanup();
        try { ctrl.abort(); } catch (e) { /* déjà annulé */ }
        reject(timeoutError('Flux interrompu : aucune donnée pendant ' + timeout + ' ms'));
      }, timeout);
      function onAbort() {
        if (settled) return;
        settled = true;
        cleanup();
        try { ctrl.abort(); } catch (e) { /* déjà annulé */ }
        reject(A.abortError());
      }
      function cleanup() {
        clearTimeout(timer);
        if (external) external.removeEventListener('abort', onAbort);
      }
      if (external) {
        if (external.aborted) { onAbort(); return; }
        external.addEventListener('abort', onAbort, { once: true });
      }
      reader.read().then((read) => {
        if (settled) { try { reader.cancel(); } catch (e) { /* déjà libéré */ } return; }
        settled = true;
        cleanup();
        resolve(read);
      }, (e) => {
        if (settled) return;
        settled = true;
        cleanup();
        reject(e);
      });
    });
  }

  function normalizeToolCalls(list) {
    if (!Array.isArray(list)) return [];
    const out = [];
    for (let i = 0; i < list.length; i++) {
      const tc = list[i];
      if (!tc || typeof tc !== 'object' || !tc.function || !tc.function.name) continue;
      let args = tc.function.arguments;
      if (args == null || args === '') args = '{}';
      else if (typeof args !== 'string') {
        try { args = JSON.stringify(args); } catch (e) { args = '{}'; }
      }
      out.push({
        id: tc.id || '',
        type: tc.type || 'function',
        function: { name: String(tc.function.name), arguments: args }
      });
    }
    return out;
  }

  function friendlyError(e) {
    if (!e) return 'Erreur inconnue';
    if (e.name === 'AbortError' || e.code === 'ABORTED') return 'Arrêté';
    if (e.code === 'TIMEOUT') return e.message;
    if (e.name === 'HttpError') {
      const status = Number(e.status) || 0;
      if (status === 401 || status === 403) {
        return 'Clé API refusée ou accès interdit (' + status + '). Vérifiez la clé du serveur.';
      }
      if (status === 404) {
        return 'URL ou modèle introuvable (404). Vérifiez l’URL de base et le nom du modèle.';
      }
      if (status === 429) {
        return 'Serveur surchargé (429). Patientez ou changez de serveur.';
      }
      if (status >= 500) {
        return 'Erreur du serveur (' + status + '). ' + e.message;
      }
      return e.message;
    }
    if (e instanceof TypeError || /fetch|network/i.test(e.message || '')) {
      return 'Serveur injoignable ou CORS refusé. Vérifiez l’URL, que le serveur écoute, et autorisez cette page dans sa configuration CORS.';
    }
    return e.message || String(e);
  }

  async function postChat(endpoint, body, opts) {
    const o = opts || {};
    const timeout = Math.max(1000, Number(o.timeout) || 60000);
    const external = o.signal;
    const ctrl = new AbortController();
    const streaming = !!o.stream;
    const attempts = o.retry === false ? 1 : 2;
    let timedOut = false;
    let timer = null;
    const arm = () => {
      if (timer) clearTimeout(timer);
      timer = setTimeout(() => { timedOut = true; ctrl.abort(); }, timeout);
    };
    const disarm = () => {
      if (timer) { clearTimeout(timer); timer = null; }
    };
    const onAbort = () => ctrl.abort();
    if (external) {
      if (external.aborted) throw A.abortError();
      external.addEventListener('abort', onAbort, { once: true });
    }
    try {
      let res = null;
      for (let attempt = 0; attempt < attempts; attempt++) {
        if (external && external.aborted) throw A.abortError();
        arm();
        try {
          res = await fetch(A.joinUrl(endpoint.baseUrl, 'chat/completions'), {
            method: 'POST',
            headers: A.Api.headers(endpoint),
            body: JSON.stringify(body),
            signal: ctrl.signal
          });
        } catch (e) {
          disarm();
          if (external && external.aborted) throw A.abortError();
          if (timedOut) throw timeoutError('Délai serveur dépassé (' + timeout + ' ms)');
          if (attempt + 1 < attempts && e && e.name === 'TypeError') {
            await delay(300 * Math.pow(2, attempt), external);
            continue;
          }
          throw e;
        }
        if (res.ok) break;
        let txt = '';
        try { txt = await res.text(); } catch (e) { /* corps illisible */ }
        if (attempt + 1 < attempts && RETRYABLE_STATUS.has(res.status)) {
          disarm();
          await delay(300 * Math.pow(2, attempt), external);
          res = null;
          continue;
        }
        throw httpError(res.status, txt);
      }
      if (!res) throw new Error('Réponse vide');
      const readJson = async () => {
        try {
          return await res.json();
        } catch (e) {
          if (external && external.aborted) throw A.abortError();
          if (timedOut) throw timeoutError('Délai serveur dépassé (' + timeout + ' ms)');
          throw e;
        }
      };
      if (!streaming) {
        const data = await readJson();
        const choice = data && data.choices && data.choices[0];
        const msg = choice && choice.message ? choice.message : {};
        return {
          content: typeof msg.content === 'string' ? msg.content : '',
          toolCalls: normalizeToolCalls(msg.tool_calls),
          finishReason: choice ? choice.finish_reason : null
        };
      }
      if (!res.body || typeof res.body.getReader !== 'function') {
        const data = await readJson();
        const choice = data && data.choices && data.choices[0];
        const msg = choice && choice.message ? choice.message : {};
        return {
          content: typeof msg.content === 'string' ? msg.content : '',
          toolCalls: normalizeToolCalls(msg.tool_calls),
          finishReason: choice ? choice.finish_reason : null
        };
      }
      disarm();
      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let buffer = '';
      let content = '';
      const calls = new Map();
      let finishReason = null;
      try {
        for (;;) {
          const read = await readChunk(reader, timeout, external, ctrl);
          if (read.done) break;
          if (external && external.aborted) throw A.abortError();
          buffer += decoder.decode(read.value, { stream: true });
          let nl;
          while ((nl = buffer.indexOf('\n')) !== -1) {
            let line = buffer.slice(0, nl).replace(/\r$/, '').trim();
            buffer = buffer.slice(nl + 1);
            if (!line || !/^data:/.test(line)) continue;
            const data = line.replace(/^data:\s*/, '');
            if (data === '[DONE]') continue;
            let obj;
            try { obj = JSON.parse(data); } catch (e) { continue; }
            const choice = obj.choices && obj.choices[0];
            if (!choice) continue;
            const delta = choice.delta || choice.message || {};
            if (typeof delta.content === 'string' && delta.content) {
              content += delta.content;
              if (o.onDelta) o.onDelta(delta.content);
            }
            if (Array.isArray(delta.tool_calls)) {
              for (const tc of delta.tool_calls) {
                const index = Number.isInteger(tc.index) ? tc.index : 0;
                let cur = calls.get(index);
                if (!cur) {
                  cur = { id: '', type: 'function', function: { name: '', arguments: '' } };
                  calls.set(index, cur);
                }
                if (tc.id) cur.id = tc.id;
                if (tc.type) cur.type = tc.type;
                if (tc.function) {
                  if (tc.function.name) cur.function.name += String(tc.function.name);
                  const chunkArgs = tc.function.arguments;
                  if (chunkArgs != null && chunkArgs !== '') {
                    cur.function.arguments += typeof chunkArgs === 'string' ? chunkArgs : JSON.stringify(chunkArgs);
                  }
                }
              }
            }
            if (choice.finish_reason) finishReason = choice.finish_reason;
          }
        }
      } catch (e) {
        if (external && external.aborted) throw A.abortError();
        if (timedOut) throw timeoutError('Flux interrompu : aucune donnée pendant ' + timeout + ' ms');
        throw e;
      }
      return {
        content: content,
        toolCalls: normalizeToolCalls(Array.from(calls.entries()).sort((a, b) => a[0] - b[0]).map((x) => x[1])),
        finishReason: finishReason
      };
    } finally {
      disarm();
      if (external) external.removeEventListener('abort', onAbort);
    }
  }

  async function simpleChat(cfg, messages, opts) {
    const o = opts || {};
    const endpoint = o.endpoint || activeEndpoint(cfg);
    if (!endpoint) throw new Error('Aucun serveur configuré');
    if (!o.model) throw new Error('Aucun modèle configuré');
    const data = await postChat(endpoint, {
      model: o.model,
      messages: messages,
      temperature: o.temp != null ? o.temp : cfg.temp,
      max_tokens: o.maxTokens || cfg.maxtokens
    }, { stream: false, signal: o.signal, timeout: o.timeout || cfg.timeout });
    return { content: data.content, endpoint: endpoint };
  }

  function activeEndpoint(cfg) {
    const list = cfg.endpoints || [];
    return list.find((e) => e.id === cfg.activeEndpoint) || list[0] || null;
  }

  function helperTarget(cfg) {
    const endpoints = cfg.endpoints || [];
    const ep = endpoints.find((e) => e.id === cfg.helperEndpoint) || activeEndpoint(cfg);
    const model = cfg.helpermodel || cfg.chatModel;
    return { endpoint: ep, model: model };
  }

  function endpointOrder(cfg) {
    const list = (cfg.endpoints || []).filter((e) => e && e.baseUrl);
    const active = activeEndpoint(cfg);
    const order = active ? [active].concat(list.filter((e) => e.id !== active.id)) : list;
    return cfg.failover ? order : order.slice(0, 1);
  }

  function fileTree(files, limit) {
    const max = limit || 80;
    if (!files.length) return '(espace vide)';
    const shown = files.slice(0, max).map((f) => '- ' + f.path + ' (' + A.formatBytes(f.size) + ')');
    if (files.length > max) shown.push('… ' + (files.length - max) + ' autres fichiers');
    return shown.join('\n');
  }

  function memoryBlock() {
    const memory = A.Store.get('memory', '');
    const notes = A.Store.get('notes', []);
    const parts = [];
    if (memory && String(memory).trim()) parts.push('Mémoire de projet :\n' + String(memory).trim());
    if (Array.isArray(notes) && notes.length) {
      parts.push('Notes :\n' + notes.map((n) => '- ' + (typeof n === 'string' ? n : n.text || '')).join('\n'));
    }
    return parts.join('\n\n');
  }

  function systemPrompt(cfg, files) {
    const ws = A.Workspace;
    let date = '';
    try { date = new Date().toISOString().slice(0, 10); } catch (e) { date = ''; }
    const lines = [
      'Tu es Atelier, un agent de code local. Tu travailles dans l’espace « ' + ws.displayName() + ' » (' + ws.label() + ').',
      'Réponds en français, de façon précise et concise. N’invente jamais le contenu d’un fichier : utilise read_file.',
      'Pour modifier le projet, utilise write_file ou make_dir. Pour chercher dans la documentation indexée, utilise search_docs.',
      'Pour montrer un rendu HTML, utilise run_preview. Pour tenir le plan de travail à jour, utilise add_task et set_task_status.',
      'Ne répète jamais un appel d’outil identique. Si un outil renvoie une erreur, lis-la et corrige les arguments.',
      'Ne recopie pas un fichier entier sans nécessité. N’invente ni fichier ni outil.',
      'Les chemins sont relatifs à la racine de l’espace de travail.',
      '',
      'Fichiers disponibles :',
      fileTree(files)
    ];
    if (date) lines.splice(1, 0, 'Date du jour : ' + date + '.');
    const mem = memoryBlock();
    if (mem) lines.push('', mem);
    try {
      const summary = A.Tasks && typeof A.Tasks.summary === 'function' ? A.Tasks.summary() : null;
      if (summary && summary.total) {
        lines.push('', 'Plan de travail : ' + summary.done + '/' + summary.total + ' tâche(s) terminée(s).');
      }
    } catch (e) { /* plan optionnel */ }
    if (ws.mode === 'demo') lines.push('', 'L’espace actuel est une démonstration modifiable (sandbox-game).');
    return lines.join('\n');
  }

  function clampText(text, budget) {
    if (text.length <= budget) return text;
    if (budget < 400) return text.slice(0, budget);
    const head = Math.max(120, Math.floor(budget * 0.25));
    const tail = Math.max(120, budget - head - 24);
    return text.slice(0, head) + '\n…[contenu tronqué]…\n' + text.slice(text.length - tail);
  }

  function buildMessages(cfg, files, history) {
    const messages = [{ role: 'system', content: systemPrompt(cfg, files) }];
    const turns = Math.max(1, Number(cfg.historyturns) || 12);
    const recent = history.slice(-turns * 2).filter((m) => m && (m.role === 'user' || m.role === 'assistant') && typeof m.content === 'string' && m.content.trim());
    const budget = Math.max(2000, (Number(cfg.contextwindow) || 8192) * 3);
    let used = 0;
    const kept = [];
    for (let i = recent.length - 1; i >= 0; i--) {
      const content = recent[i].content;
      if (used + content.length > budget) {
        if (!kept.length) {
          kept.unshift({ role: recent[i].role, content: clampText(content, budget) });
          used = budget;
        }
        break;
      }
      kept.unshift({ role: recent[i].role, content: content });
      used += content.length;
    }
    return messages.concat(kept);
  }

  async function execTool(name, args, cfg, hooks, signal) {
    const ws = A.Workspace;
    const input = args && typeof args === 'object' ? args : {};
    if (name === 'list_files') {
      const prefix = A.normalizePath(input.path || '');
      const entries = await ws.list();
      const filtered = entries.filter((e) => !prefix || e.path === prefix || e.path.indexOf(prefix + '/') === 0);
      return {
        entries: filtered.slice(0, 300).map((e) => ({ path: e.path, dir: !!e.dir, size: e.size || 0 })),
        truncated: filtered.length > 300
      };
    }
    if (name === 'read_file') {
      const path = A.normalizePath(input.path);
      const text = await ws.readText(path, { max: Math.max(4000, Number(cfg.maxobs) || 4000) });
      return { path: path, text: text, truncated: text.length >= (Number(cfg.maxobs) || 4000) };
    }
    if (name === 'write_file') {
      const path = A.normalizePath(input.path);
      if (!path) throw new Error('Chemin vide');
      const content = String(input.content == null ? '' : input.content);
      let oldText = '';
      let existed = false;
      try { oldText = await ws.readText(path, { max: 2000000 }); existed = true; } catch (e) { existed = false; }
      const diff = A.lineDiff(oldText, content);
      if (!cfg.yolo && cfg.confirmwrites && typeof hooks.confirmWrite === 'function') {
        const ok = await hooks.confirmWrite({ path: path, oldText: oldText, newText: content, diff: diff, created: !existed });
        if (!ok) return { path: path, applied: false, reason: 'refusé par l’utilisateur' };
      }
      await ws.writeText(path, content);
      if (typeof hooks.onFileChanged === 'function') await hooks.onFileChanged(path);
      return { path: path, applied: true, created: !existed, bytes: content.length, added: diff.add, removed: diff.del };
    }
    if (name === 'make_dir') {
      const path = await ws.mkdir(input.path);
      if (typeof hooks.onFileChanged === 'function') await hooks.onFileChanged(path);
      return { path: path, created: true };
    }
    if (name === 'search_docs') {
      const cfgCopy = Object.assign({}, cfg);
      const results = await A.Indexer.search(String(input.query || ''), cfgCopy, {
        expand: (q) => Agent.reformulate(q, cfg, { signal: signal }),
        embedQuery: (q) => Agent.embedQuery(q, cfg, { signal: signal })
      });
      if (typeof hooks.onSources === 'function') hooks.onSources(A.Indexer.sources(results));
      return {
        results: results.map((r) => ({ path: r.path, score: Number(r.score.toFixed(3)), text: r.text })),
        note: results.length ? undefined : 'Aucun passage trouvé. Indexez le dossier ou reformulez.'
      };
    }
    if (name === 'run_preview') {
      const path = A.normalizePath(input.path);
      if (!path) throw new Error('Chemin vide');
      if (typeof hooks.onRunPreview === 'function') hooks.onRunPreview(path);
      return { path: path, opened: true };
    }
    if (name === 'list_tasks') {
      return {
        tasks: A.Tasks.all().map((t) => ({ id: t.id, title: t.title, status: t.status, blocked: A.Tasks.isBlocked(t), prereqs: t.prereqs }))
      };
    }
    if (name === 'add_task') {
      const task = A.Tasks.add({ title: input.title, desc: input.description, prereqs: input.prereqs });
      if (typeof hooks.onTasksChanged === 'function') hooks.onTasksChanged();
      return { task: task };
    }
    if (name === 'set_task_status') {
      const task = A.Tasks.setStatus(input.id, input.status);
      if (!task) throw new Error('Tâche introuvable : ' + input.id);
      if (typeof hooks.onTasksChanged === 'function') hooks.onTasksChanged();
      return { task: task };
    }
    throw new Error('Outil inconnu : ' + name);
  }

  function reactInstruction() {
    return [
      '',
      'Mode ReAct. Pour appeler un outil, réponds avec UN SEUL bloc de ce type et rien d’autre :',
      '```json',
      '{"tool":"read_file","args":{"path":"index.html"}}',
      '```',
      'Outils : ' + TOOLS.map((t) => t.name).join(', ') + '.',
      'Quand tu as terminé, réponds en texte normal sans bloc JSON.'
    ].join('\n');
  }

  function parseReactTool(text) {
    const matches = String(text || '').match(/```(?:json)?\s*([\s\S]*?)```/gi) || [];
    for (const block of matches) {
      const raw = block.replace(/```(?:json)?/i, '').replace(/```$/, '').trim();
      try {
        const obj = JSON.parse(raw);
        if (obj && obj.tool) return { tool: obj.tool, args: obj.args || obj.arguments || {} };
      } catch (e) { /* bloc suivant */ }
    }
    return null;
  }

  async function requestIteration(endpoint, body, cfg, hooks, signal) {
    const doNonStream = async (why) => {
      if (why) hooks.onStatus(why);
      const res = await postChat(endpoint, Object.assign({}, body, { stream: false }), {
        stream: false, signal: signal, timeout: cfg.timeout
      });
      if (res.content) hooks.onDelta(res.content);
      return res;
    };
    if (!cfg.streaming) return doNonStream();
    try {
      return await postChat(endpoint, Object.assign({}, body, { stream: true }), {
        stream: true,
        signal: signal,
        timeout: cfg.timeout,
        onDelta: hooks.onDelta
      });
    } catch (e) {
      if (e && (e.status === 400 || e.status === 422 || e.status === 404)) {
        return doNonStream('Flux refusé par le serveur, nouvel essai sans streaming');
      }
      throw e;
    }
  }

  async function runNative(endpoint, cfg, history, files, hooks, signal) {
    const messages = buildMessages(cfg, files, history);
    const trace = [];
    let finalText = '';
    let lastSignature = '';
    let repeats = 0;
    const maxiters = Math.max(1, Number(cfg.maxiters) || 6);
    for (let iter = 0; iter < maxiters; iter++) {
      if (signal && signal.aborted) throw A.abortError();
      hooks.onStatus('Réflexion ' + (iter + 1) + '/' + maxiters);
      const body = {
        model: cfg.chatModel,
        messages: messages,
        temperature: Number(cfg.temp),
        max_tokens: Number(cfg.maxtokens) || 1024,
        tools: toolSchemas(),
        tool_choice: 'auto'
      };
      const res = await requestIteration(endpoint, body, cfg, hooks, signal);
      if (res.content) finalText += (finalText ? '\n' : '') + res.content;
      const calls = res.toolCalls || [];
      if (!calls.length) {
        return { content: finalText, trace: trace, endpoint: endpoint };
      }
      const normalized = normalizeToolCalls(calls).map((tc, i) => ({
        id: tc.id || 'call_' + iter + '_' + i,
        type: 'function',
        function: tc.function
      }));
      if (!normalized.length) {
        return { content: finalText, trace: trace, endpoint: endpoint };
      }
      const signature = normalized.map((c) => c.function.name + ':' + c.function.arguments).join('|');
      if (signature === lastSignature) repeats++;
      else { repeats = 0; lastSignature = signature; }
      if (repeats >= 2) {
        return {
          content: finalText + (finalText ? '\n\n' : '') + '(Boucle d’outils interrompue : le modèle répète le même appel.)',
          trace: trace,
          endpoint: endpoint
        };
      }
      messages.push({ role: 'assistant', content: res.content || null, tool_calls: normalized });
      for (const call of normalized) {
        if (signal && signal.aborted) throw A.abortError();
        let args = {};
        let parseError = '';
        try { args = JSON.parse(call.function.arguments || '{}'); } catch (e) { parseError = 'Arguments JSON invalides : ' + e.message; }
        hooks.onStatus('Outil ' + call.function.name);
        hooks.onToolStart(call.function.name, args);
        let result;
        let ok = true;
        if (parseError) {
          result = { error: parseError };
          ok = false;
        } else {
          try {
            result = await execTool(call.function.name, args, cfg, hooks, signal);
          } catch (e) {
            if (e && (e.code === 'ABORTED' || e.name === 'AbortError')) throw e;
            result = { error: friendlyError(e) };
            ok = false;
          }
        }
        hooks.onToolResult(call.function.name, result, ok);
        trace.push({ tool: call.function.name, args: args, result: result, ok: ok });
        let observation = JSON.stringify(result);
        const cap = Math.max(800, Number(cfg.maxobs) || 4000);
        if (observation.length > cap) observation = observation.slice(0, cap) + '…';
        messages.push({ role: 'tool', tool_call_id: call.id, content: observation });
      }
    }
    return {
      content: finalText + (finalText ? '\n\n' : '') + '(Nombre maximal d’itérations atteint — ' + maxiters + '.)',
      trace: trace,
      endpoint: endpoint
    };
  }

  async function runReact(endpoint, cfg, history, files, hooks, signal) {
    const messages = buildMessages(cfg, files, history);
    messages[0] = { role: 'system', content: messages[0].content + reactInstruction() };
    const trace = [];
    let finalText = '';
    let lastSignature = '';
    let repeats = 0;
    const maxiters = Math.max(1, Number(cfg.maxiters) || 6);
    for (let iter = 0; iter < maxiters; iter++) {
      if (signal && signal.aborted) throw A.abortError();
      hooks.onStatus('ReAct ' + (iter + 1) + '/' + maxiters);
      let streamed = '';
      const res = await requestIteration(endpoint, {
        model: cfg.chatModel,
        messages: messages,
        temperature: Number(cfg.temp),
        max_tokens: Number(cfg.maxtokens) || 1024
      }, cfg, {
        onStatus: hooks.onStatus,
        onDelta: (d) => { streamed += d; }
      }, signal);
      const text = res.content || streamed;
      const call = parseReactTool(text);
      if (!call) {
        finalText += (finalText ? '\n' : '') + text;
        if (streamed && !res.content) hooks.onDelta(''); // le texte a déjà été rendu
        return { content: finalText, trace: trace, endpoint: endpoint };
      }
      hooks.onDelta(text);
      finalText += (finalText ? '\n' : '') + text;
      const signature = call.tool + JSON.stringify(call.args);
      if (signature === lastSignature) repeats++;
      else { repeats = 0; lastSignature = signature; }
      if (repeats >= 2) {
        finalText += '\n\n(Boucle d’outils interrompue : le modèle répète le même appel.)';
        return { content: finalText, trace: trace, endpoint: endpoint };
      }
      messages.push({ role: 'assistant', content: text });
      hooks.onToolStart(call.tool, call.args);
      let result;
      let ok = true;
      try {
        result = await execTool(call.tool, call.args, cfg, hooks, signal);
      } catch (e) {
        if (e && (e.code === 'ABORTED' || e.name === 'AbortError')) throw e;
        result = { error: friendlyError(e) };
        ok = false;
      }
      hooks.onToolResult(call.tool, result, ok);
      trace.push({ tool: call.tool, args: call.args, result: result, ok: ok });
      let observation = JSON.stringify(result);
      const cap = Math.max(800, Number(cfg.maxobs) || 4000);
      if (observation.length > cap) observation = observation.slice(0, cap) + '…';
      messages.push({ role: 'user', content: 'Observation (' + call.tool + ') : ' + observation });
    }
    return {
      content: finalText + '\n\n(Nombre maximal d’itérations atteint.)',
      trace: trace,
      endpoint: endpoint
    };
  }

  const Agent = {
    tools: TOOLS,

    async ping(endpoint, cfg) {
      try {
        const res = await A.Api.listModels(endpoint, { timeout: Math.min(8000, (cfg && cfg.timeout) || 8000) });
        return { ok: true, ms: res.ms, models: res.models };
      } catch (e) {
        return { ok: false, ms: 0, models: [], error: friendlyError(e) };
      }
    },

    async embedQuery(text, cfg, opts) {
      const target = A.Indexer.embeddingTarget(cfg);
      if (!target.endpoint || !target.model) return null;
      try {
        const vectors = await A.Api.embed(target.endpoint, target.model, [text], {
          timeout: Math.min(30000, (cfg.timeout || 60000)),
          signal: opts && opts.signal
        });
        return vectors[0] || null;
      } catch (e) {
        return null;
      }
    },

    async reformulate(query, cfg, opts) {
      const target = helperTarget(cfg);
      if (!target.endpoint || !target.model) return query;
      const res = await simpleChat(cfg, [
        { role: 'system', content: 'Reformule la requête de recherche pour un index local. Réponds uniquement par la requête reformulée, sans guillemets ni explication.' },
        { role: 'user', content: String(query).slice(0, 500) }
      ], {
        endpoint: target.endpoint,
        model: target.model,
        temp: 0,
        maxTokens: 80,
        timeout: 15000,
        signal: opts && opts.signal
      });
      const line = String(res.content || '').split('\n')[0].replace(/^["'«\s]+|["'»\s]+$/g, '').trim();
      return line || query;
    },

    async critique(question, answer, cfg, opts) {
      const target = helperTarget(cfg);
      if (!target.endpoint || !target.model) return '';
      const res = await simpleChat(cfg, [
        { role: 'system', content: 'Relis la réponse d’un agent de code. Signale en 3 puces maximum les erreurs, risques ou oublis concrets. Si tout va bien, écris « Rien à signaler ». Sois bref.' },
        { role: 'user', content: 'Demande :\n' + question + '\n\nRéponse :\n' + answer }
      ], {
        endpoint: target.endpoint,
        model: target.model,
        temp: 0,
        maxTokens: 300,
        timeout: Math.min(30000, cfg.timeout || 30000),
        signal: opts && opts.signal
      });
      return String(res.content || '').trim();
    },

    async digest(facts, cfg, opts) {
      const target = helperTarget(cfg);
      if (!target.endpoint || !target.model) return '';
      const res = await simpleChat(cfg, [
        { role: 'system', content: 'Rédige un digest très court (5 lignes maximum) de l’état d’un projet à partir des faits fournis. Pas d’invention.' },
        { role: 'user', content: facts }
      ], {
        endpoint: target.endpoint,
        model: target.model,
        temp: 0.2,
        maxTokens: 400,
        timeout: Math.min(30000, cfg.timeout || 30000),
        signal: opts && opts.signal
      });
      return String(res.content || '').trim();
    },

    async chat(history, cfg, hooks, opts) {
      const h = hooks || {};
      const safeHooks = {
        onDelta: h.onDelta || function () {},
        onStatus: h.onStatus || function () {},
        onToolStart: h.onToolStart || function () {},
        onToolResult: h.onToolResult || function () {},
        onSources: h.onSources || function () {},
        onFileChanged: h.onFileChanged || function () {},
        onTasksChanged: h.onTasksChanged || function () {},
        onRunPreview: h.onRunPreview || function () {},
        confirmWrite: h.confirmWrite || function () { return Promise.resolve(true); },
        onCritique: h.onCritique || function () {}
      };
      const signal = opts && opts.signal;
      if (!cfg.chatModel) throw new Error('Aucun modèle de chat configuré — ouvrez Réglages > Serveur & modèle.');
      let files = [];
      try { files = await A.Workspace.files(); } catch (e) { files = []; }

      if (cfg.autocontext && A.Indexer.chunks.length && history.length) {
        const lastUser = history.slice().reverse().find((m) => m.role === 'user');
        if (lastUser) {
          try {
            safeHooks.onStatus('Recherche de contexte');
            const results = await A.Indexer.search(lastUser.content, Object.assign({}, cfg, { topk: 3, maxperfile: 1 }), {
              expand: (q) => Agent.reformulate(q, cfg, { signal: signal }),
              embedQuery: (q) => Agent.embedQuery(q, cfg, { signal: signal })
            });
            if (results.length) {
              const context = results.map((r) => '[' + r.path + ']\n' + r.text).join('\n\n').slice(0, Number(cfg.autocontextchars) || 1500);
              const enriched = history.slice();
              const idx = enriched.lastIndexOf(lastUser);
              enriched[idx] = {
                role: 'user',
                content: lastUser.content + '\n\nContexte documentaire (index local) :\n' + context
              };
              history = enriched;
              safeHooks.onSources(A.Indexer.sources(results));
            }
          } catch (e) { /* contexte optionnel */ }
        }
      }

      const order = endpointOrder(cfg);
      if (!order.length) throw new Error('Aucun serveur configuré');
      let lastError = null;
      for (let i = 0; i < order.length; i++) {
        const endpoint = order[i];
        if (i > 0) safeHooks.onStatus('Bascule vers ' + endpoint.name);
        try {
          let result;
          const mode = cfg.toolmode === 'react' ? 'react' : 'native';
          if (mode === 'react') {
            result = await runReact(endpoint, cfg, history, files, safeHooks, signal);
          } else {
            try {
              result = await runNative(endpoint, cfg, history, files, safeHooks, signal);
            } catch (e) {
              if (cfg.toolmode === 'auto' && e && e.name === 'HttpError' &&
                  [400, 404, 405, 422, 500].indexOf(e.status) !== -1) {
                safeHooks.onStatus('Outils natifs refusés, passage en ReAct');
                result = await runReact(endpoint, cfg, history, files, safeHooks, signal);
              } else {
                throw e;
              }
            }
          }
          if (cfg.selfcritique && result.content) {
            try {
              safeHooks.onStatus('Relecture critique');
              const lastUser = history.slice().reverse().find((m) => m.role === 'user');
              const critique = await Agent.critique(lastUser ? lastUser.content : '', result.content, cfg, { signal: signal });
              if (critique) {
                safeHooks.onCritique(critique);
                result.critique = critique;
              }
            } catch (e) { /* relecture optionnelle */ }
          }
          return result;
        } catch (e) {
          if (e && (e.name === 'AbortError' || e.code === 'ABORTED')) throw e;
          lastError = e;
          safeHooks.onStatus('Échec sur ' + endpoint.name + ' : ' + friendlyError(e));
          if (!cfg.failover) break;
        }
      }
      const err = new Error(friendlyError(lastError));
      err.cause = lastError;
      throw err;
    }
  };

  A.Agent = Agent;
  A.friendlyError = friendlyError;
  if (typeof module === 'object' && module.exports) module.exports = Agent;
})(typeof globalThis !== 'undefined' ? globalThis : this);
