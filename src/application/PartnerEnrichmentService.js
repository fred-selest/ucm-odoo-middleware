'use strict';

/**
 * Enrichissement SIRENE d'une fiche entreprise CRM — version sécurisée.
 *
 * Règle d'or : on n'écrit des données légales (SIRET, TVA, adresse) QUE si
 * l'entreprise est identifiée avec certitude :
 *   1. SIRET déjà saisi (14 chiffres)        → recherche exacte par SIRET
 *   2. TVA intracom française saisie         → SIREN extrait → siège
 *   3. Sinon, recherche par nom : il faut UNE seule entreprise active dont la
 *      raison sociale / le nom commercial / le sigle / une enseigne correspond
 *      EXACTEMENT au nom (casse, accents, ponctuation et forme juridique ignorés).
 * Homonymes ou correspondance approximative → aucune écriture de données, une
 * note « à vérifier » listant les candidats est posée dans le chatter.
 *
 * Toujours : champs déjà remplis jamais écrasés (enrichFromSirene + Google
 * Places ne complètent que le vide), type de fiche jamais modifié.
 * La recherche par NOM est réservée aux fiches « société » : un particulier
 * pourrait porter le nom exact d'une entreprise individuelle. Odoo 19.3 ne
 * marque une fiche « société » que si elle a une TVA ; pour les autres, la
 * saisie d'un SIRET (ou d'une TVA) est le geste explicite qui déclenche
 * l'enrichissement — sans ambiguïté possible.
 */

const LEGAL_FORMS = [
  'sas', 'sasu', 'sarl', 'eurl', 'sa', 'sci', 'snc', 'scs', 'sca', 'scop', 'scp',
  'selarl', 'selas', 'sem', 'gie', 'ei', 'eirl', 'earl', 'gaec', 'sccv',
  'societe', 'ste', 'ets', 'etablissements', 'etablissement', 'cie', 'compagnie',
];
const LEGAL_RE = new RegExp(`\\b(${LEGAL_FORMS.join('|')})\\b`, 'g');

/** Normalise un nom d'entreprise pour une comparaison exacte tolérante. */
function normalizeCompanyName(name) {
  return String(name || '')
    .normalize('NFD').replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/\./g, '')            // S.A.R.L. → sarl
    .replace(/&/g, ' et ')
    .replace(/[^a-z0-9]+/g, ' ')
    .replace(LEGAL_RE, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function candidateNames(c) {
  return [c.denomination, c.nomCommercial, c.sigle, ...(c.enseignes || [])].filter(Boolean);
}

/**
 * Choisit l'établissement à utiliser parmi les résultats d'une recherche par nom.
 * @returns {{ match: object|null, reason: string, candidates: object[] }}
 */
function pickConfidentMatch(searchName, results) {
  const target = normalizeCompanyName(searchName);
  const actifs = (results || []).filter((r) => r && r.actif !== false);
  if (!target || target.length < 2) return { match: null, reason: 'nom inexploitable', candidates: [] };

  const exact = actifs.filter((r) => candidateNames(r).some((n) => normalizeCompanyName(n) === target));
  const sirens = [...new Set(exact.map((r) => r.siren).filter(Boolean))];

  if (sirens.length === 1) {
    const sameCompany = exact.filter((r) => r.siren === sirens[0]);
    return {
      match: sameCompany.find((r) => r.siege) || sameCompany[0],
      reason: 'correspondance exacte unique',
      candidates: [],
    };
  }
  return {
    match: null,
    reason: sirens.length > 1
      ? `${sirens.length} entreprises homonymes`
      : 'aucune correspondance exacte',
    candidates: (sirens.length > 1 ? exact : actifs).slice(0, 3),
  };
}

function cleanDigits(s) {
  return String(s || '').replace(/\D/g, '');
}

/** SIREN extrait d'un numéro de TVA français (FRkk + 9 chiffres), sinon null. */
function sirenFromVat(vat) {
  const m = String(vat || '').replace(/\s/g, '').toUpperCase().match(/^FR[0-9A-Z]{2}(\d{9})$/);
  return m ? m[1] : null;
}

class PartnerEnrichmentService {
  /**
   * @param {object} deps
   * @param {object} deps.crm                 client CRM (getContactFull, enrichFromSirene, updateContact, addContactNote)
   * @param {object} [deps.sireneService]     API INSEE
   * @param {object} [deps.annuaireService]   API Annuaire Entreprises (repli)
   * @param {object} [deps.googlePlacesService]
   * @param {object} [deps.logger]
   */
  constructor({ crm, sireneService, annuaireService, googlePlacesService, logger }) {
    this.crm = crm;
    this.sirene = sireneService;
    this.annuaire = annuaireService;
    this.places = googlePlacesService;
    this.logger = logger || { info() {}, warn() {}, error() {} };
  }

  /** Interroge SIRENE puis l'Annuaire (repli) avec la méthode donnée. */
  async _lookup(method, arg, limit) {
    for (const svc of [this.sirene, this.annuaire]) {
      if (!svc || (svc === this.sirene && !svc.isConfigured)) continue;
      try {
        const r = await svc[method](arg, limit);
        const list = Array.isArray(r) ? r : (r ? [r] : []);
        if (list.length) return list;
      } catch (err) {
        this.logger.warn('Enrichissement: source indisponible', { method, error: err.message });
      }
    }
    return [];
  }

  /**
   * Enrichit la fiche `partnerId`. Ne fait confiance qu'à la fiche relue dans
   * le CRM (jamais au corps du webhook).
   * @returns {Promise<{ok: boolean, enriched?: boolean, skipped?: boolean, reason: string, siret?: string}>}
   */
  async enrichPartner(partnerId) {
    const id = Number(partnerId);
    if (!Number.isInteger(id) || id <= 0) return { ok: false, reason: 'identifiant invalide' };

    const p = await this.crm.getContactFull(id);
    if (!p) return { ok: true, skipped: true, reason: 'contact introuvable' };

    const name = (p.name || '').trim();
    const siret = cleanDigits(p.companyRegistry);
    const siren = sirenFromVat(p.vat);
    const hasLegalId = siret.length === 14 || !!siren;

    if (!p.isCompany && !hasLegalId) {
      return { ok: true, skipped: true, reason: 'ni société ni SIRET/TVA saisi : pas d\'enrichissement' };
    }
    if (!hasLegalId && (!name || name.startsWith('Inconnu '))) {
      return { ok: true, skipped: true, reason: 'pas de nom exploitable' };
    }

    const hasAddress = !!(p.street?.trim() && p.city?.trim());
    if (hasAddress && siret && p.vat?.trim()) {
      return { ok: true, skipped: true, reason: 'fiche déjà complète' };
    }

    // 1-2. Identifiant légal saisi → identité certaine
    let match = null;
    let how = '';
    if (siret.length === 14) {
      const found = (await this._lookup('searchBySiret', siret))[0] || null;
      // L'établissement renvoyé doit être EXACTEMENT celui saisi (l'Annuaire
      // peut retomber sur le siège : adresse d'un autre établissement → refus)
      match = found && cleanDigits(found.siret) === siret ? found : null;
      how = 'SIRET saisi';
    } else if (siren) {
      const list = await this._lookup('searchBySiren', siren);
      const ul = list.find((r) => r.siege) || list[0] || null;
      // L'API INSEE /siren renvoie l'unité légale sans adresse : on suit le SIRET du siège
      const siegeSiret = ul && !ul.adresse ? (ul.siret || ul.siretSiege) : null;
      match = siegeSiret ? ((await this._lookup('searchBySiret', siegeSiret))[0] || ul) : ul;
      if (match && cleanDigits(match.siret).slice(0, 9) !== siren && cleanDigits(match.siren) !== siren) match = null;
      how = 'TVA saisie';
    } else if (siret || p.vat?.trim()) {
      return { ok: true, skipped: true, reason: 'SIRET/TVA saisi mais non exploitable — vérification manuelle' };
    } else {
      // 3. Recherche par nom : correspondance exacte et unique exigée
      const results = await this._lookup('searchByName', name, 10);
      const pick = pickConfidentMatch(name, results);
      if (!pick.match) {
        await this._noteCandidates(id, name, pick);
        this.logger.info('Enrichissement: pas d\'identification certaine', { partnerId: id, reason: pick.reason });
        return { ok: true, skipped: true, reason: pick.reason };
      }
      match = pick.match;
      how = 'nom exact unique';
    }

    if (!match) return { ok: true, skipped: true, reason: `aucun résultat (${how})` };

    // Le type de fiche (société / particulier) reste celui choisi dans Odoo
    await this.crm.enrichFromSirene(id, match, { setCompanyType: false });
    this.logger.info('Enrichissement SIRENE appliqué', { partnerId: id, siret: match.siret, via: how });

    await this._completeFromPlaces(id, p, name, match);
    return { ok: true, enriched: true, reason: how, siret: match.siret, source: match.source };
  }

  /** Google Places : téléphone / site web, uniquement s'ils sont vides. */
  async _completeFromPlaces(id, p, name, match) {
    if (!this.places?.isConfigured) return;
    try {
      const data = await this.places.search(match.denomination || name, match.adresse?.commune || '');
      if (!data) return;
      const updates = {};
      if (data.phoneIntl && !p.phone?.trim()) updates.phone = data.phoneIntl;
      if (data.website && !p.website?.trim()) updates.website = data.website;
      if (!Object.keys(updates).length) return;
      await this.crm.updateContact(id, updates);
      const lines = ['Complété via Google Places (champs vides uniquement)'];
      if (updates.phone) lines.push(`Téléphone : ${updates.phone}`);
      if (updates.website) lines.push(`Site web : ${updates.website}`);
      await this.crm.addContactNote?.(id, lines.join('\n')).catch(() => {});
    } catch (err) {
      this.logger.warn('Enrichissement Google Places: erreur (non bloquante)', { error: err.message });
    }
  }

  async _noteCandidates(id, name, pick) {
    if (!pick.candidates.length || !this.crm.addContactNote) return;
    const lines = [
      `Enrichissement SIRENE non appliqué (${pick.reason}) pour « ${name} ».`,
      'Saisissez le SIRET sur la fiche pour lancer l\'enrichissement automatique. Candidats :',
      ...pick.candidates.map((c) => `• ${c.denomination || '?'} — SIRET ${c.siret || '?'} — ${c.adresse?.codePostal || ''} ${c.adresse?.commune || ''}`.trim()),
    ];
    await this.crm.addContactNote(id, lines.join('\n')).catch(() => {});
  }
}

module.exports = {
  PartnerEnrichmentService,
  normalizeCompanyName,
  pickConfidentMatch,
  sirenFromVat,
};
