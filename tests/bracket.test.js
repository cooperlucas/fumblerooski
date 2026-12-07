import { test } from 'node:test';
import assert from 'node:assert/strict';
import { tourneyById, buildBracket, roundOf, tourneyFor, pathOf, nextLine } from '../src/data/bracket.js';

const tm = (id, abbr = id.toUpperCase()) => ({ id, abbr, name: abbr });
const gm = (id, note, away, home, as, hs, date) => ({
  id, lg: 'cfb', note, date: date || '2026-11-21T18:00Z', state: as == null ? 'pre' : 'final',
  away: { ...tm(away), score: as == null ? '' : String(as) }, home: { ...tm(home), score: hs == null ? '' : String(hs) },
});
const R1 = 'Division III Championship - First Round', R2 = 'Division III Championship - Second Round', R3 = 'Division III Championship - Third Round';

test('round names come off the game note, title game included', () => {
  const t = tourneyById('d3');
  assert.equal(roundOf(t, R1), 0);
  assert.equal(roundOf(t, R3), 2);
  assert.equal(roundOf(t, 'Division III Championship - Quarterfinal'), 3);
  assert.equal(roundOf(t, 'NCAA Division III Football Championship'), 5);
  assert.equal(roundOf(t, 'Lakefront Bowl'), -1);
  assert.equal(roundOf(tourneyById('cfp'), 'College Football Playoff Quarterfinal at the Rose Bowl'), 1);
  assert.equal(roundOf(tourneyById('d2'), R1), 0, 'a game filed under the wrong division in a division feed still counts');
  assert.equal(tourneyFor({ lg: 'cfb', note: R2 })?.id, 'd3');
  assert.equal(tourneyFor({ lg: 'cfb', note: 'Division II Championship - Second Round' })?.id, 'd2');
});

test('rounds link up, byes are marked, and pairs sit next to the game they feed', () => {
  const games = [
    gm('r1a', R1, 'a', 'b', 10, 20), gm('r1b', R1, 'c', 'd', 30, 7),
    gm('r2a', R2, 'b', 'x', 14, 21, '2026-11-28T18:00Z'), gm('r2b', R2, 'c', 'y', 3, 9, '2026-11-28T17:00Z'),
    gm('r3a', R3, 'y', 'x', null, null, '2026-12-05T18:00Z'),
    gm('r1b', R1, 'c', 'd', 30, 7), // duplicate from a second week read
  ];
  const b = buildBracket(tourneyById('d3'), games);
  assert.deepEqual(b.rounds.map((r) => r.games.length), [2, 2, 1, 0, 0, 0]);
  assert.equal(b.rounds[b.current].name, 'Third Round');
  // Third round: y (away) came from r2b, x (home) from r2a, so the second round lists r2b first.
  assert.deepEqual(b.rounds[1].games.map((g) => g.id), ['r2b', 'r2a']);
  assert.deepEqual(b.rounds[0].games.map((g) => g.id), ['r1b', 'r1a']);
  const r2a = b.rounds[1].games.find((g) => g.id === 'r2a');
  assert.equal(r2a.from.away, 'r1a');
  assert.equal(r2a.bye.home, true);
  assert.equal(nextLine(b, r2a), 'Next: vs Y');
  assert.equal(nextLine(b, b.rounds[0].games.find((g) => g.id === 'r1a')), '', 'nothing once the next game is played');
  assert.deepEqual([...pathOf(b, 'b')].sort(), ['r1a', 'r2a']);
  assert.equal(b.teams.find((x) => x.team.id === 'b').out, true);
  assert.equal(b.teams.find((x) => x.team.id === 'x').out, false);
});

test('TBD teams are not linked across rounds', () => {
  const tbd = { id: '-2', abbr: 'TBA', name: 'TBA' };
  const games = [gm('q1', 'FCS Championship - Quarterfinals', 'p', 'q', null, null), { ...gm('s1', 'FCS Championship - Semifinals', 'p', 'q'), away: tbd, home: tbd }];
  const b = buildBracket(tourneyById('fcs'), games);
  const s1 = b.rounds[3].games[0];
  assert.deepEqual(s1.from, { away: null, home: null });
});

test('a reseeded round pulls the rounds before it into its own pairs', () => {
  const QF = 'Division II Championship - Quarterfinals', SF = 'Division II Championship - Semifinals';
  const games = [
    gm('q1', QF, 'a', 'b', 1, 2), gm('q2', QF, 'c', 'd', 2, 1), gm('q3', QF, 'e', 'f', 1, 2), gm('q4', QF, 'g', 'h', 2, 1),
    gm('s1', SF, 'c', 'b', null, null, '2026-12-12T17:00Z'), gm('s2', SF, 'g', 'f', null, null, '2026-12-12T20:00Z'), // 1 v 2 and 3 v 4 were not paired
  ];
  const b = buildBracket(tourneyById('d2'), games);
  assert.deepEqual(b.rounds[2].games.map((g) => g.id), ['q2', 'q1', 'q4', 'q3']);
  assert.deepEqual(tourneyById('d2').reseed, [3]);
});

test('the one open TBD slot takes the one game going nowhere', () => {
  const tbd = { id: '-2', abbr: 'TBD', name: 'TBD' };
  const R1F = 'FCS Championship - First Round', R2F = 'FCS Championship - Second Round';
  const games = [
    gm('a1', R1F, 'a', 'b', 10, 20), gm('a2', R1F, 'c', 'd', 7, 3), gm('a3', R1F, 'e', 'f', 7, 14),
    gm('b1', R2F, 'b', 'x', null, null), gm('b2', R2F, 'c', 'y', null, null), { ...gm('b3', R2F, 'z', 'w', null, null), away: tbd },
  ];
  const b = buildBracket(tourneyById('fcs'), games);
  const b3 = b.rounds[1].games.find((g) => g.id === 'b3');
  assert.equal(b3.from.away, 'a3');
  assert.deepEqual(b.rounds[0].games.find((g) => g.id === 'a3').next, { id: 'b3', side: 'away' });
});

test('2026 CFP: each bye seed is fed by its first-round game before it is played, quarterfinals in bracket order', () => {
  const tbd = { id: '-2', abbr: 'TBD', name: 'TBD', score: '' };
  const F = 'College Football Playoff First Round Game', Q = 'College Football Playoff Quarterfinal at the ';
  const games = [
    gm('f1', F, 'iu', 'byu', null, null, '2026-12-19T01:00Z'), gm('f2', F, 'iowa', 'tenn', null, null, '2026-12-19T17:00Z'),
    gm('f3', F, 'bois', 'tex', null, null, '2026-12-19T20:30Z'), gm('f4', F, 'ttu', 'mia', null, null, '2026-12-20T00:30Z'),
    { ...gm('q1', Q + 'Fiesta Bowl', 'x', 'utah', null, null, '2026-12-31T00:30Z'), away: tbd },
    { ...gm('q2', Q + 'Cotton Bowl', 'x', 'nd', null, null, '2027-01-01T17:00Z'), away: tbd },
    { ...gm('q3', Q + 'Peach Bowl', 'x', 'uga', null, null, '2027-01-01T21:00Z'), away: tbd },
    { ...gm('q4', Q + 'Rose Bowl', 'x', 'wake', null, null, '2027-01-02T01:00Z'), away: tbd },
  ];
  const b = buildBracket(tourneyById('cfp'), games);
  assert.deepEqual(b.rounds[1].games.map((g) => g.away.abbr), ['UGA', 'WAKE', 'UTAH', 'ND']);
  assert.deepEqual(b.rounds[1].games.map((g) => g.away.seed), [1, 4, 2, 3]);
  assert.deepEqual(b.rounds[0].games.map((g) => g.id), ['f1', 'f3', 'f4', 'f2']);
  assert.deepEqual(b.rounds[0].games.map((g) => [g.away.abbr, g.home.abbr]), [['BYU', 'IU'], ['TEX', 'BOIS'], ['MIA', 'TTU'], ['TENN', 'IOWA']]);
  assert.deepEqual(b.rounds[0].games.map((g) => g.next.id), ['q3', 'q4', 'q1', 'q2']);
});
