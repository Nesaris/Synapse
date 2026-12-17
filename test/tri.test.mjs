// Tri automatique entre la mémoire (shared) et le savoir, à l'arrivée d'une entrée.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { lancer, service, JETON_HUB } from './instance.mjs';

const inst = await lancer();
after(() => inst.arreter());
const hub = service(inst, JETON_HUB);
const GUIDE = '# Trunk SIP\n\nCe guide décrit la déclaration.\n\n## Prérequis\n\nUn compte.\n\n## Étapes\n\n1. Ouvrir\n2. Ajouter\n3. Saisir\n';
const fiche = async id => (await hub.get('/v1/entry?id=' + id)).json;

test('sans espace demandé : une documentation va au savoir, un événement à la mémoire', async () => {
  const doc = await hub.post('/v1/ingest', { kind: 'doc', title: 'Documentation du standard téléphonique : trunk SIP', body: GUIDE });
  assert.equal(doc.status, 202, doc.texte);
  assert.equal(doc.json.ns, 'savoir');
  const f = await fiche(doc.json.id);
  assert.equal(f.ns, 'savoir');
  assert.match(f.meta.tri, /genre/, 'la raison du tri est gardée');
  const alerte = await hub.post('/v1/ingest', { kind: 'network.alert', title: 'Switch de la baie B2 injoignable', body: 'Plus de réponse depuis 192.0.2.14.' });
  assert.equal(alerte.json.ns, 'shared');
  assert.equal((await fiche(alerte.json.id)).meta.tri, undefined);
  const lot = await hub.post('/v1/ingest/batch', { events: [{ kind: 'kb.article', title: 'Guide : remplacer un disque du NAS', body: GUIDE }, { kind: 'incident.storage', title: 'Disque 3 du NAS en panne', body: 'Remplacé.' }] });
  assert.deepEqual([(await fiche(lot.json.results[0].id)).ns, (await fiche(lot.json.results[1].id)).ns], ['savoir', 'shared']);
});

test('un espace demandé est respecté, dans un sens comme dans l’autre', async () => {
  assert.equal((await hub.post('/v1/ingest', { kind: 'doc', title: 'Guide gardé en mémoire à la demande', body: GUIDE, ns: 'shared' })).json.ns, 'shared');
  assert.equal((await hub.post('/v1/ingest', { kind: 'network.alert', title: 'Alerte rangée au savoir à la demande', body: 'Rien à signaler.', ns: 'savoir' })).json.ns, 'savoir');
});

test('un fait déjà connu de la mémoire y reste : le rejeu ne crée pas un double au savoir', async () => {
  const e = { kind: 'doc', title: 'Manuel du routeur de secours', body: GUIDE };
  const avant = await hub.post('/v1/ingest', { ...e, ns: 'shared' });
  const rejeu = await hub.post('/v1/ingest', e);
  assert.equal(rejeu.json.ns, 'shared');
  assert.equal(rejeu.json.id, avant.json.id);
  assert.equal(rejeu.json.duplicate, true);
});
