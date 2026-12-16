'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { parse, decide } = require('./search.js');

test('« résume les alertes » : une demande de rédaction, pas une liste', () => {
  const p = parse('Résume les alertes');
  assert.equal(p.redige, true);
  assert.equal(p.intent, 'QUESTION');
  assert.deepEqual(p.toks, ['alertes'], 'le verbe ne part pas à la recherche');
  const hits = [{ source: 'mapmylan' }, { source: 'hub' }, { source: 'shared' }];
  assert.equal(decide(p, hits, 0.02).decision, 'SYNTHESE');
  assert.equal(decide(p, hits, 0.5).decision, 'SYNTHESE', 'même quand un résultat domine : on veut un texte');
  assert.equal(decide(p, [], 0).decision, 'VIDE');
});

test('les autres tournures de rédaction, et ce qui n’en est pas', () => {
  for (const q of ['peux-tu résumer les incidents de la semaine', 'explique l’incident de hier', 'fais le point sur le réseau', 'compare camera et stockage', 'synthétise les échanges'])
    assert.equal(parse(q).redige, true, q);
  for (const q of ['alertes réseau', 'bilan du réseau', 'camera-213', 'liste les workflows'])
    assert.equal(parse(q).redige, false, q);
  assert.deepEqual(parse('résume').toks, ['resume'], 'un verbe seul reste un terme : rien d’autre à chercher');
});

test('le pluriel trouve le singulier : « alertes » cherche alerte*', () => {
  const { ftsQuery } = require('./search.js');
  assert.equal(ftsQuery(['alertes', 'reseaux', 'cves', 'mapmylan', 'acces', 'bus']), '"alerte"* OR "reseau"* OR "cves"* OR "mapmylan"* OR "acce"* OR "bus"*');
});

test('recherche réelle : « Résume les alertes » remonte les alertes de MapMyLAN', async () => {
  const openDb = require('./db.js').open;
  const ingest = require('./ingest.js');
  const { search } = require('./search.js');
  const os = require('node:os'), path = require('node:path'), fs = require('node:fs');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'syn-'));
  const db = openDb(path.join(dir, 't.db'));
  ingest.insert(db, { kind: 'incident.network', title: 'Vulnérabilité CVE-2021-36260 sur camera-213', body: 'Alerte MapMyLAN, gravité critique.', tags: ['mapmylan', 'alerte', 'critical'] }, 'mapmylan');
  ingest.insert(db, { kind: 'network.alert', title: 'Port 23 ouvert sur pont-hue-38', body: 'Alerte MapMyLAN, gravité élevée.', tags: ['mapmylan', 'alerte', 'high'] }, 'mapmylan');
  ingest.insert(db, { kind: 'note', title: 'Recette de cuisine', body: 'Rien à voir.' }, 'hub');
  const r = await search(db, { q: 'Résume les alertes', ns: 'shared', limit: 8 });
  assert.equal(r.decision, 'SYNTHESE');
  const titres = r.hits.map(h => h.title);
  assert.ok(titres.some(t => /CVE-2021-36260/.test(t)) && titres.some(t => /Port 23/.test(t)), JSON.stringify(titres));
  assert.ok(!titres.some(t => /cuisine/.test(t)));
  fs.rmSync(dir, { recursive: true, force: true });
});

test('un résumé fait passer le grave devant : la CVE critique n’est pas noyée sous les « ne répond plus »', async () => {
  const openDb = require('./db.js').open;
  const ingest = require('./ingest.js');
  const { search } = require('./search.js');
  const os = require('node:os'), path = require('node:path'), fs = require('node:fs');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'syn-'));
  const db = openDb(path.join(dir, 't.db'));
  ingest.insert(db, { kind: 'incident.network', title: 'Vulnérabilité CVE-2019-0708 sur portable-40', body: 'Alerte MapMyLAN, gravité critique.', tags: ['mapmylan', 'alerte', 'critical'], occurred_at: new Date(Date.now() - 3 * 3600e3).toISOString() }, 'mapmylan');
  for (let i = 0; i < 20; i++)
    ingest.insert(db, { kind: 'network.alert', title: `Alerte : baie-${i} ne répond plus`, body: `Alerte MapMyLAN, gravité faible, appareil baie-${i}. Alerte réseau.`, tags: ['mapmylan', 'alerte', 'low'] }, 'mapmylan');
  const r = await search(db, { q: 'Résume les alertes', ns: 'shared', limit: 12 });
  const rang = r.hits.findIndex(h => /CVE-2019-0708/.test(h.title));
  assert.ok(rang >= 0 && rang < 3, `rang de la CVE : ${rang}`);
  const r2 = await search(db, { q: 'alertes', ns: 'shared', limit: 12 });
  assert.equal(r2.decision === 'SYNTHESE', false, 'une simple recherche ne change pas');
  fs.rmSync(dir, { recursive: true, force: true });
});

const { search } = require('./search');
test('trace (v4.1) : chaque étape réellement faite, mesurée ; les seuils réels ; les candidats vus, retenus ou écartés', async () => {
  const fs = require('node:fs'), os = require('node:os'), path = require('node:path');
  const { open } = require('./db');
  const ingest = require('./ingest');
  const db = open(path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'synapse-trace-')), 't.db'));
  for (let i = 0; i < 30; i++) ingest.insert(db, { ns: 'shared', kind: 'note', title: `Proxmox nœud ${i} redémarré`, body: `le nœud ${i} de proxmox a redémarré` }, 'vigie');
  /* sans modèle de vecteurs : l'étape est sautée et la trace dit pourquoi */
  const r = await search(db, { q: 'proxmox redémarré', ns: 'shared', limit: 5 });
  const t = r.trace;
  assert.ok(t, 'une trace');
  assert.deepEqual(t.etapes.map(e => e.nom), ['lexical', 'anticipee', 'vectorisation', 'vecteur', 'graphe', 'fusion']);
  for (const e of t.etapes) if (e.ms !== null && e.ms !== undefined) assert.ok(e.ms >= 0, e.nom);
  const somme = t.etapes.reduce((x, e) => x + (e.ms || 0), 0);
  assert.ok(somme <= r.took_ms + 0.5, `les étapes (${somme} ms) tiennent dans la durée totale (${r.took_ms} ms)`);
  const v = t.etapes.find(e => e.nom === 'vecteur');
  assert.equal(v.ms, null); assert.ok(v.saute, 'une étape sautée dit pourquoi');
  assert.equal(t.decision.seuil_direct, 0.30);
  assert.equal(t.decision.nom, r.decision);
  assert.equal(t.etapes.find(e => e.nom === 'anticipee').seuil, 0.45);
  assert.equal(t.candidats.filter(c => c.retenu).length, r.hits.length, 'les retenus sont exactement les résultats');
  assert.ok(t.candidats.length > r.hits.length, 'des candidats vus puis écartés');
  assert.deepEqual(t.candidats.filter(c => c.retenu).map(c => c.id), r.hits.map(h => h.id));
  /* avec un modèle de vecteurs qui tombe : sauté, la panne est dite */
  const r2 = await search(db, { q: 'proxmox redémarré', ns: 'shared', limit: 5, embed: async () => { throw new Error('ollama injoignable'); } });
  assert.match(r2.trace.etapes.find(e => e.nom === 'vectorisation').saute, /panne : ollama injoignable/);
});

test('couverture : un mot banal partagé ne passe plus devant la réponse trouvée par le sens', async () => {
  const openDb = require('./db.js').open;
  const ingest = require('./ingest.js');
  const { search } = require('./search.js');
  const { vecToBlob } = require('./db.js');
  const os = require('node:os'), path = require('node:path'), fs = require('node:fs');
  const db = openDb(path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'syn-')), 't.db'));
  const a = ingest.insert(db, { kind: 'incident.storage', title: 'Disque plein sur srv-app-01', body: 'Les journaux ont rempli /var.' }, 'banc');
  const b = ingest.insert(db, { kind: 'incident.power', title: 'Coupure électrique', body: 'Arrêt propre des serveurs.' }, 'banc');
  const c = ingest.insert(db, { kind: 'note', title: 'Plan d’adressage', body: 'VLAN 10 serveurs, 20 postes.' }, 'banc');
  /* le moteur de sens place le disque en premier, la coupure en troisième */
  const vecs = { [a.id]: [1, 0, 0], [c.id]: [0.8, 0.6, 0], [b.id]: [0.6, 0.8, 0] };
  for (const [id, v] of Object.entries(vecs))
    db.prepare('UPDATE chunks SET vec=?, dim=3, model=?, embedded=1 WHERE entry_id=?').run(vecToBlob(v), 'essai', Number(id));
  const r = await search(db, { q: 'plus de place sur le serveur applicatif', ns: 'shared', limit: 5, embed: async () => Float32Array.from([1, 0, 0]) });
  assert.equal(r.hits[0].title, 'Disque plein sur srv-app-01', JSON.stringify(r.hits.map(h => [h.title, h.parts])));
  /* une recherche exacte garde tout le poids du lexical */
  const e = await search(db, { q: 'coupure électrique', ns: 'shared', limit: 5, embed: async () => Float32Array.from([1, 0, 0]) });
  assert.equal(e.hits[0].title, 'Coupure électrique');
  db.close();
});

test('les mots qui posent la question ne partent pas à la recherche', () => {
  assert.deepEqual(parse('pourquoi le switch coupe ?').toks, ['switch', 'coupe']);
  assert.deepEqual(parse('comment nommer un serveur').toks, ['nommer', 'serveur']);
});
