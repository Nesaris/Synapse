'use strict';
/* Banc de mesure de la mémoire : un corpus réaliste (incidents, documents,
   conversations, conventions) et des questions posées comme le font les IA,
   y compris par reformulation. Rend recall@1, recall@5, MRR et la latence.

   node outils/banc-memoire.js            (lexical seul, sans Ollama)
   OLLAMA_URL=http://… node outils/banc-memoire.js   (avec les vecteurs)

   À relancer après chaque changement de la recherche : ce banc dit si on a
   gagné ou perdu. */

const os = require('node:os'), path = require('node:path'), fs = require('node:fs');
const { open } = require('../src/db.js');
const ingest = require('../src/ingest.js');
const { search } = require('../src/search.js');

const CORPUS = [
  ['incident.network', 'Boucle STP sur sw-core-01', 'Le switch coupait toutes les minutes. Cause : boucle de spanning tree après un câble branché deux fois. Correctif : retrait du câble, BPDU guard activé sur les ports d’accès.', ['reseau', 'switch']],
  ['incident.service', 'relay ne renouvelle plus le certificat', 'Le renouvellement ACME échouait : le port 80 était fermé par le pare-feu. Correctif : règle ouverte vers relay, renouvellement relancé.', ['relay', 'certificat']],
  ['incident.storage', 'Disque plein sur srv-app-01', 'Les journaux Docker ont rempli /var. Correctif : rotation des journaux (max-size 50m) et purge des images inutilisées.', ['disque', 'docker']],
  ['incident.network', 'Perte de DNS sur le VLAN invités', 'Le DHCP distribuait une ancienne adresse de résolveur. Correctif : option 6 mise à jour sur la passerelle.', ['dns', 'vlan']],
  ['incident.security', 'Scan de ports depuis 192.0.2.77', 'Plus de 400 ports sondés en une minute sur la passerelle. VIGIE a bloqué l’adresse pendant 24 heures.', ['vigie', 'scan']],
  ['incident.service', 'nexarc : agent hors ligne sur nas-01', 'L’agent ne remontait plus rien après une mise à jour du système. Correctif : redémarrage du service et ré-enrôlement.', ['nexarc', 'agent']],
  ['incident.virt', 'Migration de VM échouée sur pve-02', 'Le stockage partagé était monté en lecture seule. Correctif : remontage du volume NFS puis nouvelle migration.', ['proxmox', 'vm']],
  ['incident.power', 'Coupure électrique du local technique', 'L’onduleur a tenu 12 minutes. Arrêt propre des serveurs déclenché à 20 % de batterie.', ['onduleur']],
  ['note', 'Procédure de sauvegarde Proxmox', 'Sauvegarde nocturne à 2 h vers le NAS, rétention 7 jours, test de restauration chaque premier lundi du mois.', ['sauvegarde', 'proxmox']],
  ['note', 'Plan d’adressage des VLAN', 'VLAN 10 serveurs, 20 postes, 30 invités, 40 caméras, 50 gestion. Aucune règle ne laisse passer 30 vers 10.', ['vlan', 'adressage']],
  ['doc', 'Politique de mots de passe', 'Douze caractères au minimum, gestionnaire obligatoire, double authentification sur tous les accès administrateur.', ['securite']],
  ['doc', 'Guide d’arrivée d’un nouvel employé', 'Créer le compte, l’ajouter au groupe de son équipe, lui remettre un poste configuré et le badge.', ['rh', 'compte']],
  ['doc', 'Contrat de maintenance de l’imprimante', 'Intervention sous 48 heures, toner inclus, contact du prestataire dans le registre des fournisseurs.', ['imprimante']],
  ['decision', 'Choix de Proxmox plutôt que VMware', 'Décision de mars : coût de licence trop élevé, Proxmox couvre les besoins de haute disponibilité.', ['decision', 'proxmox']],
  ['decision', 'Pas de WireGuard ouvert sur Internet', 'Décision : l’accès distant passe uniquement par le reverse proxy authentifié, jamais par un VPN exposé.', ['decision', 'acces']],
  ['convention', 'Convention de nommage des machines', 'Format type-site-numéro : srv-app-01, sw-core-01, ap-etage2-03. Toujours en minuscules.', ['nommage']],
  ['convention', 'Convention de code Node.js', 'Zéro dépendance, node:test pour les essais, jamais de secret dans un fichier, erreurs journalisées sans données personnelles.', ['code', 'node']],
  ['convention', 'Règle des commits', 'Un sujet par commit, message en anglais à l’impératif, version incrémentée à chaque livraison.', ['git']],
  ['conversation', 'Échange : lenteur du Wi-Fi à l’étage', 'L’utilisateur se plaignait de débits faibles. Le canal 6 était saturé par les voisins ; passage au canal 36 en 5 GHz, problème réglé.', ['wifi']],
  ['conversation', 'Échange : accès à l’imprimante', 'Le poste d’Alice n’imprimait plus : le pilote était obsolète. Réinstallation du pilote du constructeur.', ['imprimante', 'poste']],
  ['conversation', 'Échange : choix du modèle Ollama', 'Sur Mac mini 16 Go, un modèle de 8 milliards de paramètres quantifié tient avec le contexte à 8 000 jetons.', ['ollama', 'modele']],
  ['incident.service', 'Alertes mail non reçues', 'Nesmail ne recevait rien : la boîte avait atteint son quota. Correctif : purge et alerte à 80 % de remplissage.', ['nesmail', 'mail']],
  ['incident.network', 'Latence élevée vers le fournisseur', 'Perte de paquets sur la liaison fibre, 12 %. Le fournisseur a remplacé le boîtier optique.', ['wan', 'latence']],
  ['note', 'Fenêtre de maintenance', 'Les mises à jour se font le mardi entre 22 h et minuit, annoncées la veille par courriel.', ['maintenance']],
  ['note', 'Contacts d’astreinte', 'Astreinte réseau : Alice Martin. Astreinte systèmes : Bob Durand. Escalade par téléphone après 15 minutes.', ['astreinte']],
];

/* [question, titre attendu, genre]  — « reformulation » = peu de mots communs */
const CAS = [
  ['pourquoi le switch coupe', 'Boucle STP', 'reformulation'],
  ['sw-core-01 boucle', 'Boucle STP', 'exact'],
  ['le certificat ne se renouvelle plus', 'relay ne renouvelle', 'exact'],
  ['le https de relay est expiré', 'relay ne renouvelle', 'reformulation'],
  ['plus de place sur le serveur applicatif', 'Disque plein', 'reformulation'],
  ['srv-app-01 disque', 'Disque plein', 'exact'],
  ['les invités n’arrivent plus à résoudre les noms', 'Perte de DNS', 'reformulation'],
  ['qui a scanné la passerelle', 'Scan de ports', 'reformulation'],
  ['192.0.2.77', 'Scan de ports', 'exact'],
  ['l’agent du nas ne répond plus', 'agent hors ligne', 'reformulation'],
  ['pourquoi la migration de machine virtuelle a échoué', 'Migration de VM', 'reformulation'],
  ['que s’est-il passé quand le courant a sauté', 'Coupure électrique', 'reformulation'],
  ['comment sont faites les sauvegardes', 'Procédure de sauvegarde', 'reformulation'],
  ['quel VLAN pour les caméras', 'Plan d’adressage', 'reformulation'],
  ['règles sur les mots de passe', 'Politique de mots de passe', 'exact'],
  ['que faire quand quelqu’un arrive dans l’entreprise', 'Guide d’arrivée', 'reformulation'],
  ['dépannage de l’imprimante sous contrat', 'Contrat de maintenance', 'reformulation'],
  ['pourquoi on n’utilise pas VMware', 'Choix de Proxmox', 'reformulation'],
  ['peut-on exposer un VPN', 'Pas de WireGuard', 'reformulation'],
  ['comment nommer un nouveau serveur', 'Convention de nommage', 'reformulation'],
  ['dépendances npm autorisées', 'Convention de code Node.js', 'reformulation'],
  ['comment écrire un message de commit', 'Règle des commits', 'reformulation'],
  ['le wifi est lent au premier étage', 'lenteur du Wi-Fi', 'exact'],
  ['le pilote d’impression d’Alice', 'accès à l’imprimante', 'reformulation'],
  ['quelle taille de modèle sur un Mac mini', 'choix du modèle Ollama', 'reformulation'],
  ['pourquoi on ne reçoit plus les alertes par courriel', 'Alertes mail', 'reformulation'],
  ['la fibre perd des paquets', 'Latence élevée', 'reformulation'],
  ['quand mettre à jour les serveurs', 'Fenêtre de maintenance', 'reformulation'],
  ['qui appeler la nuit pour le réseau', 'Contacts d’astreinte', 'reformulation'],
  ['BPDU guard', 'Boucle STP', 'exact'],
];

async function main() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'banc-'));
  const db = open(path.join(dir, 'b.db'));
  for (const [kind, title, body, tags] of CORPUS) ingest.insert(db, { kind, title, body, tags }, 'banc');

  /* BANC_PREFIXE : aucun | requete | tout — les consignes que le modèle de
     vecteurs attend devant un document et devant une question. */
  let embed = null;
  if (process.env.OLLAMA_URL) {
    const { Embedder } = require('../src/embed.js');
    const { vecToBlob } = require('../src/db.js');
    const e = new Embedder();
    const mode = process.env.BANC_PREFIXE || 'produit';
    /* BANC_PD / BANC_PQ : préfixes libres, pour essayer un autre modèle. */
    const PD = process.env.BANC_PD != null ? process.env.BANC_PD : (mode === 'tout' ? 'search_document: ' : '');
    const PQ = process.env.BANC_PQ != null ? process.env.BANC_PQ : (mode === 'aucun' ? '' : 'search_query: ');
    const doc = t => mode === 'produit' ? e.document(t) : e.raw(PD + t);
    const qry = t => mode === 'produit' ? e.query(t) : e.raw(PQ + t).then(v => Float32Array.from(v));
    if (await e.health()) {
      const upd = db.prepare('UPDATE chunks SET vec=?, dim=?, model=?, embedded=1 WHERE id=?');
      for (const c of db.prepare('SELECT id, text FROM chunks WHERE embedded=0').all()) {
        const v = await doc(c.text); upd.run(vecToBlob(v), v.length, e.model, c.id);
      }
      embed = qry;
      console.log('vecteurs : ' + e.model + ' · préfixes : ' + mode);
    } else console.log('vecteurs injoignables : lexical seul');
  }

  const par = { exact: [], reformulation: [] }, ms = [];
  const rates = [];
  for (const [q, attendu, genre] of CAS) {
    const t0 = process.hrtime.bigint();
    const r = await search(db, { q, ns: 'shared', limit: 10, embed });
    ms.push(Number(process.hrtime.bigint() - t0) / 1e6);
    const rang = r.hits.findIndex(h => h.title.includes(attendu)) + 1;   /* 0 = absent */
    par[genre].push(rang);
    if (rang !== 1) rates.push(`${rang || '—'}  ${q}` + (process.env.BANC_DETAIL ? r.hits.slice(0, 4).map(h => `\n       ${h.title.slice(0, 40)}  ${JSON.stringify(h.parts)}`).join('') : ''));
  }
  const resume = (nom, rangs) => {
    const n = rangs.length, at = k => rangs.filter(r => r > 0 && r <= k).length / n * 100;
    const mrr = rangs.reduce((s, r) => s + (r ? 1 / r : 0), 0) / n;
    console.log(`${nom.padEnd(14)} n=${String(n).padEnd(3)} @1 ${at(1).toFixed(0).padStart(3)}%  @5 ${at(5).toFixed(0).padStart(3)}%  MRR ${mrr.toFixed(3)}`);
  };
  resume('exact', par.exact);
  resume('reformulation', par.reformulation);
  resume('TOUT', [...par.exact, ...par.reformulation]);
  ms.sort((a, b) => a - b);
  console.log(`latence médiane ${ms[ms.length >> 1].toFixed(1)} ms · max ${ms[ms.length - 1].toFixed(1)} ms · mode ${embed ? 'hybride' : 'lexical seul'}`);
  if (rates.length) console.log('\nrang ≠ 1 :\n  ' + rates.join('\n  '));
  db.close();
}
main().catch(e => { console.error(e); process.exit(1); });
