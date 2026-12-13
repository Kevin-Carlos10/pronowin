-- La phase du direct (1H, HT, 2H, ET, BT, P…) : « MT » sur les cartes à la mi-temps,
-- au lieu d'un « 45' » figé (28 novembre 2026).
-- AlterTable
ALTER TABLE "matches" ADD COLUMN     "phase" TEXT;
