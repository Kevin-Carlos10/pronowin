/**
 * Routes « catalogue » — extraites de server.js.
 *
 * `server.js` faisait 2 586 lignes pour 89 routes. Le découpage suit les
 * domaines métier, pas les verbes HTTP : on cherche un écran, pas un GET.
 *
 * Ces modules reçoivent le contexte partagé (helpers, middlewares, client API)
 * plutôt que de le réimporter : il n'y a qu'une seule configuration, un seul
 * client Axios et un seul jeu de fichiers de données — les dupliquer aurait
 * créé autant d'occasions de les faire diverger.
 */
const { instantDepuisFormulaire, heureLocale, valeurChampDans } = require('../lib/programmation');

module.exports = (app, ctx) => {
  const {
    api, requireAuth, requireMain, requirePerm, logAction, sendCSV,
    loadSubs, saveSubs, empreinteSubs, saveSubsSi,
    loadSettings, saveSettings, empreinteSettings, saveSettingsSi,
    loadNews, saveNews, loadBans, saveBans, loadLogs, saveLogs,
    loadNotifHistory, saveNotifHistory, getNewsCategories,
    uid, hashPwd, checkPwd, getClientIP, ecrireJson,
    ERR_ECRITURE, ERR_CONFLIT, PERMISSIONS, DATA_DIR, LOG_MAX,
    STATS_ENDPOINTS, NEWS_DEFAULT_CATEGORIES,
    fs, path, slugify, sanitize, clampInt, sseBroadcast,
    banUser, unbanUser, getActiveBan, ACTION_LABELS,
    SA_FILE, BANS_FILE, NEWS_FILE, LOG_FILE, NOTIF_FILE, SETTINGS_FILE,
  } = ctx;

  // Lecture seule groupée, avec les mêmes droits que la liste des pronostics.
  app.post('/admin/api/pronostics/scores', requireAuth, requirePerm('pronostics'), async (req, res) => {
    const ids = req.body?.ids;
    if (!Array.isArray(ids) || !ids.length || ids.length > 400 || ids.some(id => typeof id !== 'string' || !/^[a-zA-Z0-9_-]{1,80}$/.test(id))) {
      return res.status(400).json({message:'Liste de matchs invalide.'});
    }
    try {
      const r = await api(req.admin.jeton).post('/pronostics/admin/scores', {ids});
      res.setHeader('Cache-Control','no-store');
      res.json(r.data);
    } catch(e) {
      res.status(e.response?.status === 401 ? 401 : 503).json({message:'Actualisation des scores indisponible.'});
    }
  });

  app.get('/admin/pronostics', requireAuth, requirePerm('pronostics'), async (req, res) => {
    const a = api(req.admin.jeton);
    const competition   = req.query.competition ?? '';
    const statusFilter  = req.query.status ?? '';
    const q             = (req.query.q ?? '').trim();
    const date          = req.query.date ?? '';
    const mine          = req.query.mine === '1';
    const live          = req.query.live === '1';
    try {
      const [r, leaguesRes, progRes] = await Promise.all([
        a.get('/pronostics/admin/upcoming', { params: {
          ...(competition ? { competition } : {}),
          // Plafond d'affichage : « Tout » ouvre sur plusieurs milliers de
          // rencontres. L'export CSV, lui, n'envoie pas de limite.
          limit: 400,
          ...(q            ? { search: q }   : {}),
          ...(live         ? { live: '1' }   : mine ? { mine: '1' } : date ? { date } : {}),
        }}),
        // Raccourcis de ligue dans le filtre = les compétitions activées dans
        // /admin/leagues (liste blanche du flux public), plutôt qu'une liste
        // figée dans le template — reste à jour automatiquement.
        a.get('/pronostics/admin/leagues').catch(() => ({ data: [] })),
        // Les publications programmées : un brouillon qui partira seul ne
        // doit pas se confondre avec un brouillon oublié.
        a.get('/admin/programmations/pronostics').catch(() => ({ data: { aVenir: [] } })),
      ]);
      const programmees = {};
      for (const p of progRes.data?.aVenir ?? []) {
        if (p.pronostic?.matchId) programmees[p.pronostic.matchId] = heureLocale(p.prevueLe);
      }
      const visibleLeagues = (leaguesRes.data ?? []).filter(l => l.isVisible);
      // Total avant troncature — l'en-tête existe pour que la page annonce
      // « 400 sur 3 197 » au lieu de laisser croire qu'il n'y a que 400 matchs.
      const totalMatchs = parseInt(r.headers?.['x-total-count'] ?? '', 10);
      res.render('pronostics', { adminName: req.admin.nom ?? 'Admin', matches: r.data ?? [], visibleLeagues, competition, statusFilter, q, date, mine, live, programmees,
        totalMatchs: Number.isFinite(totalMatchs) ? totalMatchs : null,
        success: req.query.success === '1', error: null,
        flash: req.query.ok ? {
          ok:    ['publie', 'programme'].includes(req.query.ok) ? req.query.ok : 'brouillon',
          match: sanitize(req.query.match ?? '', 80),
          tip:   sanitize(req.query.tip   ?? '', 60),
          quand: sanitize(req.query.quand ?? '', 40),
        } : null });
    } catch (e) {
      if (e.response?.status === 401) return res.redirect('/admin/login?expired=1');
      res.render('pronostics', { adminName: req.admin.nom ?? 'Admin', matches: [], visibleLeagues: [], competition, statusFilter, q, date, mine, live, totalMatchs: null, success: false, flash: null, error: e.response?.data?.message ?? e.message });
    }
  });

  app.get('/admin/pronostics/export', requireAuth, requirePerm('pronostics'), async (req, res) => {
    const a = api(req.admin.jeton);
    try {
      const competition = req.query.competition ?? '';
      const r = await a.get('/pronostics/admin/upcoming' + (competition ? '?competition=' + competition : ''));
      const matches = r.data ?? [];
      const date    = new Date().toISOString().slice(0,10);
      const headers = ['ID Match','Compétition','Équipe Domicile','Équipe Extérieur','Date match','Tip','Côte','Is Premium','Publié','Créé le'];
      const rows = matches.map(m => [
        m.id, m.competition ?? '',
        m.homeTeam ?? '', m.awayTeam ?? '',
        m.matchDate ? new Date(m.matchDate).toLocaleString('fr-FR') : '',
        m.pronostic?.tip ?? '', m.pronostic?.odds ?? '',
        m.pronostic?.is_premium ? 'Oui' : 'Non',
        m.pronostic?.published  ? 'Oui' : 'Non',
        m.pronostic?.createdAt  ? new Date(m.pronostic.createdAt).toLocaleString('fr-FR') : '',
      ]);
      sendCSV(res, `pronostics_${date}.csv`, headers, rows);
    } catch (e) { res.redirect('/admin/pronostics?error=' + encodeURIComponent('Erreur export : ' + (e.friendlyMessage ?? e.message))); }
  });

  // Proxy cotes → The Odds API (via backend, avec auth admin)

  app.get('/admin/pronostics/edit/:matchId/odds', requireAuth, requirePerm('pronostics'), async (req, res) => {
    const a = api(req.admin.jeton);
    try {
      const r = await a.get('/pronostics/admin/match/' + req.params.matchId + '/odds');
      res.json(r.data);
    } catch (e) {
      res.status(e.response?.status ?? 500).json({ message: e.response?.data?.message ?? e.message });
    }
  });

  // Effectif des deux équipes — pour les marchés « joueur » du formulaire.

  app.get('/admin/pronostics/edit/:matchId/joueurs', requireAuth, requirePerm('pronostics'), async (req, res) => {
    const a = api(req.admin.jeton);
    try {
      const r = await a.get('/pronostics/admin/match/' + req.params.matchId + '/joueurs');
      res.json(r.data);
    } catch (e) {
      res.status(e.response?.status ?? 500).json({ message: e.response?.data?.message ?? e.message });
    }
  });

  // Avis du modèle API-Football pour ce match — aide à la décision affichée à
  // côté des cotes 1xBet dans le formulaire.

  app.get('/admin/pronostics/edit/:matchId/prediction', requireAuth, requirePerm('pronostics'), async (req, res) => {
    const a = api(req.admin.jeton);
    try {
      const r = await a.get('/pronostics/admin/match/' + req.params.matchId + '/prediction');
      res.json(r.data);
    } catch (e) {
      res.status(e.response?.status ?? 500).json({ message: e.response?.data?.message ?? e.message });
    }
  });

  /**
   * Ce que le formulaire doit dire d'une publication programmée : celle qui
   * est prévue, ou — s'il n'y en a plus — la dernière qui a échoué dans les
   * deux derniers jours. Une lecture impossible n'empêche pas d'éditer.
   */
  async function etatProgrammation(a, pronosticId) {
    const vide = { programmation: null, programmationEchec: null, heureLocale, valeurProgrammation: valeurChampDans(60) };
    if (!pronosticId) return vide;
    try {
      const r = await a.get('/admin/programmations/pronostics', { params: { pronostic: pronosticId } });
      const derniere = r.data?.passees?.[0];
      return { ...vide,
        programmation: r.data?.aVenir?.[0] ?? null,
        programmationEchec: derniere && derniere.statut === 'echec'
          && Date.now() - new Date(derniere.prevueLe).getTime() < 2 * 86_400_000 ? derniere : null };
    } catch { return vide; }
  }

  app.post('/admin/pronostics/programmations/:id/annuler', requireAuth, requirePerm('pronostics', 'write'), async (req, res) => {
    const matchId = String(req.body.match_id ?? '');
    const retour  = /^[\w-]{1,64}$/.test(matchId) ? '/admin/pronostics/edit/' + matchId : '/admin/pronostics';
    try {
      await api(req.admin.jeton).delete('/admin/programmations/pronostics/' + encodeURIComponent(req.params.id));
      logAction(req, 'programmation_annulee', `Publication programmée #${req.params.id}`, { programmation: req.params.id, matchId });
      res.redirect(retour + (retour.includes('/edit/') ? '?programmation=annulee' : ''));
    } catch (e) {
      if (e.response?.status === 401) return res.redirect('/admin/login?expired=1');
      res.redirect(retour + '?depublish_error=' + encodeURIComponent(e.response?.data?.message ?? e.message));
    }
  });

  // Plusieurs pronostics par match (23 novembre 2026) : `?prono=<id>` édite
  // ce pronostic, `?nouveau=1` en ajoute un ; sans l'un ni l'autre, le
  // principal.
  const ciblePronostic = (src) => ({
    ...(typeof src.prono === 'string' && src.prono ? { prono: src.prono } : {}),
    ...(src.nouveau === '1' ? { nouveau: '1' } : {}),
  });

  app.get('/admin/pronostics/edit/:matchId', requireAuth, requirePerm('pronostics'), async (req, res) => {
    const a = api(req.admin.jeton);
    try {
      const r = await a.get('/pronostics/admin/match/' + req.params.matchId, { params: ciblePronostic(req.query) });
      res.render('pronostic_form', { adminName: req.admin.nom ?? 'Admin', match: r.data, error: null, query: req.query,
        ...(await etatProgrammation(a, r.data?.pronostic?.id)) });
    } catch (e) {
      if (e.response?.status === 401) return res.redirect('/admin/login?expired=1');
      res.redirect('/admin/pronostics');
    }
  });

  app.post('/admin/pronostics/edit/:matchId', requireAuth, requirePerm('pronostics', 'write'), async (req, res) => {
    const a = api(req.admin.jeton);
    // « Programmer » : enregistrer en brouillon, puis demander la publication
    // à l'heure choisie. Sans heure valable, rien n'est écrit.
    const programmer = req.body.publish === 'programmer';
    const quand = programmer ? instantDepuisFormulaire(req.body, 'publier_le') : null;
    const { publier_le, quand_iso, ...champs } = req.body;
    const cible = ciblePronostic({ prono: req.body.pronostic_id, nouveau: req.body.nouveau === 'true' ? '1' : '' });
    const reafficher = async (message) => {
      try {
        const r2 = await a.get('/pronostics/admin/match/' + req.params.matchId, { params: cible });
        res.render('pronostic_form', { adminName: req.admin.nom ?? 'Admin', match: r2.data, error: message, query: cible,
          ...(await etatProgrammation(a, r2.data?.pronostic?.id)) });
      } catch { res.redirect('/admin/pronostics'); }
    };
    if (programmer && !quand) return reafficher("Choisissez la date et l'heure de publication.");
    try {
      const enregistre = await a.post('/pronostics/admin/pronostic', { ...champs, match_id: req.params.matchId, is_premium: req.body.is_premium === 'on', publish: req.body.publish === 'true' });
      if (programmer) {
        const libelleMatch = req.body.home_team && req.body.away_team
          ? `${req.body.home_team} – ${req.body.away_team}` : `Match #${req.params.matchId}`;
        try {
          await a.post('/admin/programmations/pronostics', {
            pronostic_id: enregistre.data?.id, match_id: req.params.matchId, prevue_le: quand.toISOString(),
          });
        } catch (e) {
          if (e.response?.status === 401) return res.redirect('/admin/login?expired=1');
          return reafficher("Brouillon enregistré, mais la publication n'a pas pu être programmée : "
            + (e.response?.data?.message ?? e.message));
        }
        logAction(req, 'pronostic_programme', libelleMatch, { matchId: req.params.matchId, prevueLe: quand.toISOString() });
        return res.redirect('/admin/pronostics?' + new URLSearchParams({
          ok: 'programme', match: libelleMatch.slice(0, 80), quand: heureLocale(quand.toISOString()),
        }).toString());
      }
      // Le formulaire renvoie les noms d'équipe en champs cachés : le journal
      // affichait « Match #09fa3d5a-a0c7-4011-a5f1… », un identifiant que
      // personne ne peut relier à un match en le lisant.
      const libelle = req.body.home_team && req.body.away_team
        ? `${req.body.home_team} – ${req.body.away_team}`
        : `Match #${req.params.matchId}`;
      const publie = req.body.publish === 'true';
      logAction(req, 'pronostic_published', libelle, { matchId: req.params.matchId, tip: req.body.tip, published: publie });

      // « success=1 » ne disait rien : ni quel match, ni quel pronostic, ni même
      // si c'était une publication ou un brouillon — les deux boutons du
      // formulaire redirigeaient ici, et la page annonçait « publié » dans les
      // deux cas. On transporte de quoi confirmer ce qui vient d'être fait.
      const params = new URLSearchParams({
        ok:    publie ? 'publie' : 'brouillon',
        match: libelle.slice(0, 80),
      });
      if (req.body.tip) params.set('tip', String(req.body.tip).slice(0, 60));
      res.redirect('/admin/pronostics?' + params.toString());
    } catch (e) {
      try {
        const r2 = await a.get('/pronostics/admin/match/' + req.params.matchId, { params: cible });
        res.render('pronostic_form', { adminName: req.admin.nom ?? 'Admin', match: r2.data, error: e.response?.data?.message ?? 'Erreur', query: cible });
      } catch { res.redirect('/admin/pronostics'); }
    }
  });

  /**
   * Dépublier un pronostic — retirer de la liste publique, sans y toucher.
   *
   * Le bouton « Dépublier » soumettait le formulaire entier avec
   * `publish=false`, ce qui passait par `upsertPronostic` — une écriture
   * complète du pronostic. Or ce chemin porte un garde-fou :
   *
   *     if (match.status === 'FINISHED')
   *       throw new Error('Impossible de créer un pronostic pour un match terminé.')
   *
   * Écrit pour empêcher de *créer* un pronostic après coup, il bloquait aussi
   * le simple retrait. Sur un match terminé — exactement quand on veut retirer
   * un pronostic de la vitrine — la dépublication échouait, et le message
   * parlait de création.
   *
   * `togglePublish` ne fait que basculer l'indicateur et n'a pas ce garde-fou :
   * il existait déjà côté serveur, aucun écran ne l'appelait.
   */
  app.post('/admin/pronostics/:pronosticId/depublier', requireAuth, requirePerm('pronostics', 'write'), async (req, res) => {
    const a = api(req.admin.jeton);
    const matchId = req.body.match_id;
    const retour  = matchId ? '/admin/pronostics/edit/' + matchId : '/admin/pronostics';
    try {
      await a.patch('/pronostics/admin/pronostic/' + req.params.pronosticId + '/publish',
        { publish: false });
      logAction(req, 'pronostic_unpublished',
        sanitize(req.body.libelle ?? `Pronostic #${req.params.pronosticId}`, 80),
        { pronosticId: req.params.pronosticId, matchId });
      res.redirect('/admin/pronostics?ok=depublie&match=' +
        encodeURIComponent(sanitize(req.body.libelle ?? '', 80)));
    } catch (e) {
      res.redirect(retour + '?depublish_error=' +
        encodeURIComponent(e.response?.data?.message ?? e.message));
    }
  });

  /**
   * Retirer un pronostic avant le coup d'envoi (23 novembre 2026) — publié
   * par erreur, mauvais match. Administrateur principal seulement. Les mises
   * de bankroll sont rendues ; le serveur refuse après le coup d'envoi (le
   * pronostic reste dans l'historique, son résultat dans le bilan).
   */
  app.post('/admin/pronostics/:pronosticId/supprimer', requireAuth, requireMain, async (req, res) => {
    const a = api(req.admin.jeton);
    const matchId = typeof req.body.match_id === 'string' ? req.body.match_id : '';
    const retour  = matchId ? '/admin/pronostics/edit/' + encodeURIComponent(matchId) : '/admin/pronostics';
    try {
      const r = await a.delete('/pronostics/admin/pronostic/' + encodeURIComponent(req.params.pronosticId));
      logAction(req, 'pronostic_supprime', sanitize(req.body.libelle ?? `Pronostic #${req.params.pronosticId}`, 80),
        { pronosticId: req.params.pronosticId, matchId, misesRendues: r.data?.mises_rendues ?? 0 });
      res.redirect(retour + '?retire=' + encodeURIComponent(String(r.data?.mises_rendues ?? 0)));
    } catch (e) {
      if (e.response?.status === 401) return res.redirect('/admin/login?expired=1');
      res.redirect(retour + '?retrait_erreur=' + encodeURIComponent(e.response?.data?.message ?? e.message));
    }
  });

  // Forcer le résultat WIN/LOSS/reset manuellement sur un pronostic

  app.post('/admin/pronostics/result/:pronosticId', requireAuth, requirePerm('pronostics', 'write'), async (req, res) => {
    const a = api(req.admin.jeton);
    const matchId = req.body.match_id;
    try {
      const result = req.body.result === 'null' ? null : req.body.result;
      await a.patch('/pronostics/admin/pronostic/' + req.params.pronosticId + '/result', { result });
      logAction(req, 'pronostic_result_override', `Pronostic #${req.params.pronosticId}`, { result });
      res.redirect('/admin/pronostics/edit/' + matchId + '?result_success=1');
    } catch (e) {
      res.redirect('/admin/pronostics/edit/' + matchId + '?result_error=' + encodeURIComponent(e.response?.data?.message ?? e.message));
    }
  });

  /**
   * Désigner le pronostic gratuit du jour.
   *
   * La capacité existait de bout en bout — colonne `isDailyFree`, endpoint
   * `set-daily`, route publique `/pronostics/daily` consommée par l'app — mais
   * aucun écran ne l'exposait. Résultat mesuré : 0 pronostic marqué sur 43, et
   * l'application retombait en permanence sur son repli, « le premier
   * pronostic gratuit du jour par ordre d'heure ». La vitrine gratuite, celle
   * qui décide si un visiteur s'abonne, était donc choisie par un tri.
   *
   * L'API bascule le drapeau et retire celui des autres : un seul à la fois.
   */
  app.post('/admin/pronostics/daily/:pronosticId', requireAuth, requirePerm('pronostics', 'write'), async (req, res) => {
    const a = api(req.admin.jeton);
    const retour = req.body.retour ?? '/admin/pronostics';
    try {
      await a.patch('/pronostics/admin/pronostic/' + req.params.pronosticId + '/set-daily');
      logAction(req, 'pronostic_daily_set', `Pronostic #${req.params.pronosticId}`, { pronosticId: req.params.pronosticId });
      sseBroadcast('action', { type: 'pronostic_daily_set', adminName: req.admin.nom ?? 'Admin', ts: Date.now() });
      res.redirect(retour + (retour.includes('?') ? '&' : '?') + 'success='
        + encodeURIComponent('Pronostic gratuit du jour mis à jour — il est désormais visible par tous.'));
    } catch (e) {
      res.redirect(retour + (retour.includes('?') ? '&' : '?') + 'error='
        + encodeURIComponent(e.response?.data?.message ?? e.message));
    }
  });

  /**
   * Relancer la synchronisation des scores.
   *
   * `POST /pronostics/admin/sync-scores` existait sans aucun bouton. Or le
   * service porte deja un « filet de securite anti-blocage » pour les matchs
   * coinces en LIVE : le probleme est connu, mais l'administrateur n'avait
   * aucun recours depuis l'interface — il fallait attendre le cron.
   */
  app.post('/admin/pronostics/sync-scores', requireAuth, requirePerm('pronostics', 'write'), async (req, res) => {
    const a = api(req.admin.jeton);
    const retour = req.body.retour ?? '/admin/pronostics';
    try {
      const r = await a.post('/pronostics/admin/sync-scores');
      const n = r.data?.updated ?? r.data?.count ?? null;
      logAction(req, 'scores_synced', n !== null ? `${n} match(s)` : 'manuel', { updated: n });
      const msg = n !== null
        ? `Synchronisation terminée — ${n} match${n !== 1 ? 's' : ''} mis à jour.`
        : 'Synchronisation des scores lancée.';
      res.redirect(retour + (retour.includes('?') ? '&' : '?') + 'success=' + encodeURIComponent(msg));
    } catch (e) {
      res.redirect(retour + (retour.includes('?') ? '&' : '?') + 'error='
        + encodeURIComponent('Synchronisation impossible : ' + (e.response?.data?.message ?? e.friendlyMessage ?? e.message)));
    }
  });

  // Route AJAX pour forcer le résultat depuis la liste des pronostics

  app.post('/admin/pronostics/force-result/:pronosticId', requireAuth, requirePerm('pronostics', 'write'), async (req, res) => {
    const a = api(req.admin.jeton);
    try {
      const result = req.body.result === 'null' ? null : req.body.result;
      if (result !== 'WIN' && result !== 'LOSS' && result !== 'PUSH' && result !== null) {
        return res.status(400).json({ ok: false, message: 'result doit être WIN, LOSS, PUSH ou null.' });
      }
      await a.patch('/pronostics/admin/pronostic/' + req.params.pronosticId + '/result', { result });
      logAction(req, 'pronostic_result_force', `Pronostic #${req.params.pronosticId}`, { result });
      res.json({ ok: true });
    } catch (e) {
      res.status(e.response?.status ?? 500).json({ ok: false, message: e.response?.data?.message ?? e.message });
    }
  });

  // ─── BANKROLL (suivi des budgets/paris utilisateurs) ──────────────────────────
  // Export CSV des bankrolls — les autres listes du panel en avaient un, pas
  // celle-ci. On repart des mêmes filtres que l'écran affiché.

  app.get('/admin/leagues', requireAuth, requirePerm('pronostics'), async (req, res) => {
    const a = api(req.admin.jeton);
    try {
      const r = await a.get('/pronostics/admin/leagues');
      res.render('leagues', { adminName: req.admin.nom ?? 'Admin', leagues: r.data ?? [], error: null });
    } catch (e) {
      if (e.response?.status === 401) return res.redirect('/admin/login?expired=1');
      res.render('leagues', { adminName: req.admin.nom ?? 'Admin', leagues: [], error: e.response?.data?.message ?? e.friendlyMessage ?? e.message });
    }
  });

  // Route AJAX — bascule la visibilité d'une ligue dans le flux public

  app.post('/admin/leagues/:code/toggle', requireAuth, requirePerm('pronostics', 'write'), async (req, res) => {
    const a = api(req.admin.jeton);
    try {
      const league  = req.body.league;
      const visible = req.body.visible === true || req.body.visible === 'true';
      await a.post('/pronostics/admin/leagues/' + encodeURIComponent(req.params.code), { league, visible });
      logAction(req, 'league_visibility_toggle', `${league} (${req.params.code})`, { visible });
      res.json({ ok: true });
    } catch (e) {
      res.status(e.response?.status ?? 500).json({ ok: false, message: e.response?.data?.message ?? e.message });
    }
  });

  // Route AJAX — bascule un lot de compétitions en un seul appel

  app.post('/admin/leagues/bulk', requireAuth, requirePerm('pronostics', 'write'), async (req, res) => {
    const a = api(req.admin.jeton);
    try {
      const leagues = Array.isArray(req.body.leagues) ? req.body.leagues : [];
      const visible = req.body.visible === true || req.body.visible === 'true';
      const r = await a.post('/pronostics/admin/leagues-bulk', { leagues, visible });
      logAction(req, 'league_visibility_bulk',
        `${leagues.length} compétition(s) → ${visible ? 'visibles' : 'masquées'}`,
        { count: leagues.length, visible, codes: leagues.map(l => l.leagueCode) });
      res.json({ ok: true, ...r.data });
    } catch (e) {
      res.status(e.response?.status ?? 500).json({ ok: false, message: e.response?.data?.message ?? e.message });
    }
  });

  // ─── COMBINÉS PUBLIÉS ─────────────────────────────────────────────────────────
  //
  // Les combinés de l'équipe et leur code coupon 1xBet (11 décembre 2026) :
  // visibles par tous dans l'application, le code réservé aux abonnés Premium.
  // Les sélections sont celles du coupon : elles ne changent plus après la
  // publication (backend : combines_publies.service.ts).

  const ficheCombine = (id, message) =>
    '/admin/combines/' + encodeURIComponent(id) + (message ? '?' + new URLSearchParams([message]) : '');
  const listeCombines = (message) => '/admin/combines' + (message ? '?' + new URLSearchParams([message]) : '');

  app.get('/admin/combines', requireAuth, requirePerm('pronostics'), async (req, res) => {
    let donnees = null, erreur = null;
    const page = Math.max(1, parseInt(String(req.query.page ?? '1'), 10) || 1);
    try {
      donnees = (await api(req.admin.jeton).get('/admin/combines', { params: { page } })).data;
    } catch (e) {
      if (e.response?.status === 401) return res.redirect('/admin/login?expired=1');
      erreur = e.response?.data?.message ?? e.message;
    }
    res.render('combines', { donnees, erreur, pageCourante: page, success: req.query.success ?? null, error: req.query.error ?? null });
  });

  // `nouveau` avant `:id`.
  app.get('/admin/combines/nouveau', requireAuth, requirePerm('pronostics', 'write'), async (req, res) => {
    let eligibles = [], erreur = null;
    try {
      eligibles = (await api(req.admin.jeton).get('/admin/combines/eligibles')).data.pronostics ?? [];
    } catch (e) {
      if (e.response?.status === 401) return res.redirect('/admin/login?expired=1');
      erreur = e.response?.data?.message ?? e.message;
    }
    res.render('combine_form', { eligibles, erreur, saisie: null, success: null, error: null });
  });

  app.post('/admin/combines/nouveau', requireAuth, requirePerm('pronostics', 'write'), async (req, res) => {
    let selections = [];
    try { selections = JSON.parse(String(req.body.selections ?? '[]')); } catch { selections = []; }
    const saisie = {
      titre: req.body.titre, titre_en: req.body.titre_en, analyse: req.body.analyse, analyse_en: req.body.analyse_en,
      code_coupon: req.body.code_coupon, notifier: req.body.notifier === '1', selections: Array.isArray(selections) ? selections : [],
    };
    try {
      const r = await api(req.admin.jeton).post('/admin/combines', saisie);
      logAction(req, 'combine_publie', sanitize(r.data.titre, 80),
        { id: r.data.id, selections: r.data.selections.length, cote: r.data.coteTotale, notifie: saisie.notifier });
      res.redirect(ficheCombine(r.data.id, ['success', saisie.notifier
        ? 'Combiné publié et annoncé : il est dans l’onglet Combinés de l’application.'
        : 'Combiné publié : il est dans l’onglet Combinés de l’application.']));
    } catch (e) {
      if (e.response?.status === 401) return res.redirect('/admin/login?expired=1');
      // Saisie refusée : le formulaire revient avec ce qui était composé.
      let eligibles = [];
      try { eligibles = (await api(req.admin.jeton).get('/admin/combines/eligibles')).data.pronostics ?? []; }
      catch { /* la liste reste vide : le message dit pourquoi */ }
      res.status(422).render('combine_form', {
        eligibles, erreur: null, saisie, success: null, error: e.response?.data?.message ?? e.message,
      });
    }
  });

  app.get('/admin/combines/:id', requireAuth, requirePerm('pronostics'), async (req, res) => {
    try {
      const r = await api(req.admin.jeton).get('/admin/combines/' + encodeURIComponent(req.params.id));
      res.render('combine_detail', {
        combine: r.data, saisie: null, success: req.query.success ?? null, error: req.query.error ?? null,
      });
    } catch (e) {
      if (e.response?.status === 401) return res.redirect('/admin/login?expired=1');
      res.redirect(listeCombines(['error', e.response?.status === 404
        ? 'Combiné introuvable.' : 'Lecture impossible : ' + (e.response?.data?.message ?? e.message)]));
    }
  });

  app.post('/admin/combines/:id', requireAuth, requirePerm('pronostics', 'write'), async (req, res) => {
    const saisie = {
      titre: req.body.titre, titre_en: req.body.titre_en, analyse: req.body.analyse, analyse_en: req.body.analyse_en,
      code_coupon: req.body.code_coupon,
    };
    try {
      const r = await api(req.admin.jeton).post('/admin/combines/' + encodeURIComponent(req.params.id), saisie);
      logAction(req, 'combine_modifie', sanitize(r.data.titre, 80), { id: req.params.id, code: r.data.codeCoupon });
      res.redirect(ficheCombine(req.params.id, ['success', 'Combiné corrigé : l’application affiche le nouveau texte et le nouveau code.']));
    } catch (e) {
      if (e.response?.status === 401) return res.redirect('/admin/login?expired=1');
      let combine = null;
      try { combine = (await api(req.admin.jeton).get('/admin/combines/' + encodeURIComponent(req.params.id))).data; }
      catch { /* l'API ne répond plus : retour à la liste */ }
      const message = e.response?.data?.message ?? e.message;
      if (!combine) return res.redirect(listeCombines(['error', 'Correction impossible : ' + message]));
      res.status(422).render('combine_detail', { combine, saisie, success: null, error: message });
    }
  });

  app.post('/admin/combines/:id/retirer', requireAuth, requirePerm('pronostics', 'write'), async (req, res) => {
    const retire = req.body.retire === '1';
    try {
      const r = await api(req.admin.jeton).post('/admin/combines/' + encodeURIComponent(req.params.id) + '/retirer', { retire });
      logAction(req, retire ? 'combine_retire' : 'combine_remis', sanitize(r.data.titre, 80), { id: req.params.id });
      res.redirect(ficheCombine(req.params.id, ['success', retire
        ? 'Combiné retiré : il n’apparaît plus dans l’application.'
        : 'Combiné remis dans l’application.']));
    } catch (e) {
      if (e.response?.status === 401) return res.redirect('/admin/login?expired=1');
      res.redirect(ficheCombine(req.params.id, ['error', 'Action impossible : ' + (e.response?.data?.message ?? e.message)]));
    }
  });

  app.post('/admin/combines/:id/selections/:selectionId/resultat', requireAuth, requirePerm('pronostics', 'write'), async (req, res) => {
    const brut = String(req.body.resultat ?? '');
    const resultat = ['WIN', 'LOSS', 'PUSH'].includes(brut) ? brut : null;
    try {
      const r = await api(req.admin.jeton).post('/admin/combines/' + encodeURIComponent(req.params.id)
        + '/selections/' + encodeURIComponent(req.params.selectionId) + '/resultat', { resultat });
      const s = (r.data.selections ?? []).find(x => x.id === req.params.selectionId);
      logAction(req, 'combine_selection_reglee', sanitize(`${r.data.titre} · ${s?.rencontre ?? ''}`, 80),
        { id: req.params.id, selection: req.params.selectionId, resultat });
      res.redirect(ficheCombine(req.params.id, ['success', resultat
        ? `Sélection « ${s?.rencontre ?? ''} » réglée.`
        : `Sélection « ${s?.rencontre ?? ''} » : le résultat fixé à la main est effacé.`]));
    } catch (e) {
      if (e.response?.status === 401) return res.redirect('/admin/login?expired=1');
      res.redirect(ficheCombine(req.params.id, ['error', 'Réglage impossible : ' + (e.response?.data?.message ?? e.message)]));
    }
  });

  // ─── MONTANTES ────────────────────────────────────────────────────────────────
  //
  // Mise de départ, objectif et paliers (13 décembre 2026) : chaque palier est
  // un combiné publié, avec son code coupon (backend : montantes.service.ts).

  const ficheMontante = (id, message) =>
    '/admin/montantes/' + encodeURIComponent(id) + (message ? '?' + new URLSearchParams([message]) : '');
  const listeMontantes = (message) => '/admin/montantes' + (message ? '?' + new URLSearchParams([message]) : '');

  app.get('/admin/montantes', requireAuth, requirePerm('pronostics'), async (req, res) => {
    let donnees = null, erreur = null;
    try {
      donnees = (await api(req.admin.jeton).get('/admin/montantes')).data;
    } catch (e) {
      if (e.response?.status === 401) return res.redirect('/admin/login?expired=1');
      erreur = e.response?.data?.message ?? e.message;
    }
    res.render('montantes', { donnees, erreur, success: req.query.success ?? null, error: req.query.error ?? null });
  });

  // `nouvelle` avant `:id`.
  app.get('/admin/montantes/nouvelle', requireAuth, requirePerm('pronostics', 'write'), (req, res) => {
    res.render('montante_form', { saisie: null, success: null, error: null });
  });

  app.post('/admin/montantes/nouvelle', requireAuth, requirePerm('pronostics', 'write'), async (req, res) => {
    const saisie = {
      titre: req.body.titre, titre_en: req.body.titre_en, description: req.body.description,
      description_en: req.body.description_en, mise_depart: req.body.mise_depart, objectif: req.body.objectif,
    };
    try {
      const r = await api(req.admin.jeton).post('/admin/montantes', saisie);
      logAction(req, 'montante_creee', sanitize(r.data.titre, 80), { id: r.data.id, mise: r.data.miseDepart, objectif: r.data.objectif });
      res.redirect(ficheMontante(r.data.id, ['success', 'Montante lancée : publiez maintenant son premier palier.']));
    } catch (e) {
      if (e.response?.status === 401) return res.redirect('/admin/login?expired=1');
      res.status(422).render('montante_form', { saisie, success: null, error: e.response?.data?.message ?? e.message });
    }
  });

  app.get('/admin/montantes/:id', requireAuth, requirePerm('pronostics'), async (req, res) => {
    try {
      const r = await api(req.admin.jeton).get('/admin/montantes/' + encodeURIComponent(req.params.id));
      res.render('montante_detail', { montante: r.data, success: req.query.success ?? null, error: req.query.error ?? null });
    } catch (e) {
      if (e.response?.status === 401) return res.redirect('/admin/login?expired=1');
      res.redirect(listeMontantes(['error', e.response?.status === 404
        ? 'Montante introuvable.' : 'Lecture impossible : ' + (e.response?.data?.message ?? e.message)]));
    }
  });

  // Le palier suivant : le formulaire du combiné, au nom de la montante.
  app.get('/admin/montantes/:id/palier', requireAuth, requirePerm('pronostics', 'write'), async (req, res) => {
    const a = api(req.admin.jeton);
    try {
      const montante = (await a.get('/admin/montantes/' + encodeURIComponent(req.params.id))).data;
      if (!montante.peutAjouterPalier) {
        return res.redirect(ficheMontante(req.params.id, ['error', montante.palierEnJeu
          ? `Le palier ${montante.palierEnJeu} est en jeu : attendez son résultat avant de publier le suivant.`
          : 'La montante est terminée : elle ne prend plus de palier.']));
      }
      let eligibles = [], erreur = null;
      try { eligibles = (await a.get('/admin/combines/eligibles')).data.pronostics ?? []; }
      catch (e) { erreur = e.response?.data?.message ?? e.message; }
      res.render('combine_form', { montante, eligibles, erreur, saisie: null, success: null, error: null });
    } catch (e) {
      if (e.response?.status === 401) return res.redirect('/admin/login?expired=1');
      res.redirect(listeMontantes(['error', 'Lecture impossible : ' + (e.response?.data?.message ?? e.message)]));
    }
  });

  app.post('/admin/montantes/:id/palier', requireAuth, requirePerm('pronostics', 'write'), async (req, res) => {
    const a = api(req.admin.jeton);
    let selections = [];
    try { selections = JSON.parse(String(req.body.selections ?? '[]')); } catch { selections = []; }
    const saisie = {
      titre: req.body.titre, titre_en: req.body.titre_en, analyse: req.body.analyse, analyse_en: req.body.analyse_en,
      code_coupon: req.body.code_coupon, notifier: req.body.notifier === '1', selections: Array.isArray(selections) ? selections : [],
    };
    try {
      const r = await a.post('/admin/montantes/' + encodeURIComponent(req.params.id) + '/paliers', saisie);
      const m = r.data.montante;
      const numero = m.paliers.find(p => p.id === r.data.combineId)?.numero ?? '';
      logAction(req, 'montante_palier_publie', sanitize(`${m.titre} · palier ${numero}`, 80),
        { id: m.id, combine: r.data.combineId, notifie: saisie.notifier });
      res.redirect(ficheMontante(m.id, ['success', saisie.notifier
        ? `Palier ${numero} publié et annoncé : il est dans l’onglet Montante de l’application.`
        : `Palier ${numero} publié : il est dans l’onglet Montante de l’application.`]));
    } catch (e) {
      if (e.response?.status === 401) return res.redirect('/admin/login?expired=1');
      let montante = null, eligibles = [];
      try { montante = (await a.get('/admin/montantes/' + encodeURIComponent(req.params.id))).data; } catch { /* retour à la liste */ }
      try { eligibles = (await a.get('/admin/combines/eligibles')).data.pronostics ?? []; } catch { /* la liste reste vide */ }
      const message = e.response?.data?.message ?? e.message;
      if (!montante) return res.redirect(listeMontantes(['error', 'Publication impossible : ' + message]));
      if (!montante.peutAjouterPalier) return res.redirect(ficheMontante(req.params.id, ['error', message]));
      res.status(422).render('combine_form', { montante, eligibles, erreur: null, saisie, success: null, error: message });
    }
  });

  app.post('/admin/montantes/:id/arreter', requireAuth, requirePerm('pronostics', 'write'), async (req, res) => {
    try {
      const r = await api(req.admin.jeton).post('/admin/montantes/' + encodeURIComponent(req.params.id) + '/arreter', {});
      logAction(req, 'montante_arretee', sanitize(r.data.titre, 80), { id: req.params.id, capital: r.data.capital });
      res.redirect(ficheMontante(req.params.id, ['success', 'Montante arrêtée : elle reste dans l’historique de l’application.']));
    } catch (e) {
      if (e.response?.status === 401) return res.redirect('/admin/login?expired=1');
      res.redirect(ficheMontante(req.params.id, ['error', 'Action impossible : ' + (e.response?.data?.message ?? e.message)]));
    }
  });

  // ─── TRANSACTIONS ─────────────────────────────────────────────────────────────
};
