/**
 * Les combinés publiés par l'équipe, avec le code coupon 1xBet
 * (11 décembre 2026) : visibles par tous, le code réservé au Premium ;
 * pronostics PronoWin réglés avec eux et sélections libres réglées à la main.
 */
jest.mock('../lib/prisma', () => ({
  prisma: {
    pronostic: { findUnique: jest.fn(), findMany: jest.fn() },
    combinePublie: { create: jest.fn(), findUnique: jest.fn(), findMany: jest.fn(), update: jest.fn(), count: jest.fn() },
    combinePublieSelection: { findUnique: jest.fn(), update: jest.fn(), updateMany: jest.fn() },
    user: { findUnique: jest.fn() },
  },
}));

import { prisma } from '../lib/prisma';
import { NotificationService } from '../services/notification.service';
import {
  combinePublic, detacherSelectionsPubliees, etatDuCombine, listerCombinesPublics, modifierCombine,
  notifierCombinePublie, publierCombine, reglerSelectionPubliee, resultatCombine, retirerCombine,
} from '../services/combines_publies.service';

const p = prisma as any;
const MAINTENANT = new Date('2026-12-11T12:00:00Z');
const DEMAIN = new Date('2026-12-12T19:00:00Z');
const APRES_DEMAIN = new Date('2026-12-13T15:00:00Z');

function pronostic(id: string, matchId: string, extra: Record<string, unknown> = {}) {
  return {
    id, matchId, isPublished: true, publicationRecordedAt: new Date('2026-12-10T10:00:00Z'), result: null,
    predictionLabel: 'Arsenal gagne', predictionLabelEn: 'Arsenal win', oddsRecommended: 1.85, isPremium: false,
    match: { id: matchId, homeTeam: 'Arsenal', awayTeam: 'Chelsea', matchDate: DEMAIN, status: 'SCHEDULED', league: 'Premier League' },
    ...extra,
  };
}

const libre = (extra: Record<string, unknown> = {}) => ({
  libre: { rencontre: 'Lens – Lille', selection: 'Plus de 1,5 but', cote: '1,40', coup_envoi: APRES_DEMAIN.toISOString(), ...extra },
});

const entree = (selections: unknown[], extra: Record<string, unknown> = {}) => ({
  titre: 'Combiné du jour', code_coupon: 'K7Q2M', selections, ...extra,
});

beforeEach(() => {
  jest.clearAllMocks();
  p.combinePublie.create.mockImplementation(async ({ data }: any) => ({
    id: 'c1', ...data, selections: data.selections.create,
  }));
});

describe('le calcul', () => {
  it('une sélection perdue suffit ; sinon toutes réglées ; remboursée = cote 1', () => {
    expect(resultatCombine([{ cote: 2, resultat: null, pronostic: { result: 'LOSS' } }, { cote: 1.5, resultat: null }])).toBe('LOSS');
    expect(resultatCombine([{ cote: 2, resultat: 'WIN' }, { cote: 1.5, resultat: null, pronostic: { result: null } }])).toBeNull();
    expect(resultatCombine([{ cote: 2, resultat: 'PUSH' }, { cote: 1.5, resultat: null, pronostic: { result: 'WIN' } }])).toBe('WIN');
    expect(resultatCombine([{ cote: 2, resultat: 'PUSH' }, { cote: 1.5, resultat: 'PUSH' }])).toBe('PUSH');
  });

  it('le résultat fixé par l\'équipe prime sur celui du pronostic', () => {
    expect(resultatCombine([{ cote: 2, resultat: 'WIN', pronostic: { result: 'LOSS' } }, { cote: 1.5, resultat: 'WIN' }])).toBe('WIN');
  });

  it('à venir, en cours, puis réglé', () => {
    expect(etatDuCombine(null, DEMAIN, MAINTENANT)).toBe('a_venir');
    expect(etatDuCombine(null, MAINTENANT, MAINTENANT)).toBe('en_cours');
    expect(etatDuCombine('WIN', DEMAIN, MAINTENANT)).toBe('gagne');
    expect(etatDuCombine('LOSS', DEMAIN, MAINTENANT)).toBe('perdu');
    expect(etatDuCombine('PUSH', DEMAIN, MAINTENANT)).toBe('rembourse');
  });
});

describe('publier', () => {
  it('un pronostic PronoWin et une sélection libre : cote totale, premier coup d\'envoi, texte figé', async () => {
    p.pronostic.findUnique.mockResolvedValue(pronostic('p1', 'm1'));
    const c = await publierCombine(entree([{ pronostic_id: 'p1' }, libre()]), 'Carlos', MAINTENANT);
    const data = p.combinePublie.create.mock.calls[0][0].data;
    expect(data.coteTotale).toBe(2.59);
    expect(data.premierCoupEnvoi).toEqual(DEMAIN);
    expect(data.codeCoupon).toBe('K7Q2M');
    expect(data.auteur).toBe('Carlos');
    expect(data.selections.create).toEqual([
      expect.objectContaining({ ordre: 0, pronosticId: 'p1', matchId: 'm1', rencontre: 'Arsenal – Chelsea',
        selection: 'Arsenal gagne', selectionEn: 'Arsenal win', cote: 1.85, premium: false }),
      expect.objectContaining({ ordre: 1, pronosticId: null, matchId: null, rencontre: 'Lens – Lille',
        selection: 'Plus de 1,5 but', cote: 1.4, coupEnvoi: APRES_DEMAIN }),
    ]);
    expect(c.id).toBe('c1');
  });

  it('la cote du coupon peut remplacer celle du pronostic', async () => {
    p.pronostic.findUnique.mockResolvedValue(pronostic('p1', 'm1'));
    await publierCombine(entree([{ pronostic_id: 'p1', cote: '1.92' }, libre()]), 'Carlos', MAINTENANT);
    expect(p.combinePublie.create.mock.calls[0][0].data.selections.create[0].cote).toBe(1.92);
  });

  it('refuse : une seule sélection, onze, un code mal formé, un titre vide', async () => {
    await expect(publierCombine(entree([libre()]), 'C', MAINTENANT)).rejects.toThrow(/de 2 à 10 sélections/);
    await expect(publierCombine(entree(Array.from({ length: 11 }, () => libre())), 'C', MAINTENANT)).rejects.toThrow(/de 2 à 10/);
    await expect(publierCombine(entree([libre(), libre()], { code_coupon: 'K7 Q2' }), 'C', MAINTENANT)).rejects.toThrow(/Code coupon invalide/);
    await expect(publierCombine(entree([libre(), libre()], { titre: ' ' }), 'C', MAINTENANT)).rejects.toThrow(/titre/);
    expect(p.combinePublie.create).not.toHaveBeenCalled();
  });

  it('refuse un match commencé, un pronostic non publié, deux sélections du même match', async () => {
    await expect(publierCombine(entree([libre({ coup_envoi: '2026-12-11T11:00:00Z' }), libre()]), 'C', MAINTENANT))
      .rejects.toThrow(/déjà commencé/);
    p.pronostic.findUnique.mockResolvedValueOnce(pronostic('p1', 'm1', { isPublished: false }));
    await expect(publierCombine(entree([{ pronostic_id: 'p1' }, libre()]), 'C', MAINTENANT)).rejects.toThrow(/non publié/);
    p.pronostic.findUnique.mockResolvedValueOnce(pronostic('p1', 'm1', { result: 'WIN' }));
    await expect(publierCombine(entree([{ pronostic_id: 'p1' }, libre()]), 'C', MAINTENANT)).rejects.toThrow(/commencé ou le pronostic est déjà réglé/);
    p.pronostic.findUnique.mockResolvedValueOnce(pronostic('p1', 'm1')).mockResolvedValueOnce(pronostic('p2', 'm1'));
    await expect(publierCombine(entree([{ pronostic_id: 'p1' }, { pronostic_id: 'p2' }]), 'C', MAINTENANT)).rejects.toThrow(/ne se combinent pas/);
  });

  it('l\'annonce part seulement sur demande, sans dévoiler de sélection', async () => {
    const envoi = jest.spyOn(NotificationService.prototype, 'sendToTopic').mockResolvedValue({} as any);
    await publierCombine(entree([libre(), libre()]), 'C', MAINTENANT);
    expect(envoi).not.toHaveBeenCalled();
    await publierCombine(entree([libre(), libre()], { notifier: true }), 'C', MAINTENANT);
    expect(envoi).toHaveBeenCalledTimes(1);
    const [sujet, message] = envoi.mock.calls[0];
    expect(sujet).toBe('match_alerts');
    expect(message.title).toBe('Nouveau combiné publié');
    expect(message.body).toBe('Combiné du jour : 2 sélections, à découvrir dans l’onglet Combinés.');
    expect(message.data).toEqual({ type: 'match', deep_link: '/pronostics?onglet=combines' });
    expect(JSON.stringify(message)).not.toMatch(/Plus de 1,5 but|1[.,]4/);
    envoi.mockRestore();
  });

  it('notifierCombinePublie : le titre anglais quand il existe', async () => {
    const envoi = jest.spyOn(NotificationService.prototype, 'sendToTopic').mockResolvedValue({} as any);
    await notifierCombinePublie({ id: 'c1', titre: 'Combiné du jour', titreEn: 'Acca of the day', selections: [1, 2, 3] });
    expect(envoi.mock.calls[0][1].bodyEn).toBe('Acca of the day: 3 selections, in the Accumulators tab.');
    envoi.mockRestore();
  });
});

describe('corriger, retirer, régler', () => {
  const combine = (premier: Date) => ({ id: 'c1', premierCoupEnvoi: premier });

  it('le titre et le code se corrigent avant le premier coup d\'envoi, pas après', async () => {
    p.combinePublie.findUnique.mockResolvedValueOnce(combine(DEMAIN));
    await modifierCombine('c1', { titre: 'Le combiné du soir', code_coupon: 'ZZ99' }, MAINTENANT);
    expect(p.combinePublie.update).toHaveBeenCalledWith({ where: { id: 'c1' }, data: expect.objectContaining({ titre: 'Le combiné du soir', codeCoupon: 'ZZ99' }) });
    p.combinePublie.findUnique.mockResolvedValueOnce(combine(MAINTENANT));
    await expect(modifierCombine('c1', { titre: 'X y', code_coupon: 'ZZ99' }, MAINTENANT)).rejects.toThrow(/ne se modifie plus/);
  });

  it('retirer : avant le premier coup d\'envoi seulement ; remettre, toujours', async () => {
    p.combinePublie.findUnique.mockResolvedValueOnce(combine(MAINTENANT));
    await expect(retirerCombine('c1', true, MAINTENANT)).rejects.toThrow(/reste dans l’historique/);
    p.combinePublie.findUnique.mockResolvedValueOnce(combine(MAINTENANT));
    await retirerCombine('c1', false, MAINTENANT);
    expect(p.combinePublie.update).toHaveBeenCalledWith({ where: { id: 'c1' }, data: { retire: false } });
  });

  it('une sélection se règle une fois son match commencé', async () => {
    p.combinePublieSelection.findUnique.mockResolvedValue({ id: 's1', combineId: 'c1', coupEnvoi: DEMAIN });
    await expect(reglerSelectionPubliee('c1', 's1', 'WIN', MAINTENANT)).rejects.toThrow(/n’a pas commencé/);
    await expect(reglerSelectionPubliee('c1', 's1', 'GAGNE', MAINTENANT)).rejects.toThrow(/Résultat invalide/);
    await expect(reglerSelectionPubliee('c2', 's1', 'WIN', MAINTENANT)).rejects.toThrow(/introuvable/);
    p.combinePublie.findUnique.mockResolvedValue({ id: 'c1', premierCoupEnvoi: DEMAIN, selections: [] });
    await reglerSelectionPubliee('c1', 's1', 'LOSS', new Date('2026-12-12T21:00:00Z'));
    expect(p.combinePublieSelection.update).toHaveBeenCalledWith({ where: { id: 's1' }, data: { resultat: 'LOSS' } });
  });

  it('un pronostic modifié détache ses sélections publiées', async () => {
    const tx = { combinePublieSelection: { updateMany: jest.fn(async () => ({ count: 2 })) } };
    expect(await detacherSelectionsPubliees(tx as any, 'p1')).toBe(2);
    expect(tx.combinePublieSelection.updateMany).toHaveBeenCalledWith({ where: { pronosticId: 'p1' }, data: { pronosticId: null } });
  });
});

describe('ce que l\'application reçoit', () => {
  const lu = (premiumSelection: boolean) => ({
    id: 'c1', titre: 'Combiné du jour', titreEn: null, analyse: 'Deux favoris.', analyseEn: null,
    codeCoupon: 'K7Q2M', coteTotale: 2.59, premierCoupEnvoi: DEMAIN, publieLe: MAINTENANT, retire: false,
    selections: [
      { id: 's1', ordre: 0, pronosticId: 'p1', matchId: 'm1', rencontre: 'Arsenal – Chelsea', selection: 'Arsenal gagne',
        selectionEn: 'Arsenal win', coupEnvoi: DEMAIN, cote: 1.85, resultat: null, premium: premiumSelection,
        pronostic: { id: 'p1', result: null, isPublished: true },
        match: { homeTeam: 'Arsenal', awayTeam: 'Chelsea', status: 'SCHEDULED', homeScore: null, awayScore: null, elapsedMinutes: null, phase: null } },
      { id: 's2', ordre: 1, pronosticId: null, matchId: null, rencontre: 'Lens – Lille', selection: 'Plus de 1,5 but',
        selectionEn: null, coupEnvoi: APRES_DEMAIN, cote: 1.4, resultat: null, premium: false, pronostic: null, match: null },
    ],
  });

  it('le code coupon ne part qu\'aux abonnés Premium', () => {
    const gratuit = combinePublic(lu(false) as any, false, MAINTENANT);
    expect(gratuit.code_coupon).toBeNull();
    expect(gratuit.code_reserve_premium).toBe(true);
    expect(gratuit.cote_totale).toBe(2.59);
    expect(gratuit.selections[0].selection).toBe('Arsenal gagne');
    const abonne = combinePublic(lu(false) as any, true, MAINTENANT);
    expect(abonne.code_coupon).toBe('K7Q2M');
    expect(abonne.code_reserve_premium).toBe(false);
    expect(abonne.etat).toBe('a_venir');
    expect(abonne.titre_en).toBe('Combiné du jour');
    expect(abonne.selections[1].selection_en).toBe('Plus de 1,5 but');
  });

  it('une sélection Premium se cache aux gratuits, et la cote totale avec elle', () => {
    const gratuit = combinePublic(lu(true) as any, false, MAINTENANT);
    expect(gratuit.selections[0]).toEqual(expect.objectContaining({ verrouillee: true, selection: null, selection_en: null, cote: null,
      rencontre: 'Arsenal – Chelsea' }));
    expect(gratuit.cote_totale).toBeNull();
    const abonne = combinePublic(lu(true) as any, true, MAINTENANT);
    expect(abonne.selections[0]).toEqual(expect.objectContaining({ verrouillee: false, selection: 'Arsenal gagne', cote: 1.85 }));
    expect(abonne.cote_totale).toBe(2.59);
  });

  it('la liste : retirés exclus, ouverts d\'abord, Premium lu sur le compte', async () => {
    p.user.findUnique.mockResolvedValue({ subscriptionPlan: 'premium', subscriptionExpiresAt: DEMAIN });
    const regle = { ...lu(false), id: 'c0', premierCoupEnvoi: new Date('2026-12-09T19:00:00Z'),
      selections: lu(false).selections.map(s => ({ ...s, resultat: 'WIN' })) };
    p.combinePublie.findMany.mockResolvedValue([regle, lu(false)]);
    const r = await listerCombinesPublics('u1', MAINTENANT);
    expect(p.combinePublie.findMany.mock.calls[0][0].where).toEqual(expect.objectContaining({ retire: false }));
    expect(r.premium).toBe(true);
    expect(r.combines.map(c => [c.id, c.etat])).toEqual([['c1', 'a_venir'], ['c0', 'gagne']]);
    expect(r.combines[0].code_coupon).toBe('K7Q2M');
  });

  it('un invité : ni compte lu, ni code', async () => {
    p.combinePublie.findMany.mockResolvedValue([lu(false)]);
    const r = await listerCombinesPublics(undefined, MAINTENANT);
    expect(p.user.findUnique).not.toHaveBeenCalled();
    expect(r.premium).toBe(false);
    expect(r.combines[0].code_coupon).toBeNull();
  });
});
