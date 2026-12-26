import { NotificationService } from './notification.service';
import { prisma } from '../lib/prisma';
import { PREMIUM_PRICE_FCFA_MONTHLY } from './subscription.service';
import { ErreurMetier } from '../utils/erreurs';

const notifSvc = new NotificationService();

export const COMMISSION_L1 = parseInt(process.env.REFERRAL_COMMISSION_L1 ?? '500');
export const COMMISSION_L2 = parseInt(process.env.REFERRAL_COMMISSION_L2 ?? '200');
export const MIN_WITHDRAWAL = parseInt(process.env.REFERRAL_MIN_WITHDRAWAL ?? '2000');

/**
 * Devise dans laquelle les commissions sont versées.
 *
 * Ce n'est pas la devise de l'utilisateur, et il ne faut pas la confondre avec
 * celle de son Bankroll : c'est celle du **virement Mobile Money** que nous
 * emettons — `currency: 'XOF'` a la ligne qui cree la transaction.
 *
 * Elle n'etait publiee nulle part. Le mobile ecrivait donc le libelle de
 * memoire, et pas deux fois pareil sur le meme ecran : « 0 FCFA » pour le
 * solde, « 500 F » pour la commission. Deux ecritures d'une meme monnaie a
 * quatre centimetres d'ecart.
 */
export const REFERRAL_CURRENCY = process.env.REFERRAL_CURRENCY ?? 'XOF';

export class ReferralService {

  /** Statistiques de parrainage d'un utilisateur */
  async getStats(userId: string) {
    const user = await prisma.user.findUnique({ where: { id: userId } });
    if (!user) throw new Error('Utilisateur introuvable.');

    const [l1Referrals, l2Referrals] = await Promise.all([
      prisma.referral.findMany({
        where:   { referrerId: userId, level: 1 },
        include: { referred: { select: { pseudo: true, phoneNumber: true, subscriptionPlan: true, createdAt: true } } },
        orderBy: { createdAt: 'desc' },
      }),
      prisma.referral.findMany({
        where:   { referrerId: userId, level: 2 },
        include: { referred: { select: { pseudo: true, subscriptionPlan: true, createdAt: true } } },
        orderBy: { createdAt: 'desc' },
      }),
    ]);

    const totalL1       = l1Referrals.length;
    const totalL2       = l2Referrals.length;
    const premiumL1     = l1Referrals.filter(r => r.referred.subscriptionPlan === 'premium').length;
    const premiumL2     = l2Referrals.filter(r => r.referred.subscriptionPlan === 'premium').length;
    const totalEarnings = user.referralEarnings;
    const canWithdraw   = totalEarnings >= MIN_WITHDRAWAL;

    return {
      referral_code:    user.referralCode,
      // Le mobile masque le formulaire « Entrer un code parrain » sur ce
      // champ. Il n'était pas renvoyé : le client retombait sur `?? false` et
      // proposait donc le formulaire à tout le monde, y compris à ceux qui ont
      // déjà un parrain — lesquels se prenaient l'erreur au moment de valider.
      has_referrer:     user.referredBy !== null,
      total_earnings:   totalEarnings,
      can_withdraw:     canWithdraw,
      min_withdrawal:   MIN_WITHDRAWAL,
      commission_l1:    COMMISSION_L1,
      commission_l2:    COMMISSION_L2,
      // La devise accompagne les montants : sans elle, l'ecran doit deviner.
      currency:         REFERRAL_CURRENCY,
      stats: {
        total_l1:   totalL1,
        premium_l1: premiumL1,
        total_l2:   totalL2,
        premium_l2: premiumL2,
        total_referrals: totalL1 + totalL2,
      },
      l1_referrals: l1Referrals.map(r => ({
        pseudo:       r.referred.pseudo,
        phone:        r.referred.phoneNumber,
        plan:         r.referred.subscriptionPlan,
        commission:   r.commissionAmount,
        is_paid:      r.isPaid,
        joined_at:    r.createdAt,
      })),
      l2_referrals: l2Referrals.map(r => ({
        pseudo:     r.referred.pseudo,
        plan:       r.referred.subscriptionPlan,
        commission: r.commissionAmount,
        is_paid:    r.isPaid,
        joined_at:  r.createdAt,
      })),
    };
  }

  /** Appliquer un code parrain (après inscription ou depuis le profil) */
  async applyReferralCode(userId: string, referralCode: string) {
    // Vérifier que l'user n'a pas déjà un parrain
    const user = await prisma.user.findUnique({ where: { id: userId } });
    if (!user) throw new Error('Utilisateur introuvable.');
    if (user.referredBy) throw new Error('Vous avez déjà un parrain.');

    // Trouver le parrain via son code
    const referrer = await prisma.user.findUnique({ where: { referralCode } });
    if (!referrer) throw new Error('Code parrainage invalide.');
    if (referrer.id === userId) throw new Error('Vous ne pouvez pas utiliser votre propre code.');

    // Lier le parrain à l'utilisateur
    await prisma.user.update({
      where: { id: userId },
      data:  { referredBy: referrer.id },
    });

    // Créer la relation de parrainage L1
    await prisma.referral.upsert({
      where:  { referrerId_referredId: { referrerId: referrer.id, referredId: userId } },
      update: {},
      create: {
        referrerId:       referrer.id,
        referredId:       userId,
        level:            1,
        commissionAmount: 0, // Commission versée quand le filleul devient Premium
      },
    });

    // Créer la relation L2 si le parrain a lui-même un parrain
    if (referrer.referredBy) {
      await prisma.referral.upsert({
        where:  { referrerId_referredId: { referrerId: referrer.referredBy, referredId: userId } },
        update: {},
        create: {
          referrerId:       referrer.referredBy,
          referredId:       userId,
          level:            2,
          commissionAmount: 0,
        },
      });
    }

    // Notifier le parrain
    await notifSvc.sendToUser(referrer.id, {
      title: 'Nouveau filleul !',
      body:  `${user.pseudo} vient de rejoindre PronoWin avec votre code. +${COMMISSION_L1} FCFA quand il s'abonne Premium !`,
      data:  { deep_link: '/compte', type: 'referral' },
    }, 'referral').catch(() => {});

    return { success: true, referrer_pseudo: referrer.pseudo };
  }

  /** Déclencher les commissions quand un filleul devient Premium */
  async triggerCommissions(newPremiumUserId: string) {
    const referrals = await prisma.referral.findMany({
      where:   { referredId: newPremiumUserId, isPaid: false },
      include: { referrer: true, referred: true },
    });

    let versees = 0;

    for (const ref of referrals) {
      const commission = ref.level === 1 ? COMMISSION_L1 : COMMISSION_L2;

      /**
       * C'est le marquage qui décide, pas la lecture.
       *
       * `findMany` ci-dessus et l'écriture ci-dessous sont deux instants
       * distincts. Un second appel — deux validations du même reçu d'achat
       * intégré qui se croisent, une revue de preuve pendant une
       * synchronisation — lisait les mêmes lignes encore non payées, et
       * créditait une seconde fois.
       *
       * `updateMany` avec `isPaid: false` dans le `where` fait trancher la
       * base : elle n'a qu'une ligne à changer, donc un seul appel obtient
       * `count: 1`. Les autres obtiennent `0` et ne créditent rien.
       *
       * Les deux écritures sont dans la même transaction : un crédit sans
       * marquage se reverserait indéfiniment, un marquage sans crédit perdrait
       * la commission.
       */
      const verse = await prisma.$transaction(async (t) => {
        const marquee = await t.referral.updateMany({
          where: { id: ref.id, isPaid: false },
          data:  { commissionAmount: commission, isPaid: true },
        });
        if (marquee.count === 0) return false;

        await t.user.update({
          where: { id: ref.referrerId },
          data:  { referralEarnings: { increment: commission } },
        });
        return true;
      });

      if (!verse) continue;
      versees++;

      // Notifier le parrain
      await notifSvc.sendToUser(ref.referrerId, {
        title: `Commission L${ref.level} reçue !`,
        body:  `${ref.referred.pseudo} vient de s'abonner Premium ! +${commission} FCFA crédités sur votre compte.`,
        data:  { deep_link: '/compte', type: 'referral' },
      }, 'referral').catch(() => {});
    }

    // Ce que l'appel a réellement versé — et non ce qu'il avait lu à l'entrée.
    return { commissions_paid: versees };
  }

  /** Demande de retrait des gains */
  async requestWithdrawal(params: {
    userId:      string;
    amount:      number;
    method:      string;
    phone:       string;
    useAsCredit: boolean; // true = crédit Premium, false = virement Mobile Money
  }) {
    const { userId, amount, method, phone, useAsCredit } = params;

    const user = await prisma.user.findUnique({ where: { id: userId } });
    if (!user) throw new Error('Utilisateur introuvable.');
    // Un montant qui n'est pas un nombre rend fausses toutes les comparaisons
    // qui suivent : il se refuse avant elles, quel que soit l'appelant.
    if (!Number.isFinite(amount) || amount <= 0) throw new ErreurMetier('Montant invalide.', 422);
    if (user.referralEarnings < amount) throw new Error('Solde insuffisant.');
    if (amount < MIN_WITHDRAWAL) throw new Error(`Minimum ${MIN_WITHDRAWAL} FCFA.`);

    // Déduction atomique et conditionnelle (WHERE referralEarnings>=amount évalué par
    // Postgres au moment de l'UPDATE) : évite qu'un retrait concurrent fasse passer
    // le solde de gains en négatif.
    if (useAsCredit) {
      // Convertir en jours Premium (prix du plan mensuel = 30 jours)
      const premiumDays = Math.floor((amount / PREMIUM_PRICE_FCFA_MONTHLY) * 30);
      const newExpiry = new Date(
        Math.max(Date.now(), user.subscriptionExpiresAt?.getTime() ?? Date.now()) +
        premiumDays * 86400000
      );

      const decremented = await prisma.user.updateMany({
        where: { id: userId, referralEarnings: { gte: amount } },
        data: {
          referralEarnings:      { decrement: amount },
          subscriptionPlan:      'premium',
          subscriptionExpiresAt: newExpiry,
        },
      });
      if (decremented.count === 0) throw new Error('Solde insuffisant.');

      return {
        success: true,
        type:    'credit',
        message: `${amount} FCFA convertis en ${premiumDays} jours Premium. Expiration : ${newExpiry.toLocaleDateString('fr-FR')}`,
        days_added: premiumDays,
      };

    } else {
      const tx = await prisma.$transaction(async (t) => {
        // Déduire provisoirement (sera confirmé par l'admin)
        const decremented = await t.user.updateMany({
          where: { id: userId, referralEarnings: { gte: amount } },
          data:  { referralEarnings: { decrement: amount } },
        });
        if (decremented.count === 0) throw new Error('Solde insuffisant.');

        return t.transaction.create({
          data: {
            userId,
            type:          'withdrawal',
            amount,
            currency:      REFERRAL_CURRENCY,
            senderPhone:   phone,
            paymentMethod: method,
            xbetId:        user.xbetId ?? undefined,
            status:        'pending',
            metadata:      { source: 'referral_earnings' },
          },
        });
      });

      return {
        success:        true,
        type:           'withdrawal',
        transaction_id: tx.id,
        message:        `Retrait de ${amount} FCFA sur ${phone} demandé. Traitement sous 30 min ouvrables.`,
      };
    }
  }

  /** Historique des gains */
  async getEarningsHistory(userId: string) {
    const referrals = await prisma.referral.findMany({
      where:   { referrerId: userId, isPaid: true },
      include: { referred: { select: { pseudo: true } } },
      orderBy: { createdAt: 'desc' },
    });

    return referrals.map(r => ({
      pseudo:     r.referred.pseudo,
      level:      r.level,
      amount:     r.commissionAmount,
      date:       r.createdAt,
    }));
  }
}
