-- Les combinés publiés par l'équipe, avec le code coupon 1xBet (11 décembre 2026).

-- CreateTable
CREATE TABLE "combines_publies" (
    "id" TEXT NOT NULL,
    "titre" TEXT NOT NULL,
    "titre_en" TEXT,
    "analyse" TEXT,
    "analyse_en" TEXT,
    "code_coupon" TEXT NOT NULL,
    "cote_totale" DOUBLE PRECISION NOT NULL,
    "premier_coup_envoi" TIMESTAMP(3) NOT NULL,
    "retire" BOOLEAN NOT NULL DEFAULT false,
    "auteur" TEXT NOT NULL,
    "publie_le" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "modifie_le" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "combines_publies_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "combines_publies_selections" (
    "id" TEXT NOT NULL,
    "combine_id" TEXT NOT NULL,
    "ordre" INTEGER NOT NULL,
    "pronostic_id" TEXT,
    "match_id" TEXT,
    "rencontre" TEXT NOT NULL,
    "selection" TEXT NOT NULL,
    "selection_en" TEXT,
    "coup_envoi" TIMESTAMP(3) NOT NULL,
    "cote" DOUBLE PRECISION NOT NULL,
    "resultat" TEXT,
    "premium" BOOLEAN NOT NULL DEFAULT false,

    CONSTRAINT "combines_publies_selections_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "combines_publies_retire_publie_le_idx" ON "combines_publies"("retire", "publie_le");

-- CreateIndex
CREATE INDEX "combines_publies_selections_combine_id_idx" ON "combines_publies_selections"("combine_id");

-- CreateIndex
CREATE INDEX "combines_publies_selections_pronostic_id_idx" ON "combines_publies_selections"("pronostic_id");

-- AddForeignKey
ALTER TABLE "combines_publies_selections" ADD CONSTRAINT "combines_publies_selections_combine_id_fkey" FOREIGN KEY ("combine_id") REFERENCES "combines_publies"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "combines_publies_selections" ADD CONSTRAINT "combines_publies_selections_pronostic_id_fkey" FOREIGN KEY ("pronostic_id") REFERENCES "pronostics"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "combines_publies_selections" ADD CONSTRAINT "combines_publies_selections_match_id_fkey" FOREIGN KEY ("match_id") REFERENCES "matches"("id") ON DELETE SET NULL ON UPDATE CASCADE;
