'use strict';
/* La nature d'une entrée : un ÉVÉNEMENT (mémoire, espace shared) ou un
   SAVOIR (espace savoir).

     mémoire — ce qui s'est passé : une alerte, une panne, un relevé, un
               échange, une décision. Un fait daté.
     savoir  — ce qui reste vrai : une documentation, un guide, un manuel,
               une convention, une fiche de référence. Sans date.

   Le tri ne s'applique que si l'envoi ne nomme pas d'espace : un espace
   demandé est toujours respecté. Aucun modèle : des règles lisibles, et la
   raison du choix est rendue pour être gardée avec l'entrée. Dans le doute,
   la mémoire : c'est le comportement d'avant, et une alerte rangée dans le
   savoir serait plus gênante qu'un guide rangé dans la mémoire. */

/* Le genre annoncé par la source est le signal le plus sûr. */
const GENRE_SAVOIR = /(^|[._-])(docs?|documentation|manual|manuel|handbook|guide|howto|how-to|tutorial|tutoriel|tuto|reference|referentiel|standard|convention|policy|politique|kb|knowledge|savoir|faq|runbook|playbook|cheatsheet|spec|specification|glossary|glossaire|readme|wiki|skill)s?([._-]|$)/i;
const GENRE_MEMOIRE = /(^|[._-])(alert|alerte|alarm|incident|event|evenement|log|snapshot|scan|echange|exchange|decision|intervention|audit|ban|quarantine|notify|notification|status|state|change|changed|new|down|up|fixed|recorded|backup|update|deploy|blocker|ticket|session|metric|probe|sonde|heartbeat|topology|insight|pattern|analysis|wol|cmd|exec)([._-]|$)/i;

/* Étiquettes : mêmes mots, posés par la source ou par la personne. */
const ETIQ_SAVOIR = /^(docs?|documentation|manuel|manual|guide|howto|tutoriel|tutorial|reference|standard|convention|kb|faq|runbook|wiki|savoir|knowledge|procedure|procedures)$/i;
const ETIQ_MEMOIRE = /^(alerte?|alarm|incident|panne|outage|evenement|event|log|ticket)$/i;

/* Titre : la façon dont on nomme un document, dans les six langues de l'interface. */
const TITRE_SAVOIR = /^\s*(documentation|doc\b|manuel|manual|handbuch|guide|guía|guia|guida|anleitung|tutoriel|tutorial|how to\b|howto|comment\s|cómo\s|como\s|come\s|wie\s|proc[ée]dure|procedimiento|procedimento|procedura|verfahren|installation|instalaci[oó]n|instala[cç][aã]o|installazione|configuration|configuraci[oó]n|configura[cç][aã]o|configurazione|konfiguration|r[ée]f[ée]rence|referencia|refer[eê]ncia|riferimento|referenz|convention|standard|bonnes pratiques|best practices|faq|glossaire|glossary|aide-m[ée]moire|cheat ?sheet|mode d.emploi|notice|pr[ée]sentation de|overview|introduction)/i;
const TITRE_MEMOIRE = /\b(alerte?|alarm|incident|panne|outage|down|hors ligne|offline|injoignable|unreachable|tomb[ée]e?|[ée]chec|failed|failure|erreur|error|fehler|ausfall|ca[ií]d[oa]|fallo|falha|guasto|bloqu[ée]e?|blocked|d[ée]tect[ée]e?|detected|red[ée]marr[ée]e?|restarted|rebooted|r[ée]tabli|restored|resolved|r[ée]solu|nouvel appareil|new device|intrusion|attaque|attack|timeout|satur[ée]e?|critique|critical|warning)\b/i;

/* Corps : un document a une structure, un événement a une heure et un état. */
const HORODATAGE = /\b\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}|\b\d{1,2}:\d{2}:\d{2}\b|\b\d{1,2}\/\d{1,2}\/\d{2,4} \d{1,2}:\d{2}/;
const FICHIER_DOC = /\.(pdf|md|markdown|docx?|odt|rst|adoc|txt|html?)($|[?#])/i;

function nature(evt) {
  const e = evt || {};
  const genre = String(e.kind || '');
  const titre = String(e.title || '');
  const corps = String(e.body || '');
  const etiquettes = (Array.isArray(e.tags) ? e.tags : String(e.tags || '').split(/\s+/)).map(t => String(t).replace(/^#/, '').trim()).filter(Boolean);
  const meta = e.meta && typeof e.meta === 'object' && !Array.isArray(e.meta) ? e.meta : {};
  let savoir = 0, memoire = 0;
  const pour = [], contre = [];
  const s = (n, raison) => { savoir += n; pour.push(raison); };
  const m = (n, raison) => { memoire += n; contre.push(raison); };

  if (GENRE_MEMOIRE.test(genre)) m(4, 'genre « ' + genre.slice(0, 40) + ' »');
  if (GENRE_SAVOIR.test(genre)) s(4, 'genre « ' + genre.slice(0, 40) + ' »');
  if (etiquettes.some(t => ETIQ_SAVOIR.test(t))) s(2, 'étiquette de documentation');
  if (etiquettes.some(t => ETIQ_MEMOIRE.test(t))) m(2, 'étiquette d’événement');
  if (TITRE_SAVOIR.test(titre)) s(2, 'titre de document');
  if (TITRE_MEMOIRE.test(titre)) m(2, 'titre d’événement');
  if (HORODATAGE.test(titre)) m(2, 'heure dans le titre');

  /* la structure d'un document : titres de sections, étapes numérotées, longueur */
  const lignes = corps.split('\n');
  const sections = lignes.filter(l => /^\s{0,3}#{1,4}\s+\S/.test(l) || /^\s*\d+(\.\d+)+\s+\S/.test(l)).length;
  const etapes = lignes.filter(l => /^\s*\d{1,2}[.)]\s+\S/.test(l)).length;
  if (sections >= 2) s(2, sections + ' sections');
  if (etapes >= 3) s(1, etapes + ' étapes numérotées');
  if (corps.length >= 2500) s(1, 'texte long');
  const heures = (corps.match(new RegExp(HORODATAGE.source, 'g')) || []).length;
  if (heures >= 1) m(heures >= 3 ? 2 : 1, 'heures dans le texte');
  if (corps.length > 0 && corps.length < 400 && sections === 0) m(1, 'texte court');

  /* d'où ça vient : un fichier de documentation, ou un fait daté par sa source */
  const origine = [meta.url, meta.fichier, meta.file, meta.path, meta.chemin, e.ref].filter(v => typeof v === 'string').join(' ');
  if (FICHIER_DOC.test(origine)) s(2, 'fichier de documentation');
  if (e.occurred_at) {
    const d = new Date(e.occurred_at).getTime();
    if (Number.isFinite(d) && Math.abs(Date.now() - d) < 36e5 * 24 * 3650) m(1, 'fait daté par la source');
  }
  if (meta.severity || meta.gravite || meta.severite) m(2, 'gravité annoncée');

  /* Il faut une avance nette pour sortir de la mémoire. */
  const estSavoir = savoir >= 3 && savoir >= memoire + 2;
  return {
    espace: estSavoir ? 'savoir' : 'shared',
    raison: (estSavoir ? pour : contre.length ? contre : ['aucun signe de documentation']).slice(0, 3).join(', '),
    savoir, memoire,
  };
}

module.exports = { nature };
