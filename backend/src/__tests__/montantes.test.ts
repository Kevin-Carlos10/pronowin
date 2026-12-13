/**
 * Les montantes de l'équipe (13 décembre 2026) : mise de départ et objectif,
 * chaque palier — un combiné publié — rejoue tout le capital ; une défaite
 * l'arrête, l'objectif atteint la termine gagnée.
 */
jest.mock('../lib/prisma', () => ({
  prisma: {
    montante: { create: jest.fn(), findUnique: jest.fn(), findMany: jest.fn(), update: jest.fn() },
    combinePublie: { create: jest.fn() },
    pronostic: { findUnique: jest.fn() },
    user: { findUnique: jest.fn() },
  },
}));

import { prisma } from '../lib/prisma';
import { NotificationService } from '../services/notification.service';
import {
  arreterMontante, creerMontante, etatMontante, listerMontantesPubliques, multiplicateur, publierPalier,
} from '../services/montantes.service';

const p = prisma as any;
const MAINTENANT = new Date('2026-12-13T12:00:00Z');
const DEMAIN = new Date('2026-12-14T19:00:00Z');
const HIER = new Date('2026-12-12T19:00:00Z');

const sel = (cote: number, resultat: string | null) => ({ cote, resultat, pronostic: null });
let n = 0;
function palier(numero: number, selections: Array<{ cote: number; resultat: string | null }>, extra: Record<string, unknown> = {}) {
  n += 1;
  return {
    id: `c${numero}-${n}`, palier: numero, retire: false, publieLe: new Date(Date.UTC(2026, 11, numero, 8)),
    premierCoupEnvoi: HIER, titre: `Palier ${numero}`, titreEn: null, analyse: null, analyseEn: null,
    codeCoupon: 'K7Q2M', coteTotale: selections.reduce((x, s) => x * s.cote, 1), montanteId: 'm1', auteur: 'Carlos', modifieLe: HIER,
    selections: selections.map((s, i) => ({
      id: `s${numero}-${i}`, ordre: i, pronosticId: null, matchId: null, rencontre: 'A – B', selection: 'A gagne',
      selectionEn: null, coupEnvoi: HIER, cote: s.cote, resultat: s.resultat, premium: false, pronostic: null, match: null,
    })),
    ...extra,
  };
}
const montante = (paliers: any[], extra: Record<string, unknown> = {}) => ({
  id: 'm1', titre: 'Montante de décembre', titreEn: null, description: null, descriptionEn: null,
  miseDepart: 1000, objectif: 5000, arreteeLe: null, auteur: 'Carlos', creeLe: new Date('2026-12-01T08:00:00Z'),
  modifieLe: HIER, paliers, ...extra,
});

beforeEach(() => {
  jest.clearAllMocks();
  p.combinePublie.create.mockImplementation(async ({ data }: any) => ({ id: 'nouveau', ...data, selections: data.selections.create }));
});

describe('le calcul', () => {
  it('chaque palier gagné rejoue tout le capital ; un remboursé le laisse tel quel', () => {
    const e = etatMontante(montante([]), [palier(1, [sel(1.5, 'WIN')]), palier(2, [sel(2, 'PUSH')]), palier(3, [sel(1.4, 'WIN'), sel(1.2, 'PUSH')])]);
    expect(e.paliers.map(x => [x.numero, x.mise, x.capitalApres])).toEqual([[1, 1000, 1500], [2, 1500, 1500], [3, 1500, 2100]]);
    expect(e.statut).toBe('en_cours');
    expect(e.capital).toBe(2100);
    expect(e.peutAjouterPalier).toBe(true);
    expect(e.prochainNumero).toBe(4);
  });

  it('un palier perdu arrête la montante : capital à zéro', () => {
    const e = etatMontante(montante([]), [palier(1, [sel(1.5, 'WIN')]), palier(2, [sel(1.6, 'WIN'), sel(1.3, 'LOSS')])]);
    expect(e.statut).toBe('perdue');
    expect(e.capital).toBe(0);
    expect(e.peutAjouterPalier).toBe(false);
  });

  it('l\'objectif atteint la termine gagnée', () => {
    const e = etatMontante(montante([]), [palier(1, [sel(2.5, 'WIN')]), palier(2, [sel(2.2, 'WIN')])]);
    expect(e.capital).toBe(5500);
    expect(e.statut).toBe('gagnee');
    expect(e.peutAjouterPalier).toBe(false);
  });

  it('un palier en jeu : pas de suivant ; un palier retiré ne compte pas', () => {
    const e = etatMontante(montante([]), [palier(1, [sel(1.5, 'WIN')]), palier(2, [sel(1.8, null)], { retire: true }), palier(2, [sel(1.7, null)])]);
    expect(e.paliers.map(x => [x.numero, x.mise, x.capitalApres])).toEqual([[1, 1000, 1500], [2, 1500, null]]);
    expect(e.palierEnJeu).toMatch(/^c2-/);
    expect(e.peutAjouterPalier).toBe(false);
  });

  it('arrêtée par l\'équipe', () => {
    expect(etatMontante(montante([], { arreteeLe: HIER }), [palier(1, [sel(1.5, 'WIN')])]).statut).toBe('arretee');
  });

  it('multiplicateur : les remboursées comptent pour 1', () => {
    expect(multiplicateur([sel(1.5, 'WIN'), sel(2, 'PUSH'), sel(1.2, 'WIN')])).toBeCloseTo(1.8);
  });
});

describe('l\'équipe', () => {
  it('lance une montante : mise et objectif entiers, objectif au-dessus de la mise', async () => {
    p.montante.create.mockImplementation(async ({ data }: any) => ({ id: 'm1', ...data }));
    await creerMontante({ titre: 'Montante de décembre', mise_depart: '1 000', objectif: '50000' }, 'Carlos');
    expect(p.montante.create.mock.calls[0][0].data).toEqual(expect.objectContaining({ miseDepart: 1000, objectif: 50000, auteur: 'Carlos' }));
    await expect(creerMontante({ titre: 'X y', mise_depart: '1000', objectif: '900' }, 'C')).rejects.toThrow(/supérieur à la mise/);
    await expect(creerMontante({ titre: 'X y', mise_depart: '10,5', objectif: '900' }, 'C')).rejects.toThrow(/Mise de départ invalide/);
    await expect(creerMontante({ titre: '', mise_depart: '1000', objectif: '5000' }, 'C')).rejects.toThrow(/titre/);
  });

  it('publie le palier suivant : une seule sélection suffit, numéro et montante rattachés', async () => {
    p.montante.findUnique.mockResolvedValue(montante([palier(1, [sel(1.5, 'WIN')])]));
    await publierPalier('m1', {
      titre: 'Palier 2', code_coupon: 'ZZ99',
      selections: [{ libre: { rencontre: 'Lens – Lille', selection: 'Lens gagne', cote: '1,6', coup_envoi: DEMAIN.toISOString() } }],
    }, 'Carlos', MAINTENANT);
    const data = p.combinePublie.create.mock.calls[0][0].data;
    expect(data).toEqual(expect.objectContaining({ montanteId: 'm1', palier: 2, codeCoupon: 'ZZ99', coteTotale: 1.6 }));
  });

  it('refuse un palier tant que le précédent est en jeu, ou une montante terminée', async () => {
    const entree = { titre: 'Palier 2', code_coupon: 'ZZ99',
      selections: [{ libre: { rencontre: 'Lens – Lille', selection: 'Lens gagne', cote: '1,6', coup_envoi: DEMAIN.toISOString() } }] };
    p.montante.findUnique.mockResolvedValueOnce(montante([palier(1, [sel(1.5, null)])]));
    await expect(publierPalier('m1', entree, 'C', MAINTENANT)).rejects.toThrow(/palier 1 est en jeu/);
    p.montante.findUnique.mockResolvedValueOnce(montante([palier(1, [sel(1.5, 'LOSS')])]));
    await expect(publierPalier('m1', entree, 'C', MAINTENANT)).rejects.toThrow(/perdue/);
    p.montante.findUnique.mockResolvedValueOnce(montante([palier(1, [sel(6, 'WIN')])]));
    await expect(publierPalier('m1', entree, 'C', MAINTENANT)).rejects.toThrow(/objectif/);
    expect(p.combinePublie.create).not.toHaveBeenCalled();
  });

  it('l\'annonce d\'un palier dit la montante et le numéro, sans sélection', async () => {
    const envoi = jest.spyOn(NotificationService.prototype, 'sendToTopic').mockResolvedValue({} as any);
    p.montante.findUnique.mockResolvedValue(montante([]));
    await publierPalier('m1', { titre: 'Palier 1', code_coupon: 'ZZ99', notifier: true,
      selections: [{ libre: { rencontre: 'Lens – Lille', selection: 'Lens gagne', cote: '1,6', coup_envoi: DEMAIN.toISOString() } }] }, 'C', MAINTENANT);
    const [sujet, message] = envoi.mock.calls[0];
    expect(sujet).toBe('match_alerts');
    expect(message.title).toBe('Montante : palier 1 publié');
    expect(message.body).toBe('Montante de décembre : 1 sélection à jouer, dans l’onglet Montante.');
    expect(message.data).toEqual({ type: 'match', deep_link: '/pronostics?onglet=montante' });
    expect(JSON.stringify(message)).not.toMatch(/Lens gagne/);
    envoi.mockRestore();
  });

  it('arrête une montante sans palier en jeu, pas avec', async () => {
    p.montante.findUnique.mockResolvedValueOnce(montante([palier(1, [sel(1.5, null)])]));
    await expect(arreterMontante('m1', MAINTENANT)).rejects.toThrow(/en jeu/);
    p.montante.findUnique.mockResolvedValueOnce(montante([palier(1, [sel(1.5, 'WIN')])]));
    await arreterMontante('m1', MAINTENANT);
    expect(p.montante.update).toHaveBeenCalledWith({ where: { id: 'm1' }, data: { arreteeLe: MAINTENANT } });
  });
});

describe('ce que l\'application reçoit', () => {
  it('la progression, la mise et le gain du palier ; le code au seul abonné', async () => {
    const enJeu = palier(2, [sel(1.6, null)], { premierCoupEnvoi: DEMAIN });
    p.montante.findMany.mockResolvedValue([montante([palier(1, [sel(1.5, 'WIN')]), enJeu])]);
    const gratuit = await listerMontantesPubliques(undefined, MAINTENANT);
    const m = gratuit.montantes[0];
    expect(m).toEqual(expect.objectContaining({ mise_depart: 1000, objectif: 5000, capital: 1500, statut: 'en_cours', progression: 0.3 }));
    expect(m.paliers.map(x => [x.numero, x.mise, x.capital_apres, x.gain_potentiel])).toEqual([[1, 1000, 1500, 1500], [2, 1500, null, 2400]]);
    expect(m.paliers[1].code_coupon).toBeNull();
    expect(m.paliers[1].code_reserve_premium).toBe(true);
    p.user.findUnique.mockResolvedValue({ subscriptionPlan: 'premium', subscriptionExpiresAt: DEMAIN });
    const abonne = await listerMontantesPubliques('u1', MAINTENANT);
    expect(abonne.montantes[0].paliers[1].code_coupon).toBe('K7Q2M');
  });

  it('une montante terminée depuis plus de 30 jours n\'est plus montrée ; en cours d\'abord', async () => {
    const vieille = montante([palier(1, [sel(1.5, 'LOSS')], { premierCoupEnvoi: new Date('2026-10-01T19:00:00Z') })],
      { id: 'm0', creeLe: new Date('2026-09-30T08:00:00Z') });
    const finie = montante([palier(1, [sel(1.5, 'LOSS')])], { id: 'm2' });
    const enCours = montante([palier(1, [sel(1.5, 'WIN')])], { id: 'm3' });
    p.montante.findMany.mockResolvedValue([finie, vieille, enCours]);
    const r = await listerMontantesPubliques(undefined, MAINTENANT);
    expect(r.montantes.map(x => [x.id, x.statut])).toEqual([['m3', 'en_cours'], ['m2', 'perdue']]);
  });
});
