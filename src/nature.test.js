'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { nature } = require('./nature.js');

const DOC = '# Trunk SIP\n\nCe guide décrit la déclaration d’un trunk.\n\n## Prérequis\n\nUn compte chez l’opérateur.\n\n## Étapes\n\n1. Ouvrir la console\n2. Ajouter le trunk\n3. Saisir les identifiants\n';

test('savoir : une documentation, un guide, une convention', () => {
  for (const e of [
    { kind: 'doc', title: 'Documentation du standard téléphonique : trunk SIP', body: DOC },
    { kind: 'note', title: 'Guide : ajouter un poste au standard téléphonique', body: DOC },
    { kind: 'note', title: 'How to replace a failed disk in the NAS', body: DOC },
    { kind: 'kb.article', title: 'VLAN voix', body: 'Le VLAN 30 porte la téléphonie.' },
    { kind: 'note', title: 'Notes de câblage', body: DOC, meta: { fichier: 'cablage.pdf' } },
    { kind: 'note.manuelle', title: 'Convention de nommage des switchs', body: 'sw-<baie>-<rang>', tags: ['convention'] },
    { kind: 'note', title: 'Procédure de sauvegarde du pare-feu', body: DOC },
  ]) assert.equal(nature(e).espace, 'savoir', e.title + ' → ' + JSON.stringify(nature(e)));
});

test('mémoire : une alerte, une panne, un relevé, un échange', () => {
  for (const e of [
    { kind: 'network.alert', title: 'Switch sw-b2 injoignable', body: 'Plus de réponse depuis 192.0.2.14.' },
    { kind: 'security.alert', title: 'Guide de connexion refusé 14 fois', body: DOC },
    { kind: 'incident.network', title: 'Procédure appliquée : lien fibre rétabli', body: '2026-12-17 08:14 lien de nouveau actif' },
    { kind: 'note', title: 'Onduleur de la baie B2 tombé à 08:14:02', body: 'Bascule sur batterie.' },
    { kind: 'network.device.new', title: 'Nouvel appareil sur le VLAN invités', body: '' },
    { kind: 'echange', title: 'Comment configurer le VLAN voix ?', body: 'Réponse donnée.' },
    { kind: 'note', title: 'Pensée du jour', body: 'Vérifier le stock de câbles.' },
    { kind: 'note.manuelle', title: 'Changer le filtre de la baie B2', body: 'Tous les six mois.' },
    { kind: 'alert', title: 'Documentation indisponible : erreur 502', body: 'Le wiki ne répond plus.', meta: { severity: 'high' } },
  ]) assert.equal(nature(e).espace, 'shared', e.title + ' → ' + JSON.stringify(nature(e)));
});

test('la raison est donnée, et rien ne casse sur une entrée vide', () => {
  assert.match(nature({ kind: 'doc', title: 'Manuel', body: DOC }).raison, /genre/);
  assert.equal(nature({}).espace, 'shared');
  assert.equal(nature(null).espace, 'shared');
  assert.equal(nature({ kind: 'note', title: 'x', tags: 'a b', meta: 'pas un objet' }).espace, 'shared');
});
