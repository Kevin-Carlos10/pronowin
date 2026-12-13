/**
 * Le fournisseur des données football refuse nos requêtes (7 décembre 2026) :
 * dix heures sans scores dans la nuit du 6 au 7 décembre, sans que le tableau
 * de bord le dise. Une série de refus se voit désormais dans la santé du
 * système, et déclenche une alerte une fois par série.
 */
jest.mock('../services/email.service', () => ({ envoyerAlerteAdmin: jest.fn(async () => true) }));
jest.mock('../lib/prisma', () => ({
  prisma: {
    $queryRaw: jest.fn(async () => [{ '?column?': 1 }]),
    iapNotification: { groupBy: jest.fn(async () => []) },
    subscriptionProof: { count: jest.fn(async () => 0), findFirst: jest.fn(async () => null) },
  },
}));

import { envoyerAlerteAdmin } from '../services/email.service';
import { _reinitialiser, etatDesTaches } from '../services/etat_taches';
import {
  DELAI_ALERTE_MS, motifDuRefus, refusDuFournisseur, refusReseau, reussiteDuFournisseur,
} from '../services/fournisseur_football';
import { lireSante } from '../services/sante.service';

const envoi = envoyerAlerteAdmin as jest.Mock;
const t0 = new Date('2026-12-07T00:00:46Z');
const apres = (ms: number) => new Date(t0.getTime() + ms);

beforeEach(() => { _reinitialiser(); envoi.mockClear(); });

describe('le motif du refus', () => {
  it('se lit dans `errors`, objet ou liste', () => {
    expect(motifDuRefus({ access: 'Your subscription has expired' })).toBe('access : Your subscription has expired');
    expect(motifDuRefus(['Too many requests'])).toBe('Too many requests');
    expect(motifDuRefus(null)).toBe('refus sans motif');
  });

  it('une erreur réseau ou HTTP du fournisseur compte ; les nôtres et les 404 non', () => {
    expect(refusReseau({ isAxiosError: true, code: 'ECONNRESET' })).toBe('fournisseur injoignable (ECONNRESET)');
    expect(refusReseau({ isAxiosError: true, response: { status: 503 } })).toBe('HTTP 503');
    expect(refusReseau({ isAxiosError: true, response: { status: 429 } })).toBe('HTTP 429');
    expect(refusReseau({ isAxiosError: true, response: { status: 404 } })).toBeNull();
    expect(refusReseau({ isAxiosError: true, code: 'ERR_CANCELED' })).toBeNull();
    expect(refusReseau(new Error('Football enrichment paused: quota reserve'))).toBeNull();
  });
});

describe('la série de refus', () => {
  it('se note, et l\'alerte part une seule fois quand elle dure dix minutes', () => {
    refusDuFournisseur('access : Your subscription has expired', t0);
    refusDuFournisseur('access : Your subscription has expired', apres(5 * 60_000));
    expect(envoi).not.toHaveBeenCalled();
    expect(etatDesTaches().fournisseurFootball).toMatchObject({
      refusDepuis: t0.toISOString(), refus: 2, motif: 'access : Your subscription has expired', alerteLe: null,
    });

    refusDuFournisseur('access : Your subscription has expired', apres(DELAI_ALERTE_MS));
    refusDuFournisseur('access : Your subscription has expired', apres(DELAI_ALERTE_MS + 60_000));
    expect(envoi).toHaveBeenCalledTimes(1);
    const [sujet, corps] = envoi.mock.calls[0];
    expect(sujet).toBe('PronoWin — données football refusées');
    expect(corps).toContain('depuis 2026-12-07 00:00 UTC');
    expect(corps).toContain('Your subscription has expired');
    expect(etatDesTaches().fournisseurFootball.alerteLe).toBe(apres(DELAI_ALERTE_MS).toISOString());
  });

  it('une réponse valide la clôt, et dit que c\'est rétabli si elle avait alerté', () => {
    refusDuFournisseur('requests : limit reached', t0);
    reussiteDuFournisseur(apres(60_000));
    // Une requête refusée seule, entre deux réponses valides : pas d'alerte.
    expect(envoi).not.toHaveBeenCalled();
    expect(etatDesTaches().fournisseurFootball).toMatchObject({ refusDepuis: null, refus: 0 });

    refusDuFournisseur('requests : limit reached', apres(2 * 60_000));
    refusDuFournisseur('requests : limit reached', apres(2 * 60_000 + DELAI_ALERTE_MS));
    reussiteDuFournisseur(apres(10 * 3600_000));
    expect(envoi).toHaveBeenCalledTimes(2);
    expect(envoi.mock.calls[1][0]).toBe('PronoWin — données football rétablies');
    expect(etatDesTaches().fournisseurFootball).toMatchObject({
      refusDepuis: null, alerteLe: null, derniereReussite: apres(10 * 3600_000).toISOString(),
    });
  });

  it('la santé du système rend l\'état du fournisseur au tableau de bord', async () => {
    refusDuFournisseur('access : Your subscription has expired', t0);
    expect((await lireSante()).fournisseurFootball).toMatchObject({ refusDepuis: t0.toISOString(), refus: 1 });
  });
});
