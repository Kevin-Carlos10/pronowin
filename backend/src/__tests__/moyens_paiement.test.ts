/**
 * Choisir son opérateur dans l'application (26 décembre 2026).
 *
 * Ce qui doit tenir : seuls les pays au même franc que nos prix sont proposés ;
 * un numéro d'un autre pays est refusé avant GeniusPay ; un opérateur refusé
 * laisse la place à la page GeniusPay ; et une coupure n'ouvre jamais un
 * second paiement.
 */
jest.mock('../services/notification.service', () => ({
  NotificationService: class { async sendToUser() { /* hors sujet */ } },
}));
import crypto from 'crypto';
import { prisma } from '../lib/prisma';
import routes from '../routes/subscription.routes';
import {
  creerPaiement, geniusPayHttp, moyensParPays, rapprocherPaiement, traiterWebhook,
} from '../services/geniuspay.service';
import {
  construireCatalogue, numeroDuPays, oublierCatalogue, telephoneNormalise,
} from '../services/moyens_paiement.service';
import { decrireSurBaseLocale } from './aides/base_locale';

/** La réponse de GeniusPay du 26 décembre 2026, raccourcie. */
const OPERATEURS = { countries: [
  { country: 'CM', currency: 'XAF', providers: [
    { code: 'MTN_MOMO_CMR', name: 'MTN Mobile Money' }, { code: 'ORANGE_CMR', name: 'Orange Money' }] },
  { country: 'CI', currency: 'XOF', providers: [
    { code: 'MTN_MOMO_CIV', name: 'MTN Mobile Money' }, { code: 'ORANGE_CIV', name: 'Orange Money' }] },
  { country: 'SN', currency: 'XOF', providers: [
    { code: 'FREE_SEN', name: 'Free Money' }, { code: 'ORANGE_SEN', name: 'Orange Money' }] },
  { country: 'CD', currency: 'CDF', providers: [{ code: 'VODACOM_MPESA_COD', name: 'M-Pesa (Vodacom)' }] },
  { country: 'UG', currency: 'UGX', providers: [{ code: 'AIRTEL_UGA', name: 'Airtel Money' }] },
] };

const SANDBOX = { GENIUSPAY_PUBLIC_KEY: 'pk_sandbox_abc', GENIUSPAY_SECRET_KEY: 'sk_sandbox_def' };
const envAvant = { ...process.env };
afterAll(() => { process.env = envAvant; });

describe('le catalogue', () => {
  const codes = (r: any, pays: string) => construireCatalogue(r).get(pays)?.map((m) => m.code);

  it('reprend les opérateurs que GeniusPay déclare ouverts', () => {
    expect(codes(OPERATEURS, 'CM')).toEqual(['mtn_money', 'orange_money']);
    expect(codes(OPERATEURS, 'SN')).toEqual(['free_money', 'orange_money']);
    expect(construireCatalogue(OPERATEURS).get('CM')![1].api)
      .toEqual({ payment_method: 'pawapay', mmo_provider: 'ORANGE_CMR' });
  });
  it('laisse à la page GeniusPay les pays d\'une autre monnaie', () => {
    expect(codes(OPERATEURS, 'CD')).toBeUndefined();
    expect(codes(OPERATEURS, 'UG')).toBeUndefined();
  });
  it('complète avec la documentation, sans doublon', () => {
    expect(codes(OPERATEURS, 'BF')).toEqual(['orange_money', 'moov_money']);
    expect(codes(OPERATEURS, 'CI')).toEqual(['mtn_money', 'orange_money', 'wave', 'moov_money']);
  });
  it('une réponse vide ou abîmée garde le Burkina', () => {
    for (const r of [null, {}, { countries: 'x' }, { countries: [{ country: 'CM', providers: [null, { code: 3 }] }] }]) {
      expect(codes(r, 'BF')).toEqual(['orange_money', 'moov_money']);
      expect(codes(r, 'CM')).toBeUndefined();
    }
  });
});

describe('le numéro', () => {
  it('se lit avec ou sans espaces, jamais sans indicatif', () => {
    expect(telephoneNormalise('+226 70 12 34 56')).toBe('+22670123456');
    expect(telephoneNormalise('70123456')).toBeNull();
    expect(telephoneNormalise({})).toBeNull();
  });
  it('doit être du pays, avec le bon nombre de chiffres', () => {
    expect(numeroDuPays('+22670123456', 'BF')).toBe(true);
    expect(numeroDuPays('+2267012345', 'BF')).toBe(false);
    expect(numeroDuPays('+237670123456', 'BF')).toBe(false);
    expect(numeroDuPays('+237670123456', 'CM')).toBe(true);
    // Le Bénin est passé de huit à dix chiffres en novembre 2024.
    expect(numeroDuPays('+22997000000', 'BJ')).toBe(true);
    expect(numeroDuPays('+2290197000000', 'BJ')).toBe(true);
    expect(numeroDuPays('+33612345678', 'FR')).toBe(false);
  });
});

describe('la liste servie à l\'application', () => {
  beforeEach(() => { oublierCatalogue(); Object.assign(process.env, SANDBOX); });
  afterEach(() => jest.restoreAllMocks());

  it('est gardée en mémoire : GeniusPay n\'est interrogé qu\'une fois', async () => {
    const lire = jest.spyOn(geniusPayHttp, 'operateurs').mockResolvedValue(OPERATEURS);
    const [a] = await Promise.all([moyensParPays(), moyensParPays()]);
    await moyensParPays();
    expect(lire).toHaveBeenCalledTimes(1);
    expect(a.pays.find((p) => p.pays === 'CM')).toEqual({ pays: 'CM', indicatif: '237', longueurs: [9],
      moyens: [{ code: 'mtn_money', nom: 'MTN Mobile Money' }, { code: 'orange_money', nom: 'Orange Money' }] });
    // Le code du prestataire reste sur le serveur.
    expect(JSON.stringify(a)).not.toContain('ORANGE_CMR');
  });
  it('GeniusPay injoignable : le Burkina reste proposé, sans erreur', async () => {
    jest.spyOn(geniusPayHttp, 'operateurs').mockRejectedValue(new Error('timeout'));
    const { pays } = await moyensParPays();
    expect(pays.map((p) => p.pays).sort()).toEqual(['BF', 'CI', 'ML', 'TG']);
  });
  it('sans clés, la liste est vide', async () => {
    process.env.GENIUSPAY_PUBLIC_KEY = '';
    expect(await moyensParPays()).toEqual({ pays: [] });
  });
  it('« /geniuspay/moyens » n\'est pas pris pour un identifiant de paiement', () => {
    const chemins = (routes as any).stack.map((c: any) => c.route?.path);
    expect(chemins.indexOf('/geniuspay/moyens')).toBeGreaterThan(-1);
    expect(chemins.indexOf('/geniuspay/moyens')).toBeLessThan(chemins.indexOf('/geniuspay/:id'));
  });
});

decrireSurBaseLocale('ouvrir chez l\'opérateur, avec PostgreSQL', () => {
  const marque = `banc-moyens-${Date.now()}`;
  const comptes: string[] = [];
  let creations: any[];
  /** Ce que GeniusPay répond à chaque création, dans l'ordre. */
  let suite: Array<(corps: any) => any>;

  const reference = () => `MTX-${crypto.randomBytes(5).toString('hex').toUpperCase()}`;
  const ouvert = (champs: Record<string, unknown> = {}) => () => {
    const r = reference();
    return { reference: r, status: 'pending', environment: 'sandbox',
      checkout_url: `https://geniuspay.ci/checkout/${r}`, ...champs };
  };
  const erreur = (status?: number, code?: string) => () => {
    throw Object.assign(new Error('refus'), status ? { response: { status, data: { error: { code } } } } : {});
  };
  async function compte(suffixe: string) {
    const u = await prisma.user.create({ data: {
      pseudo: `${marque}-${suffixe}`, referralCode: `M${suffixe}${Date.now()}`.slice(-14).toUpperCase(),
      email: `${marque}-${suffixe}@example.invalid`, phoneNumber: `+22670${String(Date.now()).slice(-6)}`, countryCode: 'BF',
    } });
    comptes.push(u.id);
    process.env.GENIUSPAY_TESTEURS = u.id;
    return u;
  }
  const lignes = (userId: string) => prisma.paiementGeniusPay.findMany({ where: { userId } });
  const CM = { pays: 'cm', telephone: '+237 6 70 12 34 56', moyen: 'orange_money' };

  beforeEach(() => {
    oublierCatalogue(); creations = []; suite = [];
    Object.assign(process.env, SANDBOX);
    jest.spyOn(geniusPayHttp, 'operateurs').mockResolvedValue(OPERATEURS);
    jest.spyOn(geniusPayHttp, 'creer').mockImplementation(async (_cfg, corps) => {
      creations.push(corps);
      return (suite.shift() ?? ouvert())(corps);
    });
  });
  afterEach(() => jest.restoreAllMocks());
  afterAll(async () => {
    await prisma.paiementGeniusPay.deleteMany({ where: { userId: { in: comptes } } });
    await prisma.subscription.deleteMany({ where: { userId: { in: comptes } } });
    await prisma.user.deleteMany({ where: { id: { in: comptes } } });
    await prisma.$disconnect();
  });

  it('transmet l\'opérateur, le numéro qui paie et son pays, et ouvre le lien de l\'opérateur', async () => {
    const u = await compte('direct');
    suite = [ouvert({ payment_url: 'https://operateur.example/payer' })];
    const p = await creerPaiement(u.id, 'premium_monthly', CM);
    expect(creations).toHaveLength(1);
    expect(creations[0]).toMatchObject({ amount: 6000, payment_method: 'pawapay', mmo_provider: 'ORANGE_CMR',
      customer: { phone: '+237670123456', country: 'CM' } });
    expect(p).toMatchObject({ checkout_url: 'https://operateur.example/payer', repli: false });
    expect((await lignes(u.id))[0]).toMatchObject({ moyen: 'orange_money', reference: p.reference });
    // Le numéro saisi ne sert qu'à payer : le compte garde le sien.
    expect((await prisma.user.findUniqueOrThrow({ where: { id: u.id } })).phoneNumber).toBe(u.phoneNumber);
  });

  it('sans opérateur (anciennes versions, site) : la page GeniusPay, comme avant', async () => {
    const u = await compte('avant');
    const p = await creerPaiement(u.id, 'premium_monthly');
    expect(creations[0]).not.toHaveProperty('payment_method');
    expect(creations[0].customer).toMatchObject({ phone: u.phoneNumber, country: 'BF' });
    expect(p.checkout_url).toContain('/checkout/');
    expect(p.repli).toBe(false);
  });

  it('un pays sans opérateur proposé : son pays et son numéro partent quand même', async () => {
    const u = await compte('page');
    await creerPaiement(u.id, 'premium_monthly', { pays: 'NG', telephone: '+2348012345678' });
    expect(creations[0].customer).toMatchObject({ phone: '+2348012345678', country: 'NG' });
  });

  it('un numéro d\'un autre pays est refusé avant GeniusPay', async () => {
    const u = await compte('numero');
    for (const telephone of ['+22670123456', '+23767012', '670123456', undefined]) {
      await expect(creerPaiement(u.id, 'premium_monthly', { ...CM, telephone })).rejects.toMatchObject({ statut: 400 });
    }
    expect(creations).toHaveLength(0);
    expect(await lignes(u.id)).toHaveLength(0);
  });

  it('opérateur refusé par GeniusPay : sa page prend le relais, un seul paiement', async () => {
    const u = await compte('refus');
    suite = [erreur(400, 'PAYMENT_INIT_FAILED'), ouvert()];
    const p = await creerPaiement(u.id, 'premium_monthly', CM);
    expect(creations).toHaveLength(2);
    expect(creations[1]).not.toHaveProperty('payment_method');
    expect(creations[1]).not.toHaveProperty('mmo_provider');
    expect(p).toMatchObject({ repli: true });
    expect(p.checkout_url).toContain('/checkout/');
    expect(await lignes(u.id)).toEqual([expect.objectContaining({ statut: 'pending', moyen: null })]);
  });

  it('un opérateur qui n\'est plus proposé ouvre la page GeniusPay', async () => {
    const u = await compte('retire');
    const p = await creerPaiement(u.id, 'premium_monthly', { ...CM, moyen: 'wave' });
    expect(creations).toHaveLength(1);
    expect(p.repli).toBe(true);
  });

  it.each([['une coupure', undefined], ['une erreur 500', 500], ['trop de demandes', 429]])(
    '%s n\'ouvre pas un second paiement', async (_nom, statut) => {
      const u = await compte(`coupe${statut ?? 0}`);
      suite = [erreur(statut as number | undefined)];
      await expect(creerPaiement(u.id, 'premium_monthly', CM)).rejects.toMatchObject({ statut: 504 });
      expect(creations).toHaveLength(1);
      expect((await lignes(u.id))[0]).toMatchObject({ statut: 'pending', reference: null, moyen: 'orange_money' });
    });

  it('réponse perdue puis payé : le webhook signé retrouve le paiement, une seule fois', async () => {
    const u = await compte('perdu');
    suite = [erreur()];
    await expect(creerPaiement(u.id, 'premium_monthly', CM)).rejects.toMatchObject({ statut: 504 });
    const [ligne] = await lignes(u.id);
    process.env.GENIUSPAY_WEBHOOK_SECRET = 'whsec_sandbox_banc';
    const r = reference();
    jest.spyOn(geniusPayHttp, 'lire').mockResolvedValue({ reference: r, amount: 6000, currency: 'XAF',
      status: 'completed', environment: 'sandbox', payment_method: 'pawapay' });
    const recevoir = async (metadata: unknown, secret = 'whsec_sandbox_banc') => {
      const corps = Buffer.from(JSON.stringify({ event: 'payment.success', data: { reference: r, metadata } }));
      const t = String(Math.floor(Date.now() / 1000));
      const signature = crypto.createHmac('sha256', secret).update(`${t}.`).update(corps).digest('hex');
      const { code, relecture } = await traiterWebhook(
        { 'x-webhook-timestamp': t, 'x-webhook-signature': signature }, corps);
      await relecture;
      return code;
    };
    // Mal signé, ou sans notre identifiant : rien ne bouge.
    expect(await recevoir({ paiement_id: ligne.id }, 'whsec_autre')).toBe(401);
    expect(await recevoir({})).toBe(200);
    expect((await lignes(u.id))[0].reference).toBeNull();
    await recevoir({ paiement_id: ligne.id });
    await recevoir({ paiement_id: ligne.id });
    expect((await lignes(u.id))[0]).toMatchObject({ reference: r, statut: 'completed', moyen: 'orange_money' });
    expect(await prisma.subscription.count({ where: { userId: u.id } })).toBe(1);
  });

  it('sans lien : la demande est sur le téléphone, rien à ouvrir ni à recommencer', async () => {
    const u = await compte('push');
    suite = [ouvert({ checkout_url: undefined, status: 'processing' })];
    const p = await creerPaiement(u.id, 'premium_monthly', CM);
    expect(p.checkout_url).toBeNull();
    expect(creations).toHaveLength(1);
    expect((await lignes(u.id))[0]).toMatchObject({ checkoutUrl: null, statut: 'processing' });
  });

  it('payé en francs CFA d\'Afrique centrale : accordé, avec l\'opérateur choisi', async () => {
    const u = await compte('xaf');
    const p = await creerPaiement(u.id, 'premium_monthly', CM);
    const relu = (champs: Record<string, unknown>) => jest.spyOn(geniusPayHttp, 'lire').mockResolvedValue({
      reference: p.reference, amount: 6000, currency: 'XAF', status: 'completed', environment: 'sandbox',
      payment_method: 'pawapay', fees: 180, net_amount: 5820, ...champs });
    relu({});
    const ligne = await rapprocherPaiement(p.id);
    expect(ligne).toMatchObject({ statut: 'completed', moyen: 'orange_money', montantNet: 5820 });
    expect(ligne!.premiumAccordeLe).not.toBeNull();
  });

  it('une autre monnaie, ou moins que le prix, n\'accorde rien', async () => {
    const u = await compte('devise');
    for (const champs of [{ currency: 'UGX' }, { currency: 'XAF', amount: 600 }]) {
      const p = await creerPaiement(u.id, 'premium_monthly', CM);
      jest.spyOn(geniusPayHttp, 'lire').mockResolvedValue({ reference: p.reference, amount: 6000,
        status: 'completed', environment: 'sandbox', ...champs });
      expect((await rapprocherPaiement(p.id))?.statut).toBe('anomalie');
    }
  });
});
