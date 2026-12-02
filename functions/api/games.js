// Cloudflare Pages Function, token protected (GAMES_TOKEN secret):
//   GET /api/games?token=...            -> { count, keys }
//   GET /api/games?token=...&export=1   -> all records as JSON lines
//   GET /api/games?token=...&key=<key>  -> one record
//   GET /api/games?token=...&html=1     -> readable table, newest first
export async function onRequestGet({ request, env }) {
  const url = new URL(request.url);
  const token = env.GAMES_TOKEN;
  if (!token || url.searchParams.get('token') !== token) return new Response('forbidden', { status: 403 });
  const key = url.searchParams.get('key');
  if (key) {
    const rec = await env.GAMES.get(key, 'json');
    return rec ? Response.json(rec) : new Response('not found', { status: 404 });
  }
  const keys = [];
  let cursor;
  do {
    const page = await env.GAMES.list({ cursor, limit: 1000 });
    for (const k of page.keys) keys.push(k.name);
    cursor = page.list_complete ? undefined : page.cursor;
  } while (cursor);
  keys.sort();
  if (url.searchParams.get('html')) {
    // simple table for reading the collected games in a browser (newest first)
    const esc = x => String(x ?? '').replace(/[&<>"]/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[ch]));
    const rows = [];
    // groups are kept per category and ordered by how recently they last played,
    // because records are walked newest first
    const tally = new Map();   // cat|label -> { cat, label, games, human, ai, draws, order }
    let ord = 0;
    // Mechanism counters (record v2, js/stats.js): one accumulator per arm and seat.
    // These are what the arms are meant to move, and unlike the point margin they
    // separate in tens of games rather than thousands.
    const mech = new Map();    // arm|seat -> { arm, who, games, order, sum, sq, monC, monF }
    let mord = 0;
    const MECH = [
      ['claims', 'Claims (non-farm)', 2, 'meeples placed on cities, roads and monasteries'],
      ['cityClaims', 'City claims', 2, 'the census count: AI 5.98 a game against the person’s 8.07'],
      ['emptyHandCity', 'Empty hand, city slot', 2, 'turns the side placed a tile that offered a city slot with no meeple in hand — census AI 2.05, person 0.62'],
      ['stuckNonFarm', 'Stuck (non-farm)', 2, 'meeples on cities, roads and monasteries that never came home'],
      ['cities', 'Cities completed', 2, 'cities completed in play with a meeple of this side on them, contested or not'],
    ];
    const addMech = (arm, r) => {
      for (const who of ['ai', 'human']) {
        const st = r.stats[who];
        if (!st) continue;
        const kk = arm + '|' + who;
        let t = mech.get(kk);
        if (!t) { t = { arm, who, games: 0, order: mord++, sum: {}, sq: {}, monC: 0, monF: 0 }; mech.set(kk, t); }
        t.games++;
        for (const [f] of MECH) {
          const v = f === 'cities' ? (st.citiesUnc || 0) + (st.citiesShared || 0) : (st[f] || 0);
          t.sum[f] = (t.sum[f] || 0) + v; t.sq[f] = (t.sq[f] || 0) + v * v;
        }
        t.monC += +st.monClaimed || 0; t.monF += +st.monFinished || 0;   // numbers only: records are posted by anyone
      }
    };
    const bump = (cat, label, res, sortKey, margin) => {
      const key = cat + '|' + label;
      let t = tally.get(key);
      if (!t) { t = { cat, label, games: 0, human: 0, ai: 0, draws: 0, order: ord++, sortKey: sortKey || '', sum: 0, sq: 0 }; tally.set(key, t); }
      t.games++; t[res]++;
      if (typeof margin === 'number') { t.sum += margin; t.sq += margin * margin; }
    };
    // ---- Search telemetry (records from 2026-10-11, js/ui.js searchEntry). Each
    // Master/Neural AI move carries `search`: the clock it ran at (mode), the
    // budget it got (bud, and cut when the budget was cut for a tile with 8 or
    // fewer placements), wall-clock ms, pool size (cands), the Monte-Carlo
    // search's completed rounds, or eg 1 when the endgame solver decided it, and
    // bg 1 when the tab was hidden (throttled timers, so not counted). Each record
    // carries `device`: os, mobile, browser, cores, mem and bench, the rollouts its
    // engine completed in 200 ms from a fixed position. The tables show where real
    // players' searches sit on the rounds curve, whose knee is about 300 rounds.
    const ALL_DEV = 'all devices';
    const devClass = d => (d && d.os ? `${d.mobile ? 'mobile' : 'desktop'} ${d.os}` : 'unknown device');
    const teleGroups = new Map();   // label|device -> { label, dev, recs, moves, rounds, full, ms, eg, egDone, bg, order }
    let tord = 0;
    const benchRecs = [];           // { bench, dev, cores, full: { mode: [rounds of full-budget moves] } }
    const teleOf = new Map();       // record key -> { med, bench } for the per-record table
    const addTele = (r, key) => {
      if (!Array.isArray(r.moves)) return;
      const dev = devClass(r.device);
      const seen = new Set(), fullByMode = {}, mine = [];
      for (const m of r.moves) {
        const s = m && m.search;
        if (!s || typeof s !== 'object' || !s.mode || !Number.isFinite(s.bud)) continue;   // bud: Master/Neural moves only
        const label = `${r.arm || 'no arm'} at ${s.mode}${r.difficulty === 'neural' ? ' (neural)' : ''}`;
        const mc = Number.isFinite(s.rounds), solver = s.eg === 1;
        if (mc && !s.bg) mine.push(s.rounds);
        if (mc && !s.bg && !s.cut) (fullByMode[s.mode] = fullByMode[s.mode] || []).push(s.rounds);
        for (const d of [ALL_DEV, dev]) {
          const kk = label + '|' + d;
          let t = teleGroups.get(kk);
          if (!t) { t = { label, dev: d, recs: 0, moves: 0, rounds: [], full: [], ms: [], eg: 0, egDone: 0, bg: 0, order: tord++ }; teleGroups.set(kk, t); }
          if (!seen.has(kk)) { seen.add(kk); t.recs++; }
          t.moves++;
          if (s.bg) { t.bg++; continue; }
          if (mc) { t.rounds.push(s.rounds); if (!s.cut) t.full.push(s.rounds); }
          if ((mc || solver) && Number.isFinite(s.ms)) t.ms.push(s.ms);
          if (solver) { t.eg++; if (Array.isArray(s.egw)) t.egDone++; }
        }
      }
      const bench = r.device && Number.isFinite(r.device.bench) ? r.device.bench : null;
      if (bench !== null) benchRecs.push({ bench, dev, cores: r.device.cores, full: fullByMode });
      if (mine.length || bench !== null) teleOf.set(key, { med: mine.length ? quant(mine, 0.5) : null, bench });
    };
    // the p-quantile, linear between order statistics (median = p 0.5, p10 = p 0.1)
    function quant(xs, p) {
      if (!xs.length) return null;
      const a = [...xs].sort((x, y) => x - y), pos = (a.length - 1) * p, lo = Math.floor(pos), hi = Math.ceil(pos);
      return a[lo] + (a[hi] - a[lo]) * (pos - lo);
    }
    // The paired rematch (records from 2026-10-11): every game names its deck and
    // pair; the rematch deals the same deck with the seats swapped as game 2 under
    // the same pair id. One slot per pair id and game number, newest record wins.
    const pairSlots = new Map();   // pairId -> { 1: entry, 2: entry }
    let decked = 0;
    for (const k of [...keys].reverse()) {
      const r = await env.GAMES.get(k, 'json');
      if (!r) continue;
      const seats = Array.isArray(r.ais) ? r.ais.map(a => (a ? 'AI' : 'human')) : [];
      const hs = typeof r.humanSeat === 'number' ? r.humanSeat : seats.indexOf('human');
      const sc = Array.isArray(r.scores) ? r.scores : [];
      const human = hs >= 0 ? sc[hs] : null, ai = hs >= 0 ? sc[1 - hs] : null;
      const winner = sc.length === 2 ? (sc[0] === sc[1] ? 'draw' : (sc[0] > sc[1] ? seats[0] : seats[1]) || '') : '';
      if (seats.filter(x => x === 'human').length === 1 && sc.length === 2) {
        const res = winner === 'draw' ? 'draws' : winner === 'human' ? 'human' : 'ai';
        const margin = ai - human;   // the AI's margin, so a positive number means the AI is ahead
        bump('all', 'all games', res, '', margin);
        bump('arm', r.arm || 'no arm', res, '', margin);
        bump('level', `${r.difficulty} / ${r.thinkTime}`, res, '', margin);
        if (r.rating) bump('rating', r.rating, res, '', margin);
        bump('build', `${r.build || '?'}${r.arm ? '  \u00b7  ' + r.arm : ''}`, res, r.build || '', margin);
        // the comparison that matters: one row per arm at each clock, so two arms dealt at random can be read side by side
        if (r.arm) bump('armclock', `${r.arm} at ${r.thinkTime}`, res, '', margin);
        if (r.stats) addMech(r.arm || 'no arm', r);
      }
      addTele(r, k);
      if (Number.isInteger(r.deckSeed)) decked++;
      if (r.pairId && (r.pairGame === 1 || r.pairGame === 2) && r.finished && (hs === 0 || hs === 1) && sc.length === 2) {
        let p = pairSlots.get(r.pairId);
        if (!p) { p = {}; pairSlots.set(r.pairId, p); }
        if (!p[r.pairGame]) p[r.pairGame] = { rec: r, key: k, human, ai, margin: ai - human };
      }
      rows.push(`<tr><td>${esc((r.saved_at || '').replace('T', ' ').slice(0, 16))}</td><td>${esc(r.difficulty)} / ${esc(r.thinkTime)}</td><td>${esc(seats.join(' vs '))}</td><td>${esc(human)} : ${esc(ai)}</td><td>${esc(winner)}</td><td>${Array.isArray(r.moves) ? r.moves.length : ''}</td><td>${esc(r.drawMode)}</td><td>${esc(r.build)}</td><td title="${esc(r.weights ? JSON.stringify(r.weights) : 'not recorded for this game')}">${esc(r.arm)}${r.weights ? '' : ' <span style="color:#b4432f">?</span>'}${r.resigned !== undefined ? ' <span title="the game was resigned, not played out">(resigned)</span>' : ''}</td><td>${esc(r.rating)}</td><td>${esc(r.country)}</td><td><a href="?token=${encodeURIComponent(url.searchParams.get('token'))}&key=${encodeURIComponent(k)}">json</a></td><td>${r.feel && r.feel.aiTurns ? Math.round(100 * r.feel.aiDry / r.feel.aiTurns) + '%' : ''}</td><td>${r.feel ? `${esc(r.feel.retTaken)} / ${esc(r.feel.retAvail)}` : ''}</td><td>${r.feel ? `${esc(r.feel.killTaken)} / ${esc(r.feel.killAvail)}` : ''}</td><td>${r.feel ? esc(r.feel.aiKilled) : ''}</td><td class=n>${(() => { const t = teleOf.get(k); return t ? `${t.med === null ? '-' : Math.round(t.med)} / ${t.bench === null ? '-' : t.bench}` : ''; })()}</td></tr>`);
    }
    // ---- paired games: each deck played from both seats; the AI's margin summed
    // over the two games, so the tile luck cancels. Mean +/- SE over pairs, by
    // self-rating and by arm; pairs where either game used help are set apart.
    const RATING_GROUPS = [['ge600', 'BGA 600+'], ['lt600', 'BGA under 600'], ['casual', 'New / casual'], ['unrated', 'Unrated']];
    const helpOf = x => ({ undos: x.undos || 0, hints: x.hints || 0, aiMoves: x.aiMoves || 0, chosenDraws: x.chosenDraws || 0 });
    const helpTotal = h => h.undos + h.hints + h.aiMoves + h.chosenDraws;
    const helpText = h => helpTotal(h) ? [['undos', 'undo'], ['hints', 'hint'], ['aiMoves', 'AI move'], ['chosenDraws', 'chosen tile']].filter(([f]) => h[f]).map(([f, l]) => `${h[f]} ${l}${h[f] > 1 ? 's' : ''}`).join(', ') : '-';
    const pairsDone = [];
    let pairsBad = 0;
    for (const [id, p] of pairSlots) {
      if (!p[1] || !p[2]) continue;
      const a = p[1], b = p[2];
      const sameDeck = !(Number.isInteger(a.rec.deckSeed) && Number.isInteger(b.rec.deckSeed)) || a.rec.deckSeed === b.rec.deckSeed;
      if (a.rec.humanSeat === b.rec.humanSeat || !sameDeck) { pairsBad++; continue; }
      const h1 = helpOf(a.rec), h2 = helpOf(b.rec);
      const rt = a.rec.rating || b.rec.rating;
      pairsDone.push({
        id, a, b, h1, h2, sum: a.margin + b.margin,
        assisted: helpTotal(h1) + helpTotal(h2) > 0,
        rating: rt === 'ge600' || rt === 'lt600' || rt === 'casual' ? rt : 'unrated',
        arm: (a.rec.arm || 'no arm') + (b.rec.arm && b.rec.arm !== a.rec.arm ? ' / ' + b.rec.arm : ''),
        resigned: a.rec.resigned !== undefined || b.rec.resigned !== undefined,
      });
    }
    const pairedBlock = () => {
      const tok = encodeURIComponent(url.searchParams.get('token'));
      const stat = list => {
        const n = list.length, s = list.reduce((t, d) => t + d.sum, 0), sq = list.reduce((t, d) => t + d.sum * d.sum, 0);
        const m = n ? s / n : 0, se = n > 1 ? Math.sqrt(Math.max(0, (sq - s * s / n) / (n - 1)) / n) : 0;
        return { n, m, se, ai: list.filter(d => d.sum > 0).length, you: list.filter(d => d.sum < 0).length, level: list.filter(d => d.sum === 0).length };
      };
      const fmt = (m, se, n) => `${m >= 0 ? '+' : ''}${m.toFixed(1)}${n > 1 ? ' &plusmn; ' + se.toFixed(1) : ''}`;
      const groups = list => {
        const out = [['All pairs', list]];
        for (const [k, lbl] of RATING_GROUPS) { const l = list.filter(d => d.rating === k); if (l.length) out.push(['Rating: ' + lbl, l]); }
        for (const arm of [...new Set(list.map(d => d.arm))]) out.push(['Arm: ' + arm, list.filter(d => d.arm === arm)]);
        return out;
      };
      const table = (title, list) => {
        if (!list.length) return `<div><h3>${title}</h3><p style="color:#555">None yet.</p></div>`;
        return `<div><h3>${title}</h3><table><tr><th>Group</th><th>Pairs</th><th>AI ahead</th><th>You ahead</th><th>Level</th><th title="the AI's score minus the person's, added over the two games of a pair; mean over pairs plus or minus one standard error">AI margin per pair</th><th title="the same divided by two, to set beside the per-game tables">per game</th></tr>${groups(list).map(([lbl, l]) => {
          const t = stat(l);
          return `<tr><td>${esc(lbl)}</td><td class=n>${t.n}</td><td class=n>${t.ai}</td><td class=n>${t.you}</td><td class=n>${t.level}</td><td class=n>${fmt(t.m, t.se, t.n)}</td><td class=n>${fmt(t.m / 2, t.se / 2, t.n)}</td></tr>`;
        }).join('')}</table></div>`;
      };
      const seatTxt = r => r.humanSeat === 0 ? 'you first' : 'AI first';
      const gameCell = e => `${seatTxt(e.rec)}: ${esc(e.human)} : ${esc(e.ai)}${e.rec.resigned !== undefined ? ' (resigned)' : ''} <a href="?token=${tok}&key=${encodeURIComponent(e.key)}">json</a>`;
      const list = pairsDone.map(d => `<tr${d.assisted ? ' style="color:#8a5a00"' : ''}><td>${esc((d.b.rec.saved_at || '').replace('T', ' ').slice(0, 16))}</td><td>${esc(d.arm)}</td><td>${esc(d.b.rec.difficulty)} / ${esc(d.b.rec.thinkTime)}</td><td>${esc(d.rating)}</td><td>${gameCell(d.a)}</td><td>${gameCell(d.b)}</td><td class=n>${d.sum >= 0 ? '+' : ''}${d.sum}</td><td>${d.assisted ? esc(helpText(d.h1)) + ' / ' + esc(helpText(d.h2)) : '-'}</td></tr>`).join('');
      const clean = pairsDone.filter(d => !d.assisted), helped = pairsDone.filter(d => d.assisted);
      const nResigned = pairsDone.filter(d => d.resigned).length;
      return `<h3 style="margin-top:6px">Paired games: same tiles, seats swapped (${pairsDone.length} complete pair${pairsDone.length === 1 ? '' : 's'})</h3>
<div class=cols>${table('Unassisted pairs', clean)}${table('Assisted pairs (listed separately)', helped)}</div>
<p style="max-width:70ch;color:#555">A pair is one deck played twice from the two seats: the second game comes from the Rematch button (or the new-game dialog's &ldquo;Replay the last deck, swap seats&rdquo;) and shares the first game's pair id and deck seed. The number is the AI&rsquo;s margin added over the two games, so the luck of the draw cancels; read a difference against about twice the larger &plusmn;. A pair is <b>assisted</b> when either game used an undo, a hint, the AI playing the person&rsquo;s move, or a hand-chosen tile; those are kept out of the first table. ${decked} recorded game${decked === 1 ? ' carries' : 's carry'} a deck seed.${nResigned ? ` ${nResigned} pair${nResigned === 1 ? ' includes' : 's include'} a resigned game, counted at the score when it was resigned, as in the tables above.` : ''}${pairsBad ? ` ${pairsBad} pair id${pairsBad === 1 ? '' : 's'} with mismatched seats or decks left out.` : ''}</p>
${pairsDone.length ? `<div class=scroll><table><tr><th>Saved (game 2, UTC)</th><th>Arm</th><th>Level / time</th><th>Rating</th><th>Game 1 (you : AI)</th><th>Game 2 (you : AI)</th><th>AI pair sum</th><th>Help (game 1 / game 2)</th></tr>${list}</table></div>` : ''}`;
    };
    const teleBlock = () => {
      const groups = [...teleGroups.values()];
      if (!groups.length) return '';
      const KNEE = 300;
      const r0 = x => (x === null ? '-' : String(Math.round(x)));
      // median / p10 of a list; timed clocks below the knee are marked
      const mp = (xs, mark) => {
        if (!xs.length) return '<td class=n>-</td>';
        const m = quant(xs, 0.5), p = quant(xs, 0.1);
        const low = v => (mark && v < KNEE ? ` style="color:#b4432f"` : '');
        return `<td class=n title="median / 10th percentile over ${xs.length} move${xs.length === 1 ? '' : 's'}"><span${low(m)}>${r0(m)}</span> / <span${low(p)}>${r0(p)}</span></td>`;
      };
      const labelOrd = new Map();
      for (const t of groups) if (!labelOrd.has(t.label)) labelOrd.set(t.label, t.order);
      groups.sort((a, b) => labelOrd.get(a.label) - labelOrd.get(b.label) || (a.dev === ALL_DEV ? -1 : b.dev === ALL_DEV ? 1 : b.moves - a.moves || a.order - b.order));
      const timed = label => !/ at fast( |$)/.test(label);
      const trow = t => `<tr${t.dev === ALL_DEV ? '' : ' style="color:#555"'}><td>${t.dev === ALL_DEV ? esc(t.label) : ''}</td><td>${esc(t.dev)}</td><td class=n>${t.recs}</td><td class=n>${t.moves}</td>${mp(t.rounds, timed(t.label))}${mp(t.full, timed(t.label))}${mp(t.ms, false)}<td class=n>${t.eg ? `${t.eg} (${t.egDone} complete)` : '-'}</td><td class=n>${t.bg || '-'}</td></tr>`;
      // the benchmark: by device class, and in buckets against the rounds those devices got
      const BUCKETS = [[0, 150], [150, 300], [300, 600], [600, 1200], [1200, Infinity]];
      const bucketName = ([lo, hi]) => (hi === Infinity ? `${lo} or more` : lo === 0 ? `under ${hi}` : `${lo}-${hi - 1}`);
      const MODES = ['fast', 's5', 's10', 's15', 's30'];
      const modesSeen = MODES.filter(md => benchRecs.some(b => b.full[md] && b.full[md].length));
      const MODE_NAME = { fast: 'instant', s5: '5 s', s10: '10 s', s15: '15 s', s30: '30 s' };
      const devs = [...new Set(benchRecs.map(b => b.dev))].sort();
      const benchByDev = devs.map(d => {
        const l = benchRecs.filter(b => b.dev === d), xs = l.map(b => b.bench), cores = l.map(b => b.cores).filter(Number.isFinite);
        return `<tr><td>${esc(d)}</td><td class=n>${l.length}</td><td class=n>${r0(quant(xs, 0.1))} / ${r0(quant(xs, 0.5))} / ${r0(quant(xs, 0.9))}</td><td class=n>${cores.length ? r0(quant(cores, 0.5)) : '-'}</td></tr>`;
      }).join('');
      const benchByBucket = BUCKETS.map(bk => {
        const l = benchRecs.filter(b => b.bench >= bk[0] && b.bench < bk[1]);
        if (!l.length) return '';
        return `<tr><td>${bucketName(bk)}</td><td class=n>${l.length}</td>${modesSeen.map(md => mp(l.flatMap(b => b.full[md] || []), md !== 'fast')).join('')}</tr>`;
      }).join('');
      return `<h3>Search telemetry: rounds per AI move, by version at clock and device (${groups.filter(t => t.dev === ALL_DEV).reduce((a, t) => a + t.moves, 0)} Master moves)</h3>
<div class=scroll><table><tr><th>Arm at clock</th><th>Device</th><th>Games</th><th>AI moves</th><th title="completed rounds (rollouts per candidate) of every Monte-Carlo move: median / 10th percentile">Rounds, all</th><th title="the same over the moves that got the clock's full budget (not cut for a tile with 8 or fewer placements)">Rounds, full budget</th><th title="wall-clock ms of the searched moves (Monte Carlo or solver): median / 10th percentile">ms</th><th title="moves decided by the endgame solver; complete = a full pass finished before the deadline">Solver moves</th><th title="moves made while the tab was hidden; the browser throttles them, so they are left out of the other columns">Hidden tab</th></tr>${groups.map(trow).join('')}</table></div>
${benchRecs.length ? `<div class=cols><div><h3>Engine benchmark by device (${benchRecs.length} record${benchRecs.length === 1 ? '' : 's'})</h3><table><tr><th>Device</th><th>Records</th><th title="rollouts the device's engine completed in 200 ms from a fixed position, 10th / 50th / 90th percentile over records">Bench p10 / median / p90</th><th>Cores (median)</th></tr>${benchByDev}</table></div>
<div><h3>Rounds by benchmark</h3><table><tr><th>Bench (rollouts in 200 ms)</th><th>Records</th>${modesSeen.map(md => `<th title="full-budget Monte-Carlo moves at this clock: median / 10th percentile of rounds">Rounds at ${MODE_NAME[md]}</th>`).join('')}</tr>${benchByBucket}</table></div></div>` : ''}
<p style="max-width:70ch;color:#555">Rounds are what the search on the player&rsquo;s own device completed in its budget. Each round is one rollout per candidate, and the pool is usually 16 at the timed clocks and 12 at instant. Instant stops at 120 rounds by design. At the timed clocks, values below ${KNEE} are <span style="color:#b4432f">red</span>: that is the knee of the rounds curve, where a disagreement with a 4,000-round search costs about 0.07 points a move (README 3715-3737). The plan&rsquo;s rule (IMPROVEMENT-PLAN item D) is this: if the 5 s median on real devices is below ${KNEE}, the engine speedups (item F) move up for the site&rsquo;s sake; if it is at ${KNEE} or above, speed is closed for the site too. For scale, the benchmark read 985 in Chrome on the owner&rsquo;s Apple M2 Max at page load, where the 5 s mode got 1,433 rounds on a full-budget move. Moves made in a hidden tab are counted but not used, because the browser slows their timers.</p>`;
    };
    const html = `<!doctype html><meta charset="utf-8"><title>Collected games</title>
<style>body{font:14px -apple-system,system-ui,sans-serif;margin:16px;color:#222}table{border-collapse:collapse;margin-bottom:14px}td,th{border:1px solid #ccc;padding:4px 8px;text-align:left}th{background:#eee}
.cols{display:flex;gap:18px;flex-wrap:wrap;align-items:flex-start}
.scroll{max-height:280px;overflow:auto;border:1px solid #ccc}
.scroll table{margin:0;border:0}.scroll th{position:sticky;top:0;box-shadow:0 1px 0 #ccc}
h3{font-size:13px;text-transform:uppercase;letter-spacing:.04em;color:#666;margin:0 0 6px}
td.n{text-align:right}</style>
<h2>${keys.length} collected games</h2>
${(() => {
  const groups = [...tally.values()];
  const pick = cat => groups.filter(g => g.cat === cat).sort((a, b) => a.order - b.order);
  // mean AI margin per game with its standard error: the number that compares two arms
  const marginCell = g => {
    if (!g.games) return '<td class=n>-</td>';
    const m = g.sum / g.games;
    const v = g.games > 1 ? Math.max(0, (g.sq - g.sum * g.sum / g.games) / (g.games - 1)) : 0;
    const se = g.games > 1 ? Math.sqrt(v / g.games) : 0;
    return `<td class=n title="the AI's average margin per game, plus or minus one standard error">${m >= 0 ? '+' : ''}${m.toFixed(1)}${g.games > 1 ? ' &plusmn; ' + se.toFixed(1) : ''}</td>`;
  };
  const row = g => `<tr><td>${esc(g.label)}</td><td class=n>${g.games}</td><td class=n>${g.human}</td><td class=n>${g.ai}</td><td class=n>${g.draws}</td>${marginCell(g)}</tr>`;
  const head = first => `<tr><th>${first}</th><th>Games</th><th>You</th><th>AI</th><th>Draw</th><th>AI margin</th></tr>`;
  const block = (title, cat, first) => { const g = pick(cat); return g.length ? `<div><h3>${title}</h3><table>${head(first)}${g.map(row).join('')}</table></div>` : ''; };
  // builds sort by their own timestamp, newest first; anything undated goes last
  const builds = pick('build').sort((a, b) => (/^\d/.test(b.sortKey) ? b.sortKey : '') .localeCompare(/^\d/.test(a.sortKey) ? a.sortKey : '') || a.order - b.order);

  // ---- mechanism counters: mean per game plus or minus one standard error,
  // the AI seat and the person's seat on adjacent rows for each arm
  const mechBlock = () => {
    const ts = [...mech.values()];
    if (!ts.length) return '';
    const armOrd = new Map();
    for (const t of ts) if (!armOrd.has(t.arm)) armOrd.set(t.arm, t.order);
    ts.sort((a, b) => armOrd.get(a.arm) - armOrd.get(b.arm) || (a.who === 'ai' ? -1 : 1));
    const cell = (t, f, title) => {
      const n = t.games;
      if (!n) return '<td class=n>-</td>';
      const s = t.sum[f] || 0, m = s / n;
      const v = n > 1 ? Math.max(0, ((t.sq[f] || 0) - s * s / n) / (n - 1)) : 0;
      const se = n > 1 ? Math.sqrt(v / n) : 0;
      return `<td class=n title="${esc(title)}">${m.toFixed(2)}${n > 1 ? ' &plusmn; ' + se.toFixed(2) : ''}</td>`;
    };
    // a rate over the monasteries claimed, not a mean over games, so it matches
    // the census's 38% / 58%; the error bar is binomial on that pool
    const monCell = t => {
      if (!t.monC) return '<td class=n>-</td>';
      const p = t.monF / t.monC, se = Math.sqrt(Math.max(0, p * (1 - p)) / t.monC);
      return `<td class=n title="${t.monF} of ${t.monC} claimed monasteries completed in play — census AI 38%, person 58%">${(100 * p).toFixed(0)}% &plusmn; ${(100 * se).toFixed(0)}</td>`;
    };
    const mrow = t => `<tr${t.who === 'human' ? ' style="color:#666"' : ''}><td>${esc(t.arm)}</td><td>${t.who === 'ai' ? 'AI' : 'you'}</td><td class=n>${t.games}</td>` +
      MECH.map(([f, , , title]) => cell(t, f, title)).join('') + monCell(t) + '</tr>';
    return `<h3>Mechanism counters by AI version (${ts.reduce((a, t) => a + (t.who === 'ai' ? t.games : 0), 0)} games carry them)</h3>
<table><tr><th>Arm</th><th>Seat</th><th>Games</th>${MECH.map(([, lbl, , title]) => `<th title="${esc(title)}">${lbl}</th>`).join('')}<th title="monasteries completed in play, over monasteries claimed">Monastery finish</th></tr>${ts.map(mrow).join('')}</table>
<p style="max-width:70ch;color:#555">These counters are the mechanism the arms are meant to move &mdash; the census targets are AI empty-hand-city 2.05 a game against the person&rsquo;s 0.62, city claims 5.98 against 8.07, and monastery finish 38% against 58% &mdash; and unlike the point margin, which needs thousands of games, they resolve in roughly 40 to 80. Each game contributes one number per row, so read a difference against about twice the larger &plusmn;. Only games recorded by a build that computes them appear here.</p>`;
  };

  return `<div class=cols>${block('Overall', 'all', 'Record (you vs AI)')}${block('By AI version', 'arm', 'Arm')}${block('Version by clock (the live comparison)', 'armclock', 'Arm at clock')}${block('By level', 'level', 'Level / time')}${block('By self-rating', 'rating', 'Rating')}</div>
<p style="max-width:70ch;color:#555">Since 13 September each game with no version pinned in the address is dealt <b>cal2</b> or <b>bank</b> at random. Read them side by side in the version-by-clock table: the AI margin is what to compare, and a difference smaller than about twice the larger &plusmn; is not yet a result. With a per-game spread near 25 points, telling a 5-point difference apart needs roughly 100 games on each.</p>
${pairedBlock()}
${mechBlock()}
${teleBlock()}
<h3>By build, newest first (${builds.length})</h3><div class=scroll><table>${head('Build &middot; arm')}${builds.map(row).join('')}</table></div>`;
})()}
<p>Scores below are human : AI. Hover the <b>Arm</b> cell to see the exact weights that AI used; a red question mark means the game predates weight recording, so the arm name is the only clue. <a href="?token=${encodeURIComponent(url.searchParams.get('token'))}&export=1">Download all (JSON lines)</a></p>
<table><tr><th>Saved (UTC)</th><th>Level / time</th><th>Seats</th><th>Score</th><th>Winner</th><th>Moves</th><th>Draws</th><th>Build</th><th>Arm</th><th>Rating</th><th>Country</th><th></th><th>AI empty-hand turns</th><th>Returns taken / possible</th><th>Kills taken / possible</th><th>AI features killed</th><th title="median rounds of the AI's Monte-Carlo moves in this game / the device's engine benchmark (rollouts in 200 ms)">Rounds / bench</th></tr>${rows.join('')}</table>`;
    return new Response(html, { headers: { 'content-type': 'text/html; charset=utf-8' } });
  }
  if (!url.searchParams.get('export')) return Response.json({ count: keys.length, keys });
  const lines = [];
  for (const k of keys) {
    const rec = await env.GAMES.get(k, 'json');
    if (rec) lines.push(JSON.stringify({ key: k, ...rec }));
  }
  return new Response(lines.join('\n') + '\n', { headers: { 'content-type': 'application/x-ndjson' } });
}
