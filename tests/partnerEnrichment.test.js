'use strict';

const {
  PartnerEnrichmentService,
  normalizeCompanyName,
  pickConfidentMatch,
  sirenFromVat,
} = require('../src/application/PartnerEnrichmentService');

const etab = (o) => ({ actif: true, siege: true, source: 'sirene_insee', adresse: { commune: 'COLMAR', codePostal: '68000' }, ...o });

function makeService({ partner, byName = [], bySiret = {}, bySiren = {}, places = null } = {}) {
  const crm = {
    getContactFull: jest.fn().mockResolvedValue(partner),
    enrichFromSirene: jest.fn().mockResolvedValue({}),
    updateContact: jest.fn().mockResolvedValue(true),
    addContactNote: jest.fn().mockResolvedValue(true),
  };
  const sireneService = {
    isConfigured: true,
    searchByName: jest.fn().mockResolvedValue(byName),
    searchBySiret: jest.fn(async (s) => bySiret[s] || null),
    searchBySiren: jest.fn(async (s) => bySiren[s] || null),
  };
  const googlePlacesService = places ? { isConfigured: true, search: jest.fn().mockResolvedValue(places) } : null;
  const svc = new PartnerEnrichmentService({ crm, sireneService, annuaireService: null, googlePlacesService });
  return { svc, crm, sireneService, googlePlacesService };
}

const company = (o) => ({ id: 42, name: 'Selest Informatique', isCompany: true, street: null, city: null, phone: null, website: null, vat: null, companyRegistry: null, ...o });

describe('normalizeCompanyName / pickConfidentMatch', () => {
  test('ignore casse, accents, ponctuation et forme juridique', () => {
    expect(normalizeCompanyName('SELEST INFORMATIQUE SAS')).toBe('selest informatique');
    expect(normalizeCompanyName('Sélest-Informatique, S.A.R.L.')).toBe('selest informatique');
    expect(normalizeCompanyName('Dupont & Fils')).toBe(normalizeCompanyName('DUPONT ET FILS'));
  });

  test('une seule entreprise au nom exact → retenue (siège de préférence)', () => {
    const r = pickConfidentMatch('Selest Informatique', [
      etab({ siren: '799133020', siret: '79913302000039', denomination: 'SELEST INFORMATIQUE', siege: true }),
      etab({ siren: '111111111', siret: '11111111100010', denomination: 'SELEST INFORMATIQUE CONSEIL' }),
    ]);
    expect(r.match.siret).toBe('79913302000039');
  });

  test('homonymes (2 SIREN au même nom) → aucun choix', () => {
    const r = pickConfidentMatch('Garage Martin', [
      etab({ siren: '111111111', siret: '11111111100010', denomination: 'GARAGE MARTIN' }),
      etab({ siren: '222222222', siret: '22222222200010', denomination: 'GARAGE MARTIN' }),
    ]);
    expect(r.match).toBeNull();
    expect(r.reason).toMatch(/homonymes/);
    expect(r.candidates).toHaveLength(2);
  });

  test('nom approchant seulement → aucun choix', () => {
    const r = pickConfidentMatch('Martin', [etab({ siren: '1', siret: '1', denomination: 'GARAGE MARTIN' })]);
    expect(r.match).toBeNull();
  });

  test('entreprise fermée ignorée', () => {
    const r = pickConfidentMatch('Acme', [etab({ siren: '1', siret: '1', denomination: 'ACME', actif: false })]);
    expect(r.match).toBeNull();
  });

  test('sirenFromVat', () => {
    expect(sirenFromVat('FR 52 799133020')).toBe('799133020');
    expect(sirenFromVat('DE123456789')).toBeNull();
  });
});

describe('PartnerEnrichmentService.enrichPartner', () => {
  test('particulier sans SIRET/TVA → jamais enrichi (même nom exact d\'une EI)', async () => {
    const { svc, crm, sireneService } = makeService({ partner: company({ isCompany: false, name: 'Jean Martin' }) });
    const r = await svc.enrichPartner(42);
    expect(r.skipped).toBe(true);
    expect(sireneService.searchByName).not.toHaveBeenCalled();
    expect(crm.enrichFromSirene).not.toHaveBeenCalled();
  });

  test('identifiant invalide → refus', async () => {
    const { svc } = makeService({ partner: company() });
    expect((await svc.enrichPartner('1; drop')).ok).toBe(false);
  });

  test('nom exact unique → enrichi', async () => {
    const m = etab({ siren: '799133020', siret: '79913302000039', denomination: 'SELEST INFORMATIQUE' });
    const { svc, crm } = makeService({ partner: company(), byName: [m] });
    const r = await svc.enrichPartner(42);
    expect(r.enriched).toBe(true);
    expect(crm.enrichFromSirene).toHaveBeenCalledWith(42, m, { setCompanyType: false });
  });

  test('homonymes → aucune écriture de données, note « à vérifier »', async () => {
    const { svc, crm } = makeService({
      partner: company({ name: 'Garage Martin' }),
      byName: [
        etab({ siren: '111111111', siret: '11111111100010', denomination: 'GARAGE MARTIN' }),
        etab({ siren: '222222222', siret: '22222222200010', denomination: 'GARAGE MARTIN' }),
      ],
    });
    const r = await svc.enrichPartner(42);
    expect(r.skipped).toBe(true);
    expect(crm.enrichFromSirene).not.toHaveBeenCalled();
    expect(crm.updateContact).not.toHaveBeenCalled();
    expect(crm.addContactNote).toHaveBeenCalledWith(42, expect.stringMatching(/non appliqué/));
  });

  test('SIRET saisi → recherche exacte par SIRET, pas par nom', async () => {
    const m = etab({ siren: '799133020', siret: '79913302000039', denomination: 'SELEST INFORMATIQUE' });
    const { svc, crm, sireneService } = makeService({
      partner: company({ name: 'Nom quelconque', companyRegistry: '799 133 020 00039' }),
      bySiret: { '79913302000039': m },
    });
    const r = await svc.enrichPartner(42);
    expect(r.enriched).toBe(true);
    expect(sireneService.searchByName).not.toHaveBeenCalled();
    expect(crm.enrichFromSirene).toHaveBeenCalledWith(42, m, { setCompanyType: false });
  });

  test('SIRET saisi mais la source renvoie un autre établissement → refus', async () => {
    const { svc, crm } = makeService({
      partner: company({ companyRegistry: '79913302000047' }),
      bySiret: { '79913302000047': etab({ siren: '799133020', siret: '79913302000039' }) },
    });
    const r = await svc.enrichPartner(42);
    expect(r.skipped).toBe(true);
    expect(crm.enrichFromSirene).not.toHaveBeenCalled();
  });

  test('TVA saisie → SIREN → siège (INSEE sans adresse → suit le SIRET du siège)', async () => {
    const siege = etab({ siren: '799133020', siret: '79913302000039', denomination: 'SELEST INFORMATIQUE' });
    const { svc, crm } = makeService({
      partner: company({ vat: 'FR52799133020' }),
      bySiren: { '799133020': { siren: '799133020', siretSiege: '79913302000039', denomination: 'SELEST INFORMATIQUE', actif: true } },
      bySiret: { '79913302000039': siege },
    });
    const r = await svc.enrichPartner(42);
    expect(r.enriched).toBe(true);
    expect(crm.enrichFromSirene).toHaveBeenCalledWith(42, siege, { setCompanyType: false });
  });

  test('fiche complète (adresse + SIRET + TVA) → rien', async () => {
    const { svc, crm, sireneService } = makeService({
      partner: company({ street: '1 rue X', city: 'Colmar', companyRegistry: '79913302000039', vat: 'FR52799133020' }),
    });
    expect((await svc.enrichPartner(42)).skipped).toBe(true);
    expect(sireneService.searchBySiret).not.toHaveBeenCalled();
    expect(crm.enrichFromSirene).not.toHaveBeenCalled();
  });

  test('Google Places ne remplace jamais un téléphone existant', async () => {
    const m = etab({ siren: '799133020', siret: '79913302000039', denomination: 'SELEST INFORMATIQUE' });
    const { svc, crm } = makeService({
      partner: company({ phone: '+33 3 89 00 00 00' }),
      byName: [m],
      places: { phoneIntl: '+33 9 99 99 99 99', website: 'https://selest.info' },
    });
    await svc.enrichPartner(42);
    expect(crm.updateContact).toHaveBeenCalledWith(42, { website: 'https://selest.info' });
  });

  test('fiche non « société » (Odoo 19.3 : pas de TVA) mais SIRET saisi → enrichie par SIRET', async () => {
    const m = etab({ siren: '799133020', siret: '79913302000039', denomination: 'SELEST INFORMATIQUE' });
    const { svc, crm, sireneService } = makeService({
      partner: company({ isCompany: false, companyRegistry: '79913302000039' }),
      bySiret: { '79913302000039': m },
    });
    expect((await svc.enrichPartner(42)).enriched).toBe(true);
    expect(sireneService.searchByName).not.toHaveBeenCalled();
    expect(crm.enrichFromSirene).toHaveBeenCalledWith(42, m, { setCompanyType: false });
  });

  test('adresse + TVA mais pas de SIRET → complète le SIRET via la TVA', async () => {
    const siege = etab({ siren: '799133020', siret: '79913302000039', denomination: 'SELEST INFORMATIQUE' });
    const { svc, crm } = makeService({
      partner: company({ street: '1 rue X', city: 'Colmar', vat: 'FR52799133020' }),
      bySiren: { '799133020': siege },
    });
    expect((await svc.enrichPartner(42)).enriched).toBe(true);
    expect(crm.enrichFromSirene).toHaveBeenCalledWith(42, siege, { setCompanyType: false });
  });
});
