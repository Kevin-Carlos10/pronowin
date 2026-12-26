import { NextFunction, Request, Response } from 'express';

import logger from './logger';

/**
 * Une erreur dans une route asynchrone ne doit jamais arrêter l'API.
 *
 * Express 4 n'attend pas les fonctions `async` : une erreur levée hors d'un
 * `try` y devient une promesse rejetée que personne n'écoute, et Node arrête
 * alors tout le processus. Constaté le 25 décembre 2026 : `PATCH /profile`
 * avec un pseudo envoyé comme un nombre, ou `GET /api/img?url[]=a` sans aucun
 * compte, coupaient l'API pour tout le monde — une seule requête suffisait.
 *
 * Corriger route par route laisserait la prochaine oubliée ouverte. Le geste
 * est donc fait une fois, là où Express appelle chaque fonction : la promesse
 * est écoutée, et son erreur rejoint le gestionnaire d'erreurs de `index.ts`.
 */
// eslint-disable-next-line @typescript-eslint/no-require-imports
const Layer = require('express/lib/router/layer') as {
  prototype: { handle_request: Function; __asynchrone?: boolean };
};

export function capterErreursAsynchrones(): void {
  if (Layer.prototype.__asynchrone) return;
  Layer.prototype.__asynchrone = true;
  Layer.prototype.handle_request = function (
    this: { handle: Function }, req: Request, res: Response, next: NextFunction,
  ) {
    const fn = this.handle;
    // Plus de trois paramètres : un gestionnaire d'erreurs, pas une route.
    if (fn.length > 3) return next();
    const echouer = (e: unknown) => {
      // La réponse est déjà partie : rien à envoyer, mais tout à dire.
      if (res.headersSent) {
        logger.error(`[API] Erreur après l'envoi de la réponse — ${req.method} ${req.originalUrl} — `
          + ((e as Error)?.stack ?? String(e)));
        return;
      }
      next(e ?? new Error('Échec sans motif.'));
    };
    try {
      const r = fn(req, res, next);
      if (r && typeof r.then === 'function') r.then(undefined, echouer);
    } catch (e) {
      echouer(e);
    }
  };
}

/**
 * Le dernier filet : les tâches lancées sans être attendues (notification,
 * journal, tâche planifiée). Une panne y est une ligne de journal, pas la
 * coupure de l'API. `uncaughtException`, elle, garde le comportement de
 * Node : l'état du processus n'est plus sûr, pm2 le relance.
 */
export function capterPromessesOubliees(): void {
  process.on('unhandledRejection', (e) => {
    logger.error(`[API] Promesse rejetée sans être attendue — ${(e as Error)?.stack ?? String(e)}`);
  });
}
