// Red zone trips from one game's drives, for both teams: a trip is a drive with a snap inside the opponent's 20, and its
// points are the score change over the drive. Shared by the app (one team, worked out on the phone) and the worker (every
// FBS team, worked out in the background for the league ranks).
// Returns { [teamId]: { trips, td, pts } } for the offense, or null when the game has no drives.
export function tallyDrives(summary) {
  const drives = summary?.drives?.previous || [];
  const cs = summary?.header?.competitions?.[0]?.competitors || [];
  const side = Object.fromEntries(cs.map((c) => [String(c.team?.id ?? c.id), c.homeAway]));
  if (!drives.length || Object.keys(side).length < 2) return null;
  const out = Object.fromEntries(Object.keys(side).map((t) => [t, { trips: 0, td: 0, pts: 0 }]));
  let a = 0, h = 0;
  for (const dr of drives) {
    const plays = dr.plays || [];
    const tid = String(dr.team?.id ?? '');
    const ha = side[tid];
    const last = [...plays].reverse().find((q) => Number.isFinite(Number(q.awayScore)) && Number.isFinite(Number(q.homeScore)));
    const na = last ? Number(last.awayScore) : a, nh = last ? Number(last.homeScore) : h;
    const pts = ha ? Math.max(0, ha === 'away' ? na - a : nh - h) : 0;
    a = Math.max(a, na); h = Math.max(h, nh);
    if (!ha) continue;
    const inside = plays.some((q) => { const y = Number(q.start?.yardsToEndzone); return !/kickoff|punt|extra point|two-point|timeout|end of/i.test(q.type?.text || '') && y > 0 && y <= 20; });
    if (!inside) continue;
    const box = out[tid];
    box.trips++; if (pts >= 6) box.td++; box.pts += pts;
  }
  return out;
}
