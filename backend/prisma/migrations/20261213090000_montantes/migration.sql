-- Les montantes de l'équipe : mise de départ, objectif, paliers-combinés (13 décembre 2026).

-- AlterTable
ALTER TABLE "combines_publies" ADD COLUMN     "montante_id" TEXT,
ADD COLUMN     "palier" INTEGER;

-- CreateTable
CREATE TABLE "montantes" (
    "id" TEXT NOT NULL,
    "titre" TEXT NOT NULL,
    "titre_en" TEXT,
    "description" TEXT,
    "description_en" TEXT,
    "mise_depart" INTEGER NOT NULL,
    "objectif" INTEGER NOT NULL,
    "arretee_le" TIMESTAMP(3),
    "auteur" TEXT NOT NULL,
    "cree_le" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "modifie_le" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "montantes_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "montantes_cree_le_idx" ON "montantes"("cree_le");

-- CreateIndex
CREATE INDEX "combines_publies_montante_id_idx" ON "combines_publies"("montante_id");

-- AddForeignKey
ALTER TABLE "combines_publies" ADD CONSTRAINT "combines_publies_montante_id_fkey" FOREIGN KEY ("montante_id") REFERENCES "montantes"("id") ON DELETE CASCADE ON UPDATE CASCADE;

