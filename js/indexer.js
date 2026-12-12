/* Atelier — index documentaire : découpage, BM25, vecteurs, MMR, import/export. */
(function (root) {
  'use strict';

  const A = root.Atelier = root.Atelier || {};
  const MAX_FILE_CHARS = 1500000;
  const MAX_CHUNKS_PER_FILE = 300;
  const EMBED_BATCH = 16;

  function chunkText(text, size, overlap) {
    const s = Math.max(80, Math.floor(Number(size) || 900));
    const ov = Math.min(Math.max(0, Math.floor(Number(overlap) || 0)), Math.floor(s / 2));
    const clean = String(text == null ? '' : text).replace(/\r\n/g, '\n');
    if (!clean.trim()) return [];
    const out = [];
    let start = 0;
    while (start < clean.length && out.length < MAX_CHUNKS_PER_FILE) {
      let end = Math.min(clean.length, start + s);
      if (end < clean.length) {
        const from = start + Math.floor(s * 0.6);
        const window = clean.slice(from, end);
        const cut = Math.max(window.lastIndexOf('\n'), window.lastIndexOf(' '));
        if (cut > 0) end = from + cut + 1;
      }
      const piece = clean.slice(start, end).trim();
      if (piece) out.push({ text: piece, start: start });
      if (end >= clean.length) break;
      start = Math.max(start + 1, end - ov);
    }
    return out;
  }

  function topIndices(scores, limit) {
    const idx = [];
    for (let i = 0; i < scores.length; i++) idx.push(i);
    idx.sort((a, b) => scores[b] - scores[a]);
    return idx.slice(0, limit);
  }

  function jaccard(a, b) {
    if (!a || !b || !a.size || !b.size) return 0;
    let inter = 0;
    for (const t of a) if (b.has(t)) inter++;
    return inter / (a.size + b.size - inter);
  }

  function cosine(a, b) {
    if (!a || !b || !a.length || !b.length) return 0;
    let dot = 0, na = 0, nb = 0;
    const n = Math.min(a.length, b.length);
    for (let i = 0; i < n; i++) { dot += a[i] * b[i]; na += a[i] * a[i]; nb += b[i] * b[i]; }
    return na && nb ? dot / Math.sqrt(na * nb) : 0;
  }

  function toFloat32(v) {
    if (!v) return null;
    if (v instanceof Float32Array) return v;
    return Float32Array.from(v);
  }

  function b64FromBytes(bytes) {
    let s = '';
    for (let i = 0; i < bytes.length; i++) s += String.fromCharCode(bytes[i]);
    return root.btoa ? root.btoa(s) : Buffer.from(bytes).toString('base64');
  }

  function bytesFromB64(str) {
    if (root.atob) {
      const bin = root.atob(str);
      const out = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
      return out;
    }
    return Uint8Array.from(Buffer.from(str, 'base64'));
  }

  function quantize(vectors) {
    return vectors.map((v) => {
      if (!v || !v.length) return { q: null, s: 1 };
      let max = 0;
      for (const x of v) max = Math.max(max, Math.abs(x));
      const scale = max ? max / 127 : 1;
      const q = new Int8Array(v.length);
      for (let i = 0; i < v.length; i++) q[i] = Math.max(-127, Math.min(127, Math.round(v[i] / scale)));
      return { q: b64FromBytes(new Uint8Array(q.buffer)), s: scale };
    });
  }

  function dequantize(entry) {
    if (!entry || !entry.q) return null;
    const bytes = bytesFromB64(entry.q);
    const ints = new Int8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const out = new Float32Array(ints.length);
    const scale = Number(entry.s) || 1;
    for (let i = 0; i < ints.length; i++) out[i] = ints[i] * scale;
    return out;
  }

  const Indexer = {
    chunks: [],
    vectors: [],
    meta: null,
    _tokens: null,
    _vecF32: null,

    async load() {
      try {
        const saved = await A.Idb.get('index');
        if (saved && Array.isArray(saved.chunks)) {
          this.chunks = saved.chunks;
          this.vectors = Array.isArray(saved.vectors) ? saved.vectors : [];
          this.meta = saved.meta || null;
        }
      } catch (e) {
        this.chunks = [];
        this.vectors = [];
        this.meta = null;
      }
      this._invalidate();
      return this;
    },

    _invalidate() {
      this._tokens = null;
      this._vecF32 = null;
    },

    _ensureTokens() {
      if (this._tokens && this._tokens.length === this.chunks.length) return this._tokens;
      this._tokens = this.chunks.map((c) => {
        const arr = A.tokenize(c.text);
        return { list: arr, set: new Set(arr) };
      });
      return this._tokens;
    },

    _ensureVectors() {
      if (this._vecF32 && this._vecF32.length === this.vectors.length) return this._vecF32;
      this._vecF32 = this.vectors.map(toFloat32);
      return this._vecF32;
    },

    async persist() {
      await A.Idb.set('index', { chunks: this.chunks, vectors: this.vectors, meta: this.meta });
      this._invalidate();
    },

    stats() {
      const vectors = this.vectors.filter((v) => v && v.length).length;
      return {
        files: this.meta ? this.meta.fileCount || 0 : 0,
        chunks: this.chunks.length,
        vectors: vectors,
        updated: this.meta ? this.meta.updated : 0,
        embedError: this.meta ? this.meta.embedError || '' : '',
        embedModel: this.meta ? this.meta.embedModel || '' : '',
        truncated: this.meta ? !!this.meta.truncated : false
      };
    },

    embeddingTarget(cfg) {
      const endpoint = (cfg.endpoints || []).find((e) => e.id === cfg.activeEndpoint) || (cfg.endpoints || [])[0] || null;
      return { endpoint: endpoint, model: String(cfg.embedModel || '').trim() };
    },

    async _embedChunks(chunks, cfg, signal, onProgress) {
      const target = this.embeddingTarget(cfg);
      const none = chunks.map(() => null);
      if (!target.endpoint || !target.model) {
        return { vectors: none, error: '' };
      }
      const out = [];
      try {
        for (let i = 0; i < chunks.length; i += EMBED_BATCH) {
          if (signal && signal.aborted) throw A.abortError();
          const batch = chunks.slice(i, i + EMBED_BATCH).map((c) => c.text);
          const vecs = await A.Api.embed(target.endpoint, target.model, batch, {
            signal: signal,
            timeout: Math.max(15000, (cfg.timeout || 60000))
          });
          for (const v of vecs) out.push(v);
          if (onProgress) onProgress(Math.round(((i + batch.length) / chunks.length) * 100));
        }
        if (out.length !== chunks.length) throw new Error('Nombre de vecteurs incohérent');
        return { vectors: out, error: '' };
      } catch (e) {
        if (e && e.code === 'ABORTED') throw e;
        return { vectors: out.concat(none.slice(out.length)), error: e.message || String(e) };
      }
    },

    async build(opts, hooks) {
      const o = opts || {};
      const cfg = o.cfg || A.loadConfig();
      const hooksIn = hooks || {};
      const signal = o.signal;
      const progress = typeof hooksIn.onProgress === 'function' ? hooksIn.onProgress : function () {};
      const ws = A.Workspace;

      if (o.vectorsOnly) {
        if (!this.chunks.length) throw new Error('Aucun index à réaligner');
        progress(0, 'Calcul des vecteurs');
        const res = await this._embedChunks(this.chunks, cfg, signal, (p) => progress(p, 'Calcul des vecteurs'));
        this.vectors = res.vectors;
        this.meta = Object.assign({}, this.meta, {
          updated: Date.now(),
          embedModel: cfg.embedModel || '',
          embedError: res.error
        });
        await this.persist();
        progress(100, res.error ? 'Vecteurs partiels' : 'Vecteurs à jour');
        return this.stats();
      }

      const entries = await ws.files();
      const exts = A.parseExtensions(cfg.extensions);
      const files = entries.filter((f) => A.isTextPath(f.path, exts) && (f.size || 0) <= MAX_FILE_CHARS);
      const prevInfo = (this.meta && this.meta.filesInfo) || {};
      const prevChunksByPath = new Map();
      const prevVectorsByPath = new Map();
      if (o.incremental && this.chunks.length) {
        for (let i = 0; i < this.chunks.length; i++) {
          const path = this.chunks[i].path;
          if (!prevChunksByPath.has(path)) prevChunksByPath.set(path, []);
          prevChunksByPath.get(path).push({ chunk: this.chunks[i], vector: this.vectors[i] || null });
        }
      }

      const newChunks = [];
      const newVectors = [];
      const fileInfo = {};
      let embeddedBatches = 0;
      let embeddedError = '';
      const total = files.length || 1;

      for (let i = 0; i < files.length; i++) {
        if (signal && signal.aborted) throw A.abortError();
        const file = files[i];
        progress(Math.round((i / total) * 70), 'Lecture de ' + file.path);
        const unchanged = o.incremental && prevInfo[file.path] &&
          prevInfo[file.path].size === file.size && prevInfo[file.path].mtime === file.mtime;
        if (unchanged) {
          for (const item of prevChunksByPath.get(file.path) || []) {
            newChunks.push(item.chunk);
            newVectors.push(item.vector);
          }
          fileInfo[file.path] = prevInfo[file.path];
          continue;
        }
        let text = '';
        try {
          text = await ws.readText(file.path, { max: MAX_FILE_CHARS });
        } catch (e) {
          continue;
        }
        const pieces = chunkText(text, cfg.chunksize, cfg.overlap);
        for (let j = 0; j < pieces.length; j++) {
          newChunks.push({
            id: file.path + '#' + j,
            path: file.path,
            idx: j,
            start: pieces[j].start,
            text: pieces[j].text
          });
          newVectors.push(null);
        }
        fileInfo[file.path] = { size: file.size, mtime: file.mtime };
      }

      progress(70, 'Calcul des vecteurs');
      const missingIdx = [];
      for (let i = 0; i < newChunks.length; i++) if (!newVectors[i]) missingIdx.push(i);
      if (missingIdx.length) {
        const target = this.embeddingTarget(cfg);
        if (target.endpoint && target.model) {
          const targetChunks = missingIdx.map((i) => newChunks[i]);
          const res = await this._embedChunks(targetChunks, cfg, signal, (p) => {
            progress(70 + Math.round(p * 0.25), 'Vecteurs');
          });
          embeddedError = res.error;
          for (let k = 0; k < missingIdx.length; k++) newVectors[missingIdx[k]] = res.vectors[k] || null;
          embeddedBatches = missingIdx.length ? 1 : 0;
        }
      }

      progress(95, 'Écriture de l’index');
      this.chunks = newChunks;
      this.vectors = newVectors;
      this.meta = {
        updated: Date.now(),
        fileCount: files.length,
        filesInfo: fileInfo,
        embedModel: cfg.embedModel || '',
        embedError: embeddedError,
        truncated: !!ws.truncated,
        version: 1,
        embedded: embeddedBatches > 0
      };
      await this.persist();
      progress(100, embeddedError ? 'Index BM25 (vecteurs incomplets)' : 'Index à jour');
      return this.stats();
    },

    async prune() {
      const files = await A.Workspace.files();
      const alive = new Set(files.map((f) => f.path));
      const chunks = [];
      const vectors = [];
      for (let i = 0; i < this.chunks.length; i++) {
        if (!alive.has(this.chunks[i].path)) continue;
        chunks.push(this.chunks[i]);
        vectors.push(this.vectors[i] || null);
      }
      const removed = this.chunks.length - chunks.length;
      this.chunks = chunks;
      this.vectors = vectors;
      if (this.meta) {
        const info = {};
        for (const path of Object.keys(this.meta.filesInfo || {})) if (alive.has(path)) info[path] = this.meta.filesInfo[path];
        this.meta.filesInfo = info;
        this.meta.fileCount = Object.keys(info).length;
        this.meta.updated = Date.now();
      }
      await this.persist();
      return removed;
    },

    async clear() {
      this.chunks = [];
      this.vectors = [];
      this.meta = null;
      this._invalidate();
      try { await A.Idb.del('index'); } catch (e) { /* ignore */ }
    },

    _snippet(text, terms, maxChars) {
      const max = Math.max(60, Number(maxChars) || 280);
      if (text.length <= max) return text;
      const lower = text.toLowerCase();
      let pos = -1;
      for (const t of terms) {
        const p = lower.indexOf(t);
        if (p !== -1 && (pos === -1 || p < pos)) pos = p;
      }
      const start = pos === -1 ? 0 : Math.max(0, pos - Math.floor(max * 0.25));
      let out = text.slice(start, start + max);
      if (start > 0) out = '…' + out;
      if (start + max < text.length) out += '…';
      return out;
    },

    async search(query, cfg, opts) {
      const o = opts || {};
      if (!this.chunks.length) return [];
      const original = String(query || '').trim();
      if (!original) return [];
      let searchQuery = original;
      if (cfg.queryexpand && typeof o.expand === 'function') {
        try {
          const expanded = await o.expand(original);
          if (expanded && String(expanded).trim()) searchQuery = String(expanded).trim();
        } catch (e) { /* la reformulation est optionnelle */ }
      }
      const terms = Array.from(new Set(A.tokenize(searchQuery)));
      if (!terms.length) return [];

      const tokens = this._ensureTokens();
      const N = this.chunks.length;
      const avgdl = tokens.reduce((n, t) => n + t.list.length, 0) / N || 1;
      const df = {};
      for (const term of terms) {
        let count = 0;
        for (const t of tokens) if (t.set.has(term)) count++;
        df[term] = count;
      }
      const k1 = 1.5, b = 0.75;
      const bm = new Float64Array(N);
      for (let i = 0; i < N; i++) {
        const tfMap = new Map();
        for (const t of tokens[i].list) tfMap.set(t, (tfMap.get(t) || 0) + 1);
        let score = 0;
        const dl = tokens[i].list.length || 1;
        for (const term of terms) {
          const tf = tfMap.get(term) || 0;
          if (!tf) continue;
          const idf = Math.log(1 + (N - df[term] + 0.5) / (df[term] + 0.5));
          score += idf * (tf * (k1 + 1)) / (tf + k1 * (1 - b + b * (dl / avgdl)));
        }
        bm[i] = score;
      }
      let maxBm = 0;
      for (let i = 0; i < N; i++) if (bm[i] > maxBm) maxBm = bm[i];

      const vecs = this._ensureVectors();
      const hasVectors = vecs.some((v) => v && v.length);
      let queryVector = null;
      if (hasVectors && typeof o.embedQuery === 'function') {
        try { queryVector = await o.embedQuery(searchQuery); } catch (e) { queryVector = null; }
      }
      const combined = new Float64Array(N);
      for (let i = 0; i < N; i++) {
        const bmNorm = maxBm ? bm[i] / maxBm : 0;
        const cos = queryVector && vecs[i] ? Math.max(0, cosine(queryVector, vecs[i])) : 0;
        combined[i] = queryVector ? (Number(cfg.bm25w) * bmNorm + (1 - Number(cfg.bm25w)) * cos) : bmNorm;
      }

      const candLimit = Math.max(Number(cfg.topk) || 6, Number(cfg.candidates) || 30);
      const candidates = topIndices(combined, Math.min(N, candLimit)).filter((i) => combined[i] > 0);
      if (!candidates.length) return [];

      const topk = Math.max(1, Number(cfg.topk) || 6);
      const maxPerFile = Math.max(0, Number(cfg.maxperfile) || 0);
      const mmr = A.clamp(cfg.mmr, 0, 1);
      const chosen = [];
      const perFile = new Map();
      const pool = candidates.slice();

      while (chosen.length < topk && pool.length) {
        let bestAt = -1, bestScore = -Infinity;
        for (let c = 0; c < pool.length; c++) {
          const i = pool[c];
          if (maxPerFile && (perFile.get(this.chunks[i].path) || 0) >= maxPerFile) continue;
          let diversityPenalty = 0;
          if (mmr > 0 && chosen.length) {
            let maxSim = 0;
            for (const j of chosen) {
              const sim = vecs[i] && vecs[j] ? Math.max(0, cosine(vecs[i], vecs[j])) : jaccard(tokens[i].set, tokens[j].set);
              if (sim > maxSim) maxSim = sim;
            }
            diversityPenalty = maxSim;
          }
          const score = (1 - mmr) * combined[i] - mmr * diversityPenalty;
          if (score > bestScore) { bestScore = score; bestAt = c; }
        }
        if (bestAt === -1) break;
        const i = pool.splice(bestAt, 1)[0];
        chosen.push(i);
        perFile.set(this.chunks[i].path, (perFile.get(this.chunks[i].path) || 0) + 1);
      }

      let results = chosen.map((i) => {
        const chunk = this.chunks[i];
        let text = chunk.text;
        if (cfg.neighbors) {
          const prev = this.chunks.find((c) => c.path === chunk.path && c.idx === chunk.idx - 1);
          const next = this.chunks.find((c) => c.path === chunk.path && c.idx === chunk.idx + 1);
          if (prev) text = prev.text + '\n' + text;
          if (next) text = text + '\n' + next.text;
        }
        const coverage = terms.filter((t) => tokens[i].set.has(t)).length / terms.length;
        return {
          path: chunk.path,
          chunkId: chunk.id,
          text: this._snippet(text, terms, cfg.snippetchars),
          fullText: text,
          score: combined[i],
          coverage: coverage
        };
      });

      if (cfg.rerank) {
        results = results
          .map((r) => Object.assign({}, r, { rerankScore: r.coverage * 0.6 + r.score * 0.4 }))
          .sort((a, b) => b.rerankScore - a.rerankScore);
      }
      return results;
    },

    async exportIndex(cfg) {
      const quant = !!(cfg && cfg.exportquant);
      const payload = {
        app: 'atelier',
        version: 1,
        meta: Object.assign({}, this.meta || {}, { exportedAt: Date.now() }),
        chunks: this.chunks
      };
      if (quant) {
        payload.quantized = true;
        payload.vectors = quantize(this.vectors);
      } else {
        payload.vectors = this.vectors;
      }
      let blob = new Blob([JSON.stringify(payload)], { type: 'application/json' });
      let name = 'atelier-index-' + A.fileStamp() + (quant ? '-q' : '') + '.json';
      const gz = await A.gzipBlob(blob);
      if (gz && gz !== blob) name += '.gz';
      return { blob: gz, name: name };
    },

    async importFile(file) {
      const buf = await file.arrayBuffer();
      const raw = await A.gunzipBuffer(buf);
      let data;
      try {
        data = JSON.parse(new TextDecoder('utf-8').decode(raw));
      } catch (e) {
        throw new Error('Index illisible (JSON invalide)');
      }
      if (!data || !Array.isArray(data.chunks)) throw new Error('Format d’index non reconnu');
      const chunks = data.chunks.filter((c) => c && c.path && typeof c.text === 'string').map((c) => ({
        id: String(c.id || c.path + '#' + (c.idx || 0)),
        path: A.normalizePath(c.path),
        idx: Number(c.idx) || 0,
        start: Number(c.start) || 0,
        text: String(c.text)
      }));
      let vectors = [];
      if (Array.isArray(data.vectors)) {
        vectors = data.vectors.map((v) => {
          if (data.quantized && v && typeof v === 'object') return dequantize(v);
          return Array.isArray(v) ? v : null;
        });
      }
      this.chunks = chunks;
      this.vectors = vectors;
      this.meta = Object.assign({}, data.meta || {}, {
        updated: Date.now(),
        fileCount: new Set(chunks.map((c) => c.path)).size
      });
      await this.persist();
      return this.stats();
    },

    sources(results) {
      const seen = new Set();
      const out = [];
      for (const r of results || []) {
        if (seen.has(r.path)) continue;
        seen.add(r.path);
        out.push(r.path);
      }
      return out;
    }
  };

  A.Indexer = Indexer;
  A.chunkText = chunkText;
  if (typeof module === 'object' && module.exports) module.exports = Indexer;
})(typeof globalThis !== 'undefined' ? globalThis : this);
