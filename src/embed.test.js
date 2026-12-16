'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const os = require('node:os'), path = require('node:path'), fs = require('node:fs');
const { Embedder, startWorker, familleDe, signatureDe, baseDe } = require('./embed.js');
const { open, blobToVec } = require('./db.js');
const ingest = require('./ingest.js');
const VEC = require('./vecteurs.js');

/* Un faux Ollama : il note ce qu'on lui demande et rend un vecteur par texte. */
function faux({ lot = true } = {}) {
  const recu = [];
  const srv = http.createServer((req, res) => {
    let c = ''; req.on('data', d => { c += d; }); req.on('end', () => {
      const j = JSON.parse(c || '{}');
      const json = o => { res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify(o)); };
      if (req.url === '/api/embed') {
        if (!lot) { res.writeHead(404); return res.end(); }
        recu.push({ route: 'embed', textes: j.input, model: j.model });
        return json({ embeddings: j.input.map(t => [3, 4, t.length % 7]) });
      }
      if (req.url === '/api/embeddings') { recu.push({ route: 'embeddings', textes: [j.prompt], model: j.model }); return json({ embedding: [3, 4, 0] }); }
      res.writeHead(404); res.end();
    });
  });
  return new Promise(r => srv.listen(0, '127.0.0.1', () => r({ url: 'http://127.0.0.1:' + srv.address().port, recu, fermer: () => srv.close() })));
}
const base = () => open(path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'emb-')), 't.db'));

test('chaque famille de modèles reçoit ses consignes ; un modèle inconnu n’en reçoit aucune', () => {
  assert.equal(familleDe('nomic-embed-text:latest').requete, 'search_query: ');
  assert.equal(familleDe('nomic-embed-text').langues, 'en');
  assert.equal(familleDe('nomic-embed-text-v2-moe').langues, 'multi');
  assert.equal(familleDe('embeddinggemma:300m').doc, 'title: none | text: ');
  assert.equal(familleDe('bge-m3').doc, '');
  assert.deepEqual(familleDe('modele-maison'), { doc: '', requete: '', langues: null });
  assert.equal(signatureDe('nomic-embed-text'), 'nomic-embed-text#2');
  assert.equal(signatureDe('bge-m3'), 'bge-m3');
  assert.equal(baseDe('nomic-embed-text#2'), 'nomic-embed-text');
});

test('question et document partent avec leur consigne, normalisés ; la question est en cache', async () => {
  const f = await faux();
  const e = new Embedder({ url: f.url, model: 'nomic-embed-text' });
  const q = await e.query('disque plein');
  assert.equal(f.recu[0].textes[0], 'search_query: disque plein');
  assert.ok(Math.abs(q[0] - 0.6) < 1e-6 && Math.abs(q[1] - 0.8) < 1e-6, 'vecteur ramené à la norme 1');
  await e.query('disque plein');
  assert.equal(f.recu.length, 1, 'la même question ne repart pas');
  const d = await e.documents(['un', 'deux']);
  assert.deepEqual(f.recu[1], { route: 'embed', textes: ['search_document: un', 'search_document: deux'], model: 'nomic-embed-text' });
  assert.equal(d.length, 2);
  f.fermer();
});

test('un Ollama sans /api/embed : un texte à la fois, sans rien perdre', async () => {
  const f = await faux({ lot: false });
  const e = new Embedder({ url: f.url, model: 'bge-m3' });
  const d = await e.documents(['un', 'deux', 'trois']);
  assert.equal(d.length, 3);
  assert.deepEqual(f.recu.map(r => r.route), ['embeddings', 'embeddings', 'embeddings']);
  assert.equal(e.parLot, false);
  f.fermer();
});

test('le worker vectorise la file, puis refait les vecteurs d’un autre modèle ou d’une ancienne consigne', async () => {
  const f = await faux();
  const db = base();
  ingest.insert(db, { kind: 'note', title: 'Ancienne', body: 'vectorisée par un autre modèle' }, 'banc');
  ingest.insert(db, { kind: 'note', title: 'Même modèle', body: 'vectorisée sans consigne' }, 'banc');
  db.prepare(`UPDATE chunks SET vec=x'0000803f', dim=1, model='autre-modele', embedded=1 WHERE id=1`).run();
  db.prepare(`UPDATE chunks SET vec=x'0000803f', dim=1, model='nomic-embed-text', embedded=1 WHERE id=2`).run();
  ingest.insert(db, { kind: 'note', title: 'Nouvelle', body: 'en attente' }, 'banc');
  const e = new Embedder({ url: f.url, model: 'nomic-embed-text' });
  let repris = 0;
  const w = startWorker(db, e, { every: 3600000, surReprise: () => { repris++; } });
  for (let i = 0; i < 4; i++) { await w.tick(); await new Promise(r => setTimeout(r, 20)); }
  w.stop();
  const lignes = db.prepare('SELECT id, model, dim, embedded, vec FROM chunks ORDER BY id').all();
  assert.deepEqual(lignes.map(l => [l.model, l.dim, l.embedded]), Array(3).fill(['nomic-embed-text#2', 3, 1]));
  const v = blobToVec(lignes[0].vec);
  assert.ok(Math.abs(Math.hypot(...v) - 1) < 1e-5, 'vecteur stocké normalisé');
  assert.ok(f.recu.every(r => r.textes.every(t => t.startsWith('search_document: '))));
  assert.equal(w.etat.perimes, 0);
  assert.ok(repris >= 1, 'l’index est prévenu que des vecteurs ont changé');
  db.close(); f.fermer();
});

test('la recherche écarte les vecteurs d’un autre modèle, garde ceux du même sous une ancienne consigne', () => {
  const db = base();
  const { vecToBlob } = require('./db.js');
  const a = ingest.insert(db, { kind: 'note', title: 'Autre modèle', body: 'a' }, 'banc');
  const b = ingest.insert(db, { kind: 'note', title: 'Ancienne consigne', body: 'b' }, 'banc');
  const c = ingest.insert(db, { kind: 'note', title: 'À jour', body: 'c' }, 'banc');
  const poser = (id, v, m) => db.prepare('UPDATE chunks SET vec=?, dim=3, model=?, embedded=1 WHERE entry_id=?').run(vecToBlob(v), m, id);
  poser(a.id, [1, 0, 0], 'autre-modele'); poser(b.id, [0.8, 0.6, 0], 'nomic-embed-text'); poser(c.id, [0.6, 0.8, 0], 'nomic-embed-text#2');
  VEC.modele('nomic-embed-text#2');
  try {
    const r = VEC.proches(db, 'shared', Float32Array.from([1, 0, 0]), 5);
    assert.deepEqual(r.map(x => x.id), [b.id, c.id]);
  } finally { VEC.modele(null); }
  assert.equal(VEC.proches(db, 'shared', Float32Array.from([1, 0, 0]), 5).length, 3, 'sans modèle déclaré, aucun tri');
  db.close();
});
