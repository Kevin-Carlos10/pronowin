/**
 * Le message de fin de match (28 novembre 2026) : un seul par personne, qui
 * dit le résultat du pronostic principal et le score.
 */
import { messageFinDeMatch, regroupementFinDeMatch } from '../services/fin_de_match';

const base = { matchId: 'm1', homeTeam: 'Werder Bremen', awayTeam: 'Borussia Mönchengladbach', homeScore: 3, awayScore: 3 };
const principal = { id: 'p1', predictionLabel: 'Plus de 2,5 buts', predictionLabelEn: 'Over 2.5 goals', result: 'WIN' as const };

it('qui suit le match : le résultat, le pronostic et les autres pronostics', () => {
  const m = messageFinDeMatch({ ...base, principal, autres: ['LOSS', 'LOSS', 'PUSH'], avecPronostic: true });
  expect(m.title).toBe('Pronostic gagnant !');
  expect(m.body).toBe('Werder Bremen 3-3 Borussia Mönchengladbach · Prono : Plus de 2,5 buts · Autres pronostics : 2 perdus, 1 remboursé');
  expect(m.titleEn).toBe('Winning prediction!');
  expect(m.bodyEn).toContain('· Pick: Over 2.5 goals · Other picks: 2 lost, 1 refunded');
  expect(m.data).toEqual({ type: 'prono_result', deep_link: '/pronostics/p1', match_id: 'm1' });
});

it("qui suit une équipe : le résultat et le score, sans le pronostic", () => {
  const m = messageFinDeMatch({ ...base, principal: { ...principal, result: 'LOSS' }, autres: ['WIN'], avecPronostic: false });
  expect(m.title).toBe('Pronostic perdant');
  expect(m.body).toBe('Werder Bremen 3-3 Borussia Mönchengladbach');
});

it('sans pronostic réglé : « Fin de match », vers la fiche du match', () => {
  const m = messageFinDeMatch({ ...base, principal: null, avecPronostic: true });
  expect(m).toMatchObject({
    title: 'Fin de match : Werder Bremen 3 - 3 Borussia Mönchengladbach', body: 'Le match est terminé.',
    data: { type: 'match_finished', deep_link: '/pronostics/m1' },
  });
  expect(regroupementFinDeMatch('m1')).toBe('fin-m1');
});
