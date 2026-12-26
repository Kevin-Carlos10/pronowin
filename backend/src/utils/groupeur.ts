/**
 * Rassemble ce qui arrive en rafale, et l'envoie en une fois (25 décembre
 * 2026).
 *
 * Chaque ajout relance l'attente : le lot part après [attente] sans nouveauté,
 * et au plus tard [maximum] après son premier élément — une suite d'ajouts
 * sans pause ne doit pas repousser l'envoi indéfiniment.
 *
 * En mémoire : `vider` envoie ce qui attend, à l'arrêt du serveur.
 */
export class Groupeur<T> {
  private readonly lots = new Map<string, { elements: T[]; debut: number; minuteur: NodeJS.Timeout }>();

  constructor(private readonly options: {
    attente: number;
    maximum: number;
    envoyer: (cle: string, elements: T[]) => Promise<unknown>;
    /** Deux éléments de même identité : le dernier remplace le premier. */
    identite: (element: T) => string;
    surErreur: (e: Error) => void;
  }) {}

  ajouter(cle: string, element: T): void {
    const lot = this.lots.get(cle);
    if (lot) clearTimeout(lot.minuteur);
    const debut = lot?.debut ?? Date.now();
    const id = this.options.identite(element);
    const elements = [...(lot?.elements ?? []).filter((e) => this.options.identite(e) !== id), element];
    const delai = Math.max(0, Math.min(this.options.attente, debut + this.options.maximum - Date.now()));
    const minuteur = setTimeout(() => { void this.partir(cle); }, delai);
    this.lots.set(cle, { elements, debut, minuteur });
  }

  private async partir(cle: string): Promise<void> {
    const lot = this.lots.get(cle);
    if (!lot) return;
    clearTimeout(lot.minuteur);
    this.lots.delete(cle);
    try { await this.options.envoyer(cle, lot.elements); }
    catch (e) { this.options.surErreur(e as Error); }
  }

  /** Envoie tout de suite ce qui attend. */
  async vider(): Promise<void> {
    await Promise.all([...this.lots.keys()].map((cle) => this.partir(cle)));
  }
}
