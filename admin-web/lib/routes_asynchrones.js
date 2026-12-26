/**
 * Une erreur dans une route asynchrone ne doit jamais arrêter le panneau.
 *
 * Express 4 n'attend pas les fonctions `async` : une erreur levée hors d'un
 * `try` arrête tout le processus (Node 15 et après). Le formulaire de
 * connexion, ouvert à tous, suffisait : un identifiant connu et un mot de
 * passe absent (25 décembre 2026). La promesse est écoutée là où Express
 * appelle chaque route, et son erreur rejoint le gestionnaire d'erreurs.
 *
 * Même règle côté API (backend/src/utils/routes_asynchrones.ts) et côté site
 * (website/routes_asynchrones.js).
 */
const Layer = require('express/lib/router/layer');

function capterErreursAsynchrones() {
  if (Layer.prototype.__asynchrone) return;
  Layer.prototype.__asynchrone = true;
  Layer.prototype.handle_request = function (req, res, next) {
    const fn = this.handle;
    // Plus de trois paramètres : un gestionnaire d'erreurs, pas une route.
    if (fn.length > 3) return next();
    const echouer = (e) => {
      // La réponse est déjà partie : rien à envoyer, mais tout à dire.
      if (res.headersSent) {
        console.error('[ERREUR après réponse]', req.method, req.path, e?.stack ?? e);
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

/** Les tâches lancées sans être attendues : une ligne de journal, pas une coupure. */
function capterPromessesOubliees() {
  process.on('unhandledRejection', (e) => {
    console.error('[PROMESSE REJETÉE]', e?.stack ?? e);
  });
}

module.exports = { capterErreursAsynchrones, capterPromessesOubliees };
