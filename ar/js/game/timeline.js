// Turns chart events into per-lane performer instructions.

/**
 * Which lane an event target string means. Psych uses different numbering
 * for different events, so the caller says which scheme applies.
 * @param {string|number} v
 * @param {'play'|'change'} scheme  play: 0/dad, 1/bf, 2/gf; change: 0/bf, 1/dad, 2/gf
 */
export function targetLane(v, scheme, lanes) {
  const s = String(v ?? '').toLowerCase().trim();
  if (lanes.some((l) => l.id === s)) return s;
  if (['bf', 'boyfriend', 'player', 'player1'].includes(s)) return 'player';
  if (['gf', 'girlfriend', 'player3', 'spectator'].includes(s)) return 'gf';
  if (['dad', 'opponent', 'player2'].includes(s)) return 'opponent';
  const n = Math.round(parseFloat(s));
  if (scheme === 'change') return n === 2 ? 'gf' : n === 1 ? 'opponent' : 'player';
  return n === 1 ? 'player' : n === 2 ? 'gf' : 'opponent';
}

/**
 * @param {import('../mods/model.js').Chart} chart
 * @returns {{ specials: Map<string, object[]>, changes: {t:number,lane:string,name:string}[] }}
 */
export function buildSpecials(chart) {
  const specials = new Map(chart.lanes.map((l) => [l.id, []]));
  const push = (lane, ev) => { if (specials.has(lane)) specials.get(lane).push(ev); };
  const changes = [];
  for (const e of chart.events) {
    const name = String(e.name || '').trim();
    switch (name) {
      case 'Hey!': {
        const s = String(e.v1 ?? '').toLowerCase().trim();
        const who = ['bf', 'boyfriend', '0'].includes(s) ? 0 : ['gf', 'girlfriend', '1'].includes(s) ? 1 : 2;
        let dur = parseFloat(e.v2);
        if (!(dur > 0)) dur = 0.6;
        if (who !== 0) push('gf', { t: e.t, kind: 'hey', duration: dur * 1000 });
        if (who !== 1) push('player', { t: e.t, kind: 'hey', duration: dur * 1000 });
        break;
      }
      case 'Play Animation': {
        const lane = targetLane(e.v2, 'play', chart.lanes);
        if (e.v1) push(lane, { t: e.t, kind: 'play', anim: String(e.v1) });
        break;
      }
      case 'Alt Idle Animation': {
        const lane = targetLane(e.v1, 'play', chart.lanes);
        push(lane, { t: e.t, kind: 'idleSuffix', suffix: String(e.v2 ?? '') });
        break;
      }
      case 'Set GF Speed':
        push('gf', { t: e.t, kind: 'gfSpeed', speed: parseFloat(e.v1) || 1 });
        break;
      case 'Change Character': {
        const lane = targetLane(e.v1, 'change', chart.lanes);
        const who = String(e.v2 ?? '').trim();
        if (who) changes.push({ t: e.t, lane, name: who });
        break;
      }
      case 'SetCharacter': // some V-Slice mods
      default:
    }
  }
  changes.sort((a, b) => a.t - b.t);
  return { specials, changes };
}

/** Last note time of the chart (for songs without audio length). */
export function chartEnd(chart) {
  let end = 0;
  for (const l of chart.lanes) for (const n of l.notes) end = Math.max(end, n.t + n.len);
  return end;
}
