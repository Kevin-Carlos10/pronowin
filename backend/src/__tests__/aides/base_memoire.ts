/**
 * Une base Prisma simulée en mémoire, pour les bancs qui portent sur l'argent.
 *
 * Ce fichier ne contient aucun test — `testMatch` ne retient que `*.test.ts`.
 *
 * ── Ce qu'elle permet d'établir, et ce qu'elle ne permet pas ───────────────
 *
 * Elle reproduit fidèlement **la forme** des appels Prisma : `where` plat avec
 * `gte`/`in`, `increment`/`decrement`, `count` rendu par `updateMany`, et les
 * relations résolues par `include`. Les opérations sont asynchrones, donc deux
 * appels lancés ensemble s'entrelacent réellement — c'est ce qui permet de
 * reproduire une course.
 *
 * Elle ne reproduit **pas** l'isolation transactionnelle de Postgres :
 * `$transaction` exécute simplement la suite. Un banc bâti dessus n'établit
 * donc jamais qu'une écriture est atomique en production. Ce qu'il établit est
 * ce dont l'atomicité dépend — qu'une écriture soit **conditionnelle**, et que
 * le code ne poursuive que si elle a effectivement changé une ligne.
 */

/**
 * Une relation, dans les deux sens que ces bancs emploient.
 *
 * `vers-un` : la ligne porte la clé étrangère (`pronostic.matchId` → `match`).
 * `plusieurs` : les lignes de la table visée portent la clé (`bankroll.bets`),
 * avec leurs propres `orderBy`, `take` et `include` imbriqués.
 */
type Lien =
  | { cle: string; vers: Map<string, any>; liens?: Liens }
  | {
      plusieurs: true;
      cleEtrangere: string;
      vers: Map<string, any>;
      liens?: Liens;
    }
  | {
      // Un-à-un vu du côté sans clé (`bet.couvertureEnregistree`) : la ligne
      // de la table visée qui porte notre identifiant, ou null.
      unSeul: true;
      cleEtrangere: string;
      vers: Map<string, any>;
      liens?: Liens;
    };

type Liens = Record<string, Lien>;

export interface BaseMemoire {
  users:         Map<string, any>;
  referrals:     Map<string, any>;
  transactions:  Map<string, any>;
  subscriptions: Map<string, any>;
  iapPurchases:  Map<string, any>;
  bankrolls:     Map<string, any>;
  bankrollBets:  Map<string, any>;
  mouvements:    Map<string, any>;
  combines:      Map<string, any>;
  selectionsCombine: Map<string, any>;
  /** Les sélections des combinés publiés par l'équipe (11 décembre 2026). */
  selectionsPubliees: Map<string, any>;
  couvertures:   Map<string, any>;
  pronostics:    Map<string, any>;
  matches:       Map<string, any>;
}

/** Une ligne satisfait-elle une clause `where` ? */
function correspond(ligne: any, where: any): boolean {
  return Object.entries(where ?? {}).every(([cle, cond]: [string, any]) => {
    if (cle === 'OR') {
      return (cond as any[]).some((sous) => correspond(ligne, sous));
    }
    if (cle === 'NOT') {
      const sous = Array.isArray(cond) ? cond : [cond];
      return !sous.some((s: any) => correspond(ligne, s));
    }
    if (cond !== null && typeof cond === 'object' && !(cond instanceof Date)) {
      const c: any = cond;
      if ('gte' in c) return ligne[cle] >= c.gte;
      if ('gt'  in c) return ligne[cle] >  c.gt;
      if ('lte' in c) return ligne[cle] <= c.lte;
      if ('lt'  in c) return ligne[cle] <  c.lt;
      if ('in'  in c) return (c.in as any[]).includes(ligne[cle]);
      if ('not' in c) return ligne[cle] !== c.not;
      if ('equals' in c) return ligne[cle] === c.equals;
      if ('startsWith' in c) return String(ligne[cle] ?? '').startsWith(c.startsWith);

      // Clé unique composée : Prisma la nomme `champA_champB` et passe un objet
      // portant chaque champ. Sans ce cas, la comparaison portait sur une
      // colonne inexistante et ne correspondait jamais — un contrôle de doublon
      // bâti dessus aurait semblé fonctionner tout en ne voyant rien.
      return correspond(ligne, c);
    }
    // Une colonne absente de la ligne vaut NULL, comme en base : `{ result:
    // null }` doit trouver un pari créé sans résultat.
    if (cond === null) return ligne[cle] === null || ligne[cle] === undefined;
    return ligne[cle] === cond;
  });
}

/** Applique un `data` Prisma (valeurs directes ou `increment`/`decrement`). */
function appliquer(ligne: any, data: any): void {
  for (const [cle, val] of Object.entries(data ?? {})) {
    if (val !== null && typeof val === 'object' && !(val instanceof Date)) {
      const v: any = val;
      if ('increment' in v) { ligne[cle] = (ligne[cle] ?? 0) + v.increment; continue; }
      if ('decrement' in v) { ligne[cle] = (ligne[cle] ?? 0) - v.decrement; continue; }
    }
    ligne[cle] = val;
  }
}

/** Trie une liste selon un `orderBy` Prisma à un seul champ. */
function ordonner(lignes: any[], orderBy: any): any[] {
  if (!orderBy) return lignes;
  const [champ, sens] = Object.entries(orderBy)[0] as [string, string];
  return [...lignes].sort((a, b) => {
    const x = a[champ], y = b[champ];
    const d = x === y ? 0 : (x > y ? 1 : -1);
    return sens === 'desc' ? -d : d;
  });
}

export function creerBase() {
  const base: BaseMemoire = {
    users:         new Map(),
    referrals:     new Map(),
    transactions:  new Map(),
    subscriptions: new Map(),
    iapPurchases:  new Map(),
    bankrolls:     new Map(),
    bankrollBets:  new Map(),
    mouvements:    new Map(),
    combines:      new Map(),
    selectionsCombine: new Map(),
    selectionsPubliees: new Map(),
    couvertures:   new Map(),
    pronostics:    new Map(),
    matches:       new Map(),
  };

  /**
   * Résout les relations demandées par `include`.
   *
   * [liens] associe un nom de relation à la clé étrangère qui la porte **et** à
   * la table visée. La cible a d'abord été codée en dur sur `users` : toute
   * autre relation revenait alors `null` en silence, et un banc bâti dessus
   * mesurait une règle à qui on n'avait rien donné à lire.
   */
  /**
   * Les relations qu'un `select` demande, traitées comme un `include` : Prisma
   * les rend dans les deux cas. Sans cela, `select: { couvertureEnregistree:
   * … }` rendait la ligne sans sa couverture, et un calcul qui la compte ne
   * pouvait pas être éprouvé ici (28 novembre 2026).
   */
  const relationsDe = (select: any, liens: Liens): any => {
    if (!select) return undefined;
    const r: any = {};
    for (const [nom, v] of Object.entries(select)) if (liens[nom] && v) r[nom] = v;
    return Object.keys(r).length ? r : undefined;
  };
  const sousRelations = (opts: any, liens: Liens) => opts.include ?? relationsDe(opts.select, liens);

  const joindre = (ligne: any, include: any, liens: Liens): any => {
    if (!include) return ligne;
    const enrichie = { ...ligne };

    for (const nom of Object.keys(include)) {
      const lien = liens[nom];
      if (!include[nom] || !lien) continue;

      if ('unSeul' in lien) {
        const opts = typeof include[nom] === 'object' ? include[nom] : {};
        const trouve = [...lien.vers.values()].find((x) => x[lien.cleEtrangere] === ligne.id);
        enrichie[nom] = trouve ? joindre({ ...trouve }, sousRelations(opts, lien.liens ?? {}), lien.liens ?? {}) : null;
        continue;
      }

      if ('plusieurs' in lien) {
        // Les options de l'include portent ici : `orderBy`, `take`, et les
        // relations imbriquées de chaque élément.
        const opts = typeof include[nom] === 'object' ? include[nom] : {};
        let liste = [...lien.vers.values()]
          .filter((x) => x[lien.cleEtrangere] === ligne.id);
        liste = ordonner(liste, opts.orderBy);
        if (typeof opts.take === 'number') liste = liste.slice(0, opts.take);
        enrichie[nom] = liste.map(
          (x) => joindre({ ...x }, sousRelations(opts, lien.liens ?? {}), lien.liens ?? {}));
        continue;
      }

      // Les relations imbriquées aussi : `bet.bankroll.user`, que lit le
      // règlement des paris.
      const cible = lien.vers.get(ligne[lien.cle]);
      const sous = typeof include[nom] === 'object' ? sousRelations(include[nom], lien.liens ?? {}) : undefined;
      enrichie[nom] = cible ? joindre({ ...cible }, sous, lien.liens ?? {}) : null;
    }

    return enrichie;
  };

  /**
   * Les opérations d'une table.
   *
   * Toutes asynchrones, et c'est le point : chaque `await` cède la main, si
   * bien que deux appels lancés ensemble s'entrelacent comme deux requêtes
   * concurrentes le feraient.
   */
  const table = (magasin: Map<string, any>, liens: Liens = {}, uniques: string[] = []) => {
    let compteur = 0;
    /**
     * Les contraintes d'unicité, comme Postgres les appliquerait : une
     * insertion en double lève l'erreur que Prisma rend (`P2002`). Sans elle,
     * un code qui s'appuie sur la contrainte pour départager deux appels
     * concurrents ne pourrait pas être éprouvé ici.
     */
    const verifierUnicite = (ligne: any) => {
      for (const champ of uniques) {
        if (ligne[champ] === undefined || ligne[champ] === null) continue;
        if ([...magasin.values()].some((x) => x[champ] === ligne[champ])) {
          throw Object.assign(new Error(`Unique constraint failed on the fields: (\`${champ}\`)`),
            { code: 'P2002' });
        }
      }
    };
    const filtrer = (where: any) =>
      [...magasin.values()].filter((x) => correspond(x, where));

    return {
      findUnique: async ({ where, include, select }: any) => {
        const l = filtrer(where)[0];
        return l ? joindre({ ...l }, include ?? relationsDe(select, liens), liens) : null;
      },
      findFirst: async ({ where, include, select, orderBy }: any = {}) => {
        const l = ordonner(filtrer(where), orderBy)[0];
        return l ? joindre({ ...l }, include ?? relationsDe(select, liens), liens) : null;
      },
      // `skip` et `take` sont honorés : sans eux, un banc portant sur une
      // lecture paginée lisait tout, et ne pouvait donc pas distinguer un
      // calcul fait sur la page affichée d'un calcul fait sur l'ensemble —
      // précisément ce que `resume_paris.test.ts` doit mesurer.
      findMany: async ({ where, include, select, orderBy, skip, take }: any = {}) => {
        let lignes = ordonner(filtrer(where), orderBy);
        if (typeof skip === 'number') lignes = lignes.slice(skip);
        if (typeof take === 'number') lignes = lignes.slice(0, take);
        const inc = include ?? relationsDe(select, liens);
        return lignes.map((x) => joindre({ ...x }, inc, liens));
      },
      count: async ({ where }: any = {}) => filtrer(where).length,
      update: async ({ where, data }: any) => {
        const l = filtrer(where)[0];
        if (!l) throw new Error('ligne introuvable');
        appliquer(l, data);
        return { ...l };
      },
      updateMany: async ({ where, data }: any) => {
        const lignes = filtrer(where);
        lignes.forEach((l) => appliquer(l, data));
        return { count: lignes.length };
      },
      delete: async ({ where }: any) => {
        const l = filtrer(where)[0];
        if (!l) throw new Error('ligne introuvable');
        magasin.delete(l.id);
        return { ...l };
      },
      deleteMany: async ({ where }: any = {}) => {
        const lignes = filtrer(where);
        lignes.forEach((l) => magasin.delete(l.id));
        return { count: lignes.length };
      },
      create: async ({ data }: any) => {
        verifierUnicite(data);
        const id = data.id ?? `auto-${++compteur}`;
        const l = { id, ...data };
        magasin.set(id, l);
        return { ...l };
      },
      upsert: async ({ where, create, update }: any) => {
        const l = filtrer(where)[0];
        if (l) { appliquer(l, update); return { ...l }; }
        verifierUnicite(create);
        const id = create.id ?? `auto-${++compteur}`;
        const neuf = { id, ...create };
        magasin.set(id, neuf);
        return { ...neuf };
      },
      groupBy: async ({ by, where, _count, _sum }: any) => {
        const groupes = new Map<string, any[]>();
        for (const l of filtrer(where)) {
          const cle = JSON.stringify((by as string[]).map((c) => l[c] ?? null));
          (groupes.get(cle) ?? groupes.set(cle, []).get(cle)!).push(l);
        }
        return [...groupes.entries()].map(([cle, lignes]) => {
          const valeurs = JSON.parse(cle) as any[];
          const g: any = {};
          (by as string[]).forEach((c, i) => { g[c] = valeurs[i]; });
          if (_count) g._count = { _all: lignes.length };
          if (_sum) {
            g._sum = {};
            for (const champ of Object.keys(_sum)) {
              g._sum[champ] = lignes.reduce((n, l) => n + (l[champ] ?? 0), 0);
            }
          }
          return g;
        });
      },
      aggregate: async ({ where, _sum }: any) => {
        const lignes = filtrer(where);
        const somme: any = {};
        for (const champ of Object.keys(_sum ?? {})) {
          somme[champ] = lignes.reduce((n, l) => n + (l[champ] ?? 0), 0);
        }
        return { _sum: somme };
      },
    };
  };

  const liensMatch = { match: { cle: 'matchId', vers: base.matches } };
  const couvertureDe = (cle: string) => ({ unSeul: true as const, cleEtrangere: cle, vers: base.couvertures });

  const prisma: any = {
    user:         table(base.users),
    referral:     table(base.referrals, {
      referrer: { cle: 'referrerId', vers: base.users },
      referred: { cle: 'referredId', vers: base.users },
    }),
    transaction:  table(base.transactions, { user: { cle: 'userId', vers: base.users } }),
    subscription: table(base.subscriptions, { user: { cle: 'userId', vers: base.users } }),
    iapPurchase:  table(base.iapPurchases, { user: { cle: 'userId', vers: base.users } }, ['transactionId']),
    userBankroll: table(base.bankrolls, {
      user: { cle: 'userId', vers: base.users },
      bets: {
        plusieurs: true,
        cleEtrangere: 'bankrollId',
        vers: base.bankrollBets,
        liens: {
          pronostic: { cle: 'pronosticId', vers: base.pronostics, liens: liensMatch },
          couvertureEnregistree: couvertureDe('pariId'),
        },
      },
      combines: {
        plusieurs: true,
        cleEtrangere: 'bankrollId',
        vers: base.combines,
        liens: { couvertureEnregistree: couvertureDe('combineId') },
      },
    }),
    bankrollBet:  table(base.bankrollBets, {
      pronostic: { cle: 'pronosticId', vers: base.pronostics, liens: liensMatch },
      bankroll:  { cle: 'bankrollId', vers: base.bankrolls, liens: { user: { cle: 'userId', vers: base.users } } },
      couvertureEnregistree: couvertureDe('pariId'),
    }),
    bankrollMouvement: table(base.mouvements),
    // Combinés et couvertures enregistrées (27 novembre 2026).
    bankrollCombine: table(base.combines, {
      bankroll:   { cle: 'bankrollId', vers: base.bankrolls, liens: { user: { cle: 'userId', vers: base.users } } },
      selections: {
        plusieurs: true, cleEtrangere: 'combineId', vers: base.selectionsCombine,
        liens: { pronostic: { cle: 'pronosticId', vers: base.pronostics, liens: liensMatch } },
      },
      couvertureEnregistree: couvertureDe('combineId'),
    }),
    bankrollCombineSelection: table(base.selectionsCombine, {
      combine:   { cle: 'combineId', vers: base.combines },
      pronostic: { cle: 'pronosticId', vers: base.pronostics, liens: liensMatch },
    }),
    // Un pronostic modifié détache ses sélections publiées (11 décembre 2026).
    combinePublieSelection: table(base.selectionsPubliees),
    bankrollCouverture: table(base.couvertures, {
      bankroll: { cle: 'bankrollId', vers: base.bankrolls },
    }, ['pariId', 'combineId']),
    pronostic:    table(base.pronostics, { match: { cle: 'matchId', vers: base.matches } }),
    match:        table(base.matches),
    // Sans isolation : voir la note en tête de fichier.
    $transaction: async (fn: any) => fn(prisma),
  };

  return { prisma, _base: base };
}
