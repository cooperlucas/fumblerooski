import test from 'node:test';
import assert from 'node:assert/strict';
import { normBouts } from '../src/data/espn.js';

const bout = (id, order1, order2, extra = {}) => ({
  id, date: '2026-12-05T18:00Z', type: { text: 'Middleweight' }, format: { regulation: { periods: 3 } },
  competitors: [
    { id: 'a' + id, order: 1, winner: !!extra.aWins, athlete: { displayName: 'Anvar Daniyal', shortName: 'A. Daniyal' }, records: [{ name: 'overall', summary: '15-1-0' }] },
    { id: 'b' + id, order: 2, winner: !!extra.bWins, athlete: { displayName: 'Robert Bryczek', shortName: 'R. Bryczek' }, records: [{ name: 'overall', summary: '18-9-0' }] },
  ],
  status: { period: extra.period || 0, displayClock: extra.clock || '-', type: { state: extra.state || 'pre', name: 'x', shortDetail: '12/5 - 1:00 PM' } },
  details: (extra.details || []).map((text) => ({ type: { text } })),
});

test('a card flips so the main event comes first, with the fighters as the sides', () => {
  const ev = { id: '9', name: 'UFC Fight Night', shortName: 'UFC FN', competitions: [bout('1'), bout('2'), bout('3')] };
  const g = normBouts(ev, 'ufc');
  assert.deepEqual(g.map((x) => x.fight.boutId), ['3', '2', '1']);
  assert.equal(g[0].note, 'Main Event · Middleweight');
  assert.equal(g[1].note, 'Co-Main · Middleweight');
  assert.equal(g[0].away.record, '15-1-0');
  assert.equal(g[0].away.abbr, 'DANI');
});

test('a finished bout reads its method from the feed (Kotko is KO/TKO) and marks the winner', () => {
  const ev = { id: '9', competitions: [bout('1', 1, 2, { state: 'post', bWins: true, period: 2, clock: '4:03', details: ['Unofficial Winner Kotko', 'Results'] })] };
  const [g] = normBouts(ev, 'ufc');
  assert.equal(g.state, 'final');
  assert.equal(g.fight.method, 'KO/TKO');
  assert.equal(g.statusText, 'Final');
  assert.equal(g.fight.how, 'KO/TKO R2');
  assert.equal(g.home.score, 'W');
  assert.equal(g.away.score, '');
});

test('a decision has no round in the row', () => {
  const ev = { id: '9', competitions: [bout('1', 1, 2, { state: 'post', aWins: true, period: 3, clock: '5:00', details: ['Unofficial Winner Decision'] })] };
  assert.equal(normBouts(ev, 'ufc')[0].fight.how, 'Decision');
});

test('ESPN country codes become emoji flags', async () => {
  const { flagEmoji } = await import('../src/data/espn.js');
  assert.equal(flagEmoji('BRA'), '🇧🇷');
  assert.equal(flagEmoji('chi'), '🇨🇱');
  assert.equal(flagEmoji('XYZ'), '');
});
