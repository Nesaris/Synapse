'use strict';
/* Vectorisation — le serveur de vecteurs (Ollama), hors du chemin d'écriture.

   Deux règles :

   1. Une panne d'Ollama ne doit JAMAIS arrêter l'ingestion. Les
      morceaux restent à embedded=0 et seront repris au prochain
      passage. Entre-temps l'entrée est déjà cherchable en plein texte.

   2. Le vecteur d'une requête est mis en cache. C'est le seul vrai
      goulot de la recherche : 200 à 400 ms là où tout le reste tient
      en 35 ms. Une requête déjà vue doit coûter zéro. */

const crypto = require('node:crypto');
const { vecToBlob } = require('./db.js');
const { jsonBorne } = require('./llm.js');

/* Ce que chaque famille de modèles attend devant un texte.

   Un modèle de vecteurs est entraîné avec une consigne devant le document
   et une autre devant la question ; sans elles il range les deux dans le
   même sac et le rappel chute. Mesuré sur le banc (outils/banc-memoire.js),
   nomic-embed-text : 70 % de bonnes réponses en premier sans consignes,
   78 % avec. Ollama ne les ajoute pas : c'est à l'appelant de le faire.

   `langues` dit ce que le modèle comprend : nomic-embed-text (v1) est
   entraîné sur l'anglais, et une mémoire tenue dans une autre langue y perd
   l'essentiel de la recherche par le sens. */
const FAMILLES = [
  { motif: /nomic-embed-text-v2/i,        doc: 'search_document: ', requete: 'search_query: ', langues: 'multi' },
  { motif: /nomic-embed-text/i,           doc: 'search_document: ', requete: 'search_query: ', langues: 'en' },
  { motif: /embeddinggemma/i,             doc: 'title: none | text: ', requete: 'task: search result | query: ', langues: 'multi' },
  { motif: /multilingual-e5|(^|[/:-])e5-/i, doc: 'passage: ', requete: 'query: ', langues: 'multi' },
  { motif: /mxbai-embed/i,                doc: '', requete: 'Represent this sentence for searching relevant passages: ', langues: 'en' },
  { motif: /snowflake-arctic-embed2/i,    doc: '', requete: 'query: ', langues: 'multi' },
  { motif: /snowflake-arctic-embed/i,     doc: '', requete: 'Represent this sentence for searching relevant passages: ', langues: 'en' },
  { motif: /qwen3-embedding/i,            doc: '', requete: 'Instruct: Given a web search query, retrieve relevant passages that answer the query\nQuery: ', langues: 'multi' },
  { motif: /bge-m3|granite-embedding.*278|paraphrase-multilingual/i, doc: '', requete: '', langues: 'multi' },
  { motif: /all-minilm|bge-(small|base|large)/i, doc: '', requete: '', langues: 'en' },
];
function familleDe(modele) {
  return FAMILLES.find(f => f.motif.test(String(modele))) || { doc: '', requete: '', langues: null };
}
/* La façon de vectoriser fait partie de l'identité d'un vecteur : le même
   modèle avec une autre consigne donne d'autres vecteurs. Le suffixe change
   quand les consignes changent ; le worker reprend alors les anciens. */
const VERSION_CONSIGNES = 2;
function signatureDe(modele) {
  const f = familleDe(modele);
  return (f.doc || f.requete) ? modele + '#' + VERSION_CONSIGNES : String(modele);
}
const baseDe = signature => String(signature == null ? '' : signature).replace(/#\d+$/, '');

function normaliser(v) {
  const f = new Float32Array(v.length);
  let n = 0;
  for (let i = 0; i < v.length; i++) n += v[i] * v[i];
  n = n > 0 ? 1 / Math.sqrt(n) : 0;
  for (let i = 0; i < v.length; i++) f[i] = v[i] * n;
  return f;
}

class Embedder {
  constructor(opts = {}) {
    this.url    = opts.url   || process.env.OLLAMA_URL   || 'http://ollama:11434';
    this.model  = opts.model || process.env.EMBED_MODEL  || 'nomic-embed-text';
    this.timeout = Number(opts.timeout || process.env.EMBED_TIMEOUT || 8000);
    this.famille = familleDe(this.model);
    this.signature = signatureDe(this.model);
    this.cache  = new Map();
    this.cacheMax = 2000;
    this.ok = null;                 /* null = jamais testé */
    this.lastError = null;
    this.parLot = null;             /* null = pas encore essayé ; false = ce serveur ne sait pas */
  }

  async raw(text) {
    const ctl = AbortSignal.timeout(this.timeout);
    const r = await fetch(this.url + '/api/embeddings', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ model: this.model, prompt: text }),
      signal: ctl
    });
    if (!r.ok) throw new Error('ollama ' + r.status);
    const j = await jsonBorne(r, 4 * 1024 * 1024);
    if (!Array.isArray(j.embedding)) throw new Error('réponse sans embedding');
    this.ok = true; this.lastError = null;
    return j.embedding;
  }

  /* Plusieurs textes en un appel (/api/embed) : le serveur de vecteurs les
     passe ensemble dans le modèle, ce qui vide une file d'ingestion plusieurs
     fois plus vite. Un Ollama trop ancien répond 404 : un par un, comme avant. */
  async lot(textes) {
    if (this.parLot !== false && textes.length > 1) {
      try {
        const r = await fetch(this.url + '/api/embed', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ model: this.model, input: textes }),
          signal: AbortSignal.timeout(this.timeout * 4)
        });
        if (r.status === 404 || r.status === 405) this.parLot = false;
        else {
          if (!r.ok) throw new Error('ollama ' + r.status);
          const j = await jsonBorne(r, 32 * 1024 * 1024);
          if (!Array.isArray(j.embeddings) || j.embeddings.length !== textes.length) throw new Error('réponse sans embeddings');
          this.parLot = true; this.ok = true; this.lastError = null;
          return j.embeddings;
        }
      } catch (e) {
        if (this.parLot === true) throw e;     /* il savait : c'est une panne, pas une ancienne version */
        this.parLot = false;
      }
    }
    const out = [];
    for (const t of textes) out.push(await this.raw(t));
    return out;
  }

  /* Vecteurs de documents : la consigne « document » du modèle, normalisés. */
  async documents(textes) {
    const v = await this.lot(textes.map(t => this.famille.doc + t));
    return v.map(normaliser);
  }
  async document(texte) { return (await this.documents([texte]))[0]; }

  /* Vecteur d'une requête : la consigne « question » du modèle, mis en
     cache, normalisé, prêt pour le produit scalaire. */
  async query(text) {
    const key = crypto.createHash('sha1').update(this.signature + '\u001f' + text).digest('hex');
    const hit = this.cache.get(key);
    if (hit) return hit;
    let v;
    try { v = await this.raw(this.famille.requete + text); }
    catch (e) { this.ok = false; this.lastError = String(e.message || e); throw e; }
    const f = normaliser(v);
    if (this.cache.size >= this.cacheMax) this.cache.delete(this.cache.keys().next().value);
    this.cache.set(key, f);
    return f;
  }

  async health() {
    try {
      const r = await fetch(this.url + '/api/tags', { signal: AbortSignal.timeout(2000) });
      this.ok = r.ok;
      return r.ok;
    } catch (e) { this.ok = false; this.lastError = String(e.message || e); return false; }
  }
}

/* worker
   Reprend les morceaux en attente par petits lots. Un échec ne
   consomme pas le morceau : il repassera.

   Quand la file est vide, il reprend les vecteurs périmés : ceux d'un
   autre modèle (le réglage a changé) ou d'une ancienne façon de vectoriser.
   Sur place, lot après lot : la recherche continue de servir pendant ce
   temps, et un changement de modèle ne demande aucun geste. */
function startWorker(db, embedder, opts = {}) {
  const every = Number(opts.every || process.env.EMBED_INTERVAL || 4000);
  const batch = Number(opts.batch || process.env.EMBED_BATCH || 16);
  const surReprise = opts.surReprise || null;   /* appelé quand des vecteurs ont été refaits */
  let running = false;
  const etat = { perimes: null, refaits: 0 };

  const upd = () => db.prepare(`UPDATE chunks SET vec=?, dim=?, model=?, embedded=1 WHERE id=?`);
  async function passer(rows) {
    const v = await embedder.documents(rows.map(r => r.text));
    const u = upd();
    for (let i = 0; i < rows.length; i++) u.run(vecToBlob(v[i]), v[i].length, embedder.signature, rows[i].id);
  }

  async function tick() {
    if (running) return;
    running = true;
    try {
      const rows = db.prepare(
        `SELECT id, text FROM chunks WHERE embedded = 0 ORDER BY id LIMIT ?`).all(batch);
      if (rows.length) {
        try { await passer(rows); } catch { /* serveur de vecteurs indisponible : on réessaiera au prochain tour */ }
        return;
      }
      const vieux = db.prepare(
        `SELECT id, text FROM chunks WHERE embedded = 1 AND (model IS NULL OR model <> ?) ORDER BY id DESC LIMIT ?`)
        .all(embedder.signature, batch);
      if (!vieux.length) {
        if (etat.perimes !== 0) { etat.perimes = 0; if (etat.refaits && surReprise) surReprise({ fini: true }); }
        return;
      }
      try {
        await passer(vieux);
        etat.refaits += vieux.length;
        etat.perimes = db.prepare(`SELECT count(*) n FROM chunks WHERE embedded = 1 AND (model IS NULL OR model <> ?)`).get(embedder.signature).n;
        if (surReprise && etat.refaits % (batch * 64) < batch) surReprise({ fini: false });
      } catch { /* idem : au prochain tour */ }
    } finally { running = false; }
  }

  const t = setInterval(tick, every);
  if (t.unref) t.unref();
  tick();
  return { stop: () => clearInterval(t), tick, etat };
}

module.exports = { Embedder, startWorker, familleDe, signatureDe, baseDe, normaliser };
