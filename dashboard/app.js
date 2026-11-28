'use strict';
/*
 * LaunchScope's dashboard. On load it refits the published model from the snapshot
 * extract in data.js using model.js and checks the refit against the shipped board.
 * Term-test evidence is the build's, printed from data.js. No network.
 */
const M = window.LS_MODEL;
const data = window.LS_DATA;
const app = document.getElementById('app');
const facts = M.factsFromData(data);
const growth = M.growthScale(facts);
const valueModel = M.fitValueModel(facts, growth, data.model.value);
const oddsModel = M.fitOddsModel(facts, growth, data.model.odds);
const baseBoard = M.buildBoard(facts, valueModel, oddsModel, growth, M.DEFAULT_SCENARIO);
const factsBySlug = new Map(facts.map((f) => [f.protocol.slug, f]));
const rowBySlug = new Map(baseBoard.rows.map((r) => [r.slug, r]));
const { groups: ledgerGroups, badge: badgeOf } = M.ledgerOf(facts, data.meta.floor_usd);
for (const row of baseBoard.rows) row.badge = badgeOf.get(row.slug) ?? row.badge;
const watchTotal = data.protocols.filter((t) => t[9]).length;
const shippedRows = data.board;
const integrity = { rows: false, order: false, rising: false, totals: false, watch: 0, checksum: false };
{
  const mine = baseBoard.rows;
  integrity.rows = mine.length === shippedRows.length;
  integrity.order = mine.every((r, i) => shippedRows[i] && shippedRows[i][0] === r.slug && shippedRows[i][1] === r.rank);
  integrity.rising = mine.every((r, i) => i === 0 || r.implied_value_usd <= mine[i - 1].implied_value_usd);
  integrity.totals = mine.reduce((s, r) => s + r.implied_value_usd, 0) === shippedRows.reduce((s, t) => s + t[2], 0)
    && mine.every((r, i) => shippedRows[i][2] === r.implied_value_usd);
  integrity.watch = mine.filter((r) => factsBySlug.get(r.slug).watchlist).length;
  integrity.checksum = M.modelChecksum(valueModel, oddsModel) === data.meta.checksum;
}
const state = { scenario: { ...M.DEFAULT_SCENARIO }, category: 'ALL', verdict: 'ALL', sort: 'rank' };

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
function fmt$(n) {
  if (n === null || n === undefined || Number.isNaN(n)) return '—';
  const a = Math.abs(n);
  if (a >= 1e9) return `$${(n / 1e9).toFixed(2)}B`;
  if (a >= 1e6) return `$${(n / 1e6).toFixed(1)}M`;
  if (a >= 1e3) return `$${(n / 1e3).toFixed(1)}K`;
  return n >= 100 ? `$${Math.round(n)}` : `$${n.toFixed(2)}`;
}
const fmtPct = (x, d = 0) => (x === null || x === undefined ? '—' : `${(x * 100).toFixed(d)}%`);
const fmtSigned = (n) => (n === null || n === undefined ? '—' : `${n > 0 ? '+' : ''}${n.toFixed(1)}%`);
const fmtAge = (days) => (days === null ? 'undated' : days >= 365 ? `${(days / 365.25).toFixed(1)} yr` : `${Math.round(days / 30.4)} mo`);
const money2 = (n) => (n >= 100 ? `$${Math.round(n).toLocaleString('en-US')}` : `$${n.toFixed(2)}`);
const signed$ = (n) => `${n >= 0 ? '+' : '−'}${fmt$(Math.abs(n))}`;
const liveRows = () => baseBoard.rows.map((r) => ({ row: r, plan: M.farmPlan(factsBySlug.get(r.slug), r.implied_value_usd, state.scenario) }));

function header(active) {
  const tabs = [['board', 'Launch board'], ['trading', 'Already trading']]
    .map(([v, l]) => `<button data-nav="${v}" class="${active === v ? 'on' : ''}">${l}</button>`).join('');
  return `<div class="topbar"><div><div class="wordmark">LAUNCH<b>SCOPE</b></div>
    <div class="tagline">Token launch radar — pre-token protocols priced by a model fitted on the ones that already launched.</div></div>
    <div class="stamp">snapshot ${esc(data.meta.as_of)} · ${esc(data.meta.source)}<br>model ${esc(data.meta.model_version)} · checksum ${esc(data.meta.checksum)}</div></div>
  <div class="tabs">${tabs}</div>`;
}
const footer = () => `<div class="foot">LaunchScope fits its model in this page from a sealed snapshot. “Records no token” describes the snapshot, not a promise; the odds are the peers’ record, not a forecast; not financial advice.</div>`;

function kpiHtml(live) {
  const c = { FARM: 0, MARGINAL: 0, SKIP: 0 };
  for (const { plan } of live) c[plan.verdict.verdict]++;
  const best = live.filter((x) => x.plan.verdict.verdict === 'FARM').sort((a, b) => b.plan.verdict.net_per_hour - a.plan.verdict.net_per_hour)[0];
  const total = baseBoard.rows.reduce((s, r) => s + r.implied_value_usd, 0);
  const tile = (lab, val, sub) => `<div class="kpi"><div class="lab">${lab}</div><div class="val">${val}</div><div class="sub">${sub}</div></div>`;
  return `<div class="kpis">${tile('Protocols scanned', data.meta.protocol_count, 'all accounted for below')}
    ${tile('Pre-token &amp; ranked', baseBoard.rows.length, `watchlist ${integrity.watch} of ${watchTotal} on the board`)}
    ${tile('Implied value on board', fmt$(total), 'launch value × odds, summed')}
    ${tile('Worth farming', `<em>${c.FARM}</em> of ${baseBoard.rows.length}`, best ? `best ${esc(best.row.name)} +${money2(best.plan.verdict.net_per_hour)}/h` : 'none clears the wage bar')}
  </div>`;
}

function workedExampleHtml() {
  const top = baseBoard.rows[0];
  const f = factsBySlug.get(top.slug);
  let acc = 1;
  const running = M.launchValueParts(valueModel, growth, f).map((p) => { acc *= p.factor; return `${esc(p.label)} ${fmt$(acc)}`; });
  const odds = M.launchOdds(oddsModel, growth, f);
  return `<div class="panel"><h2>How a row is priced — <b>impliedValue()</b> = launchValue() × launchOdds()</h2>
    <div class="formula">impliedValue(${esc(top.name)}) = ${running.join(' → ')} → launchValue ${fmt$(top.launch_value_usd)} × launchOdds ${fmtPct(odds, 1)} = <b>${fmt$(top.implied_value_usd)}</b></div>
    <div class="small mut">Fitted on the ${valueModel.poolSize} priced tokens: ln(cap) = ${valueModel.beta[0].toFixed(3)} + ${valueModel.beta[1].toFixed(3)} ± ${valueModel.betaSe[1].toFixed(3)} · ln(TVL); at $100M of TVL the curve fits ${fmt$(Math.exp(valueModel.beta[0]))} before the category offset. Every other term had to earn its place in two held-out tests — the evidence below shows the failures too. Ranges are the held-out miss at P25–P75 / P10–P90.</div></div>`;
}

const LEDGER_COLORS = { 'ranked-watchlist': '#ffb02e', 'ranked-off-list': '#3ef2b6', 'ranked-early': '#2a9d8f', 'token-priced': '#4c7dd9', 'token-no-cap': '#5b7189', 'out-bridge': '#8a6fd6', 'out-liquid-staking': '#c65d8f', 'out-exchange': '#a35d3f', 'out-wrapped': '#7d8590', 'out-versioned': '#5f6b7a' };
function ledgerHtml() {
  const total = ledgerGroups.reduce((s, g) => s + g.count, 0);
  const n = (k) => ledgerGroups.find((g) => g.key === k)?.count ?? 0;
  const ranked = n('ranked-watchlist') + n('ranked-off-list') + n('ranked-early');
  const out = ledgerGroups.filter((g) => g.key.startsWith('out-')).reduce((s, g) => s + g.count, 0);
  const bar = ledgerGroups.map((g) => `<i style="background:${LEDGER_COLORS[g.key]};width:${(g.count / total) * 100}%"></i>`).join('');
  const legend = ledgerGroups.map((g) => `<span><i style="background:${LEDGER_COLORS[g.key]}"></i><a href="#/ledger/${g.key}">${esc(g.label)}</a> · <span class="num">${g.count}</span></span>`).join('');
  const ok = (b) => (b ? '' : ' class="bad"');
  return `<div class="panel"><h2>Every protocol accounted for — <b>ledgerOf()</b> · and this page recomputed the board</h2>
    <div class="eq">${total} = ${ranked} ranked + ${n('token-priced')} trading (priced) + ${n('token-no-cap')} records a token, no cap + ${out} set aside by the house rules</div>
    <div class="ledgerbar">${bar}</div><div class="legend">${legend}</div>
    <div class="checks" style="margin-top:10px">
      <span${ok(integrity.rows)}>rows recomputed ${baseBoard.rows.length} of ${shippedRows.length}</span>
      <span${ok(integrity.order)}>ranks in order</span>
      <span${ok(integrity.rising)}>values never rise</span>
      <span${ok(integrity.totals)}>every implied matches</span>
      <span${ok(integrity.watch === watchTotal)}>watchlist ${integrity.watch} of ${watchTotal}</span>
      <span${ok(integrity.checksum)}>checksum = build’s ${esc(data.meta.checksum)}</span>
      <span${ok(data.meta.names_in_code === 0)}>${data.meta.names_in_code} protocol names in the code (counted at build)</span>
      <span${ok(total === data.meta.protocol_count)}>ledger ${total} of ${data.meta.protocol_count}</span>
    </div>
    <div class="small mut" style="margin-top:6px">Set-asides follow the house’s rules: bridges, liquid staking, exchanges, wrapped/staked products and versioned names are priced in their groups but never ranked. The fits, board and plans were recomputed in your browser by model.js, the same code the build ran; the names count is the build’s scan of the shipped sources (chain names and four ordinary-English names excluded).</div></div>`;
}

function scatterHtml() {
  const W = 660, H = 300, PL = 58, PR = 10, PT = 12, PB = 34;
  const priced = facts.filter((f) => f.recordsToken && (f.protocol.mcap_usd ?? 0) > 0);
  const xs = facts.map((f) => Math.log(f.protocol.tvl_usd));
  const x0 = Math.min(...xs), x1 = Math.max(...xs);
  const y0 = Math.log(Math.min(...priced.map((f) => f.protocol.mcap_usd), 1e6));
  const y1 = Math.log(Math.max(...priced.map((f) => f.protocol.mcap_usd)));
  const X = (t) => PL + ((Math.log(t) - x0) / (x1 - x0)) * (W - PL - PR);
  const Y = (c) => PT + (1 - (Math.log(c) - y0) / (y1 - y0)) * (H - PT - PB);
  const curve = (t) => Math.exp(valueModel.beta[0]) * Math.pow(t / 1e8, valueModel.beta[1]);
  const line = (m) => {
    let d = '';
    for (let i = 0; i <= 24; i++) { const t = Math.exp(x0 + ((x1 - x0) * i) / 24); d += `${i ? 'L' : 'M'}${X(t).toFixed(1)},${Y(Math.max(Math.exp(y0), curve(t) * m)).toFixed(1)} `; }
    return d;
  };
  const grid = [1e6, 1e8, 1e10].filter((v) => v >= Math.exp(y0) && v <= Math.exp(y1))
    .map((v) => `<line x1="${PL}" y1="${Y(v)}" x2="${W - PR}" y2="${Y(v)}" stroke="#1b2a3f"/><text x="4" y="${Y(v) + 3}" fill="#5b7189" font-size="9">${v >= 1e9 ? `$${v / 1e9}B` : `$${v / 1e6}M`}</text>`).join('');
  const dotsP = priced.map((f) => `<circle cx="${X(f.protocol.tvl_usd)}" cy="${Y(f.protocol.mcap_usd)}" r="2.6" fill="#4c7dd9" opacity="0.75"></circle>`).join('');
  const dotsT = baseBoard.rows.map((r) => `<circle cx="${X(r.tvl_usd)}" cy="${Y(Math.max(Math.exp(y0), r.implied_value_usd))}" r="2" fill="#3ef2b6" opacity="0.8"></circle>`).join('');
  return `<div class="panel"><h2>The fit — implied value against TVL</h2>
    <svg viewBox="0 0 ${W} ${H}" width="100%" role="img" aria-label="Scatter of market cap against TVL">${grid}
      <path d="${line(Math.exp(valueModel.bandQuantiles.p75))}" stroke="#8ba0b8" stroke-dasharray="3 3" fill="none"/>
      <path d="${line(1)}" stroke="#3ef2b6" fill="none" stroke-width="1.4"/>
      <path d="${line(Math.exp(valueModel.bandQuantiles.p25))}" stroke="#8ba0b8" stroke-dasharray="3 3" fill="none"/>${dotsP}${dotsT}
      <text x="${PL}" y="${H - 8}" fill="#5b7189" font-size="9">TVL → (log) · blue: priced tokens at actual cap · green: pre-token at implied · dashed: held-out P25–P75 band</text></svg></div>`;
}

function termTable(pub, kind) {
  const rows = pub.terms.map((t) => `<tr class="term"><td>${esc(t.name)}<span class="sub2">${esc(t.detail)}</span></td>
    <td class="r">${kind === 'value' ? `×${t.test_a.toFixed(2)}` : t.test_a.toFixed(3)}</td>
    <td class="r">${kind === 'value' ? `×${t.test_b.toFixed(2)}` : t.test_b.toFixed(3)}</td>
    <td class="${t.kept ? 'kept' : 'drop'}">${t.name === 'flat median multiple' || t.name === 'base rate of peers' ? 'the starting point' : t.kept ? 'KEPT' : 'dropped'}</td></tr>`).join('');
  return `<table><thead><tr><th>Candidate term</th><th class="r">${kind === 'value' ? 'Leave-one-out miss' : 'Ten-fold Brier'}</th><th class="r">Walk-forward</th><th>Verdict</th></tr></thead><tbody>${rows}</tbody></table>`;
}
function evidenceHtml() {
  const v = data.model.value, o = data.model.odds;
  return `<div class="panel"><h2>Term evidence — every candidate tested, the failures kept</h2>
    <h2 style="margin-top:4px">Value terms — median cap miss, lower wins</h2>${termTable(v, 'value')}
      <p class="small mut">Final: ${esc(valueModel.terms.join(' + '))} · miss ×${v.miss.a.toFixed(2)} / ×${v.miss.b.toFixed(2)} vs flat ×${v.baseline.a.toFixed(2)} / ×${v.baseline.b.toFixed(2)}. Range honesty, measured held-out: P25–P75 holds ${fmtPct(v.coverage.p50, 1)} of actual caps (claims 50%), P10–P90 ${fmtPct(v.coverage.p80, 1)} (claims 80%).</p>
    <h2 style="margin-top:14px">Odds terms — Brier score, lower wins</h2>${termTable(o, 'odds')}
      <p class="small mut">Final Brier ${o.brier.a.toFixed(3)} / ${o.brier.b.toFixed(3)} vs base rate ${o.base_brier.a.toFixed(3)} / ${o.base_brier.b.toFixed(3)} on ${o.pool} dated protocols (base rate ${fmtPct(o.base_rate, 1)}). Kept only on a ≥1% combined held-out gain; the placebo control is tested like any other term.</p></div>`;
}

function controlsHtml(categories) {
  const s = state.scenario;
  return `<div class="controls">
    <div><label>Category</label><select id="fcat"><option value="ALL">All categories</option>${categories.map((c) => `<option value="${esc(c)}" ${state.category === c ? 'selected' : ''}>${esc(c)}</option>`).join('')}</select></div>
    <div><label>Verdict</label><select id="fverdict"><option value="ALL">All verdicts</option>${['FARM', 'MARGINAL', 'SKIP'].map((v) => `<option ${state.verdict === v ? 'selected' : ''}>${v}</option>`).join('')}</select></div>
    <div><label>Sort</label><select id="fsort">${[['rank', 'Rank (implied)'], ['nethour', 'Net per hour'], ['odds', 'Launch odds'], ['tvl', 'TVL']].map(([v, l]) => `<option value="${v}" ${state.sort === v ? 'selected' : ''}>${l}</option>`).join('')}</select></div>
    <div><label>Money view</label><button id="moneyview" type="button">FARM by net/hour</button></div>
    ${[['Ticket $', 's_ticket', s.ticket_usd], ['Drop share %', 's_drop', Math.round(s.drop_share * 10000) / 100], ['Horizon weeks', 's_weeks', s.horizon_weeks], ['T-bill %', 's_tbill', Math.round(s.tbill_rate * 10000) / 100], ['Your time $/h', 's_time', s.time_value_usd]].map(([l, id, val]) => `<div><label>${l}</label><input id="${id}" type="number" value="${val}"></div>`).join('')}</div>
  <div class="small mut">Scenario: the deposit per row is your ticket capped at 0.5% of the row’s TVL (floor $250). Verdicts, nets and break-evens re-price as you change it; implied values do not move. FARM means the net clears your $/h wage.</div>`;
}

function boardTableHtml(live) {
  let items = live.filter(({ row, plan }) => {
    if (state.category !== 'ALL' && row.category !== state.category) return false;
    if (state.verdict !== 'ALL' && plan.verdict.verdict !== state.verdict) return false;
    return true;
  });
  const sortKey = { nethour: (x) => -x.plan.verdict.net_per_hour, odds: (x) => -x.row.odds, tvl: (x) => -x.row.tvl_usd, rank: (x) => x.row.rank };
  items.sort((a, b) => sortKey[state.sort](a) - sortKey[state.sort](b));
  const rows = items.map(({ row, plan }) => {
    const v = plan.verdict;
    return `<tr data-detail="${esc(row.slug)}">
    <td class="n">${row.rank}<span class="sub2">boot ${Math.round(row.rank_range[0])}–${Math.round(row.rank_range[1])}</span></td>
    <td><a href="#/detail/${esc(row.slug)}">${esc(row.name)}</a> <span class="badge ${esc(row.badge)}">${esc(row.badge)}</span><span class="sub2">${esc(row.category ?? '—')}</span></td>
    <td class="n r">${fmt$(row.tvl_usd)}</td>
    <td class="n r ${row.change_7d === null ? '' : row.change_7d >= 0 ? 'up' : 'down'}">${fmtSigned(row.change_7d)}</td>
    <td class="n r">${fmtAge(row.age_days)}</td>
    <td class="n"><span class="oddsbar"><i style="width:${Math.round(row.odds * 100)}%"></i></span>${fmtPct(row.odds)}</td>
    <td class="n r">${fmt$(row.launch_value_usd)}</td>
    <td class="n r"><b>${fmt$(row.implied_value_usd)}</b><span class="sub2">${fmt$(row.range_2575[0])} – ${fmt$(row.range_2575[1])}</span></td>
    <td class="verdict v-${v.verdict}">${v.verdict}<span class="sub2">${signed$(v.net_usd)}</span></td>
    <td class="n r">${signed$(v.net_per_hour)}/h</td>
    <td class="n r">${v.break_even_usd ? fmt$(v.break_even_usd) : '—'}</td>
    <td class="small">${esc(row.archetype)}<span class="sub2">${row.plan_steps} steps · ${row.plan_hours.toFixed(1)} h</span></td></tr>`;
  }).join('');
  return `<div class="small mut" style="margin:8px 0">${items.length} of ${baseBoard.rows.length} rows · click a row for its full page — build-up, blind peers, verdict maths, ten-step plan</div>
  <table><thead><tr><th>Rank</th><th>Protocol</th><th class="r">TVL</th><th class="r">7d</th><th class="r">Age</th><th>Odds</th><th class="r">If it launches</th><th class="r">Implied</th><th>Verdict · net</th><th class="r">Net/hour</th><th class="r">Break-even</th><th>Plan</th></tr></thead>
  <tbody>${rows || '<tr><td colspan="12" class="mut">No rows match the filters.</td></tr>'}</tbody></table>`;
}

function renderBoard() {
  const categories = [...new Set(baseBoard.rows.map((r) => r.category).filter(Boolean))].sort();
  const live = liveRows();
  app.innerHTML = `${header('board')}<div id="kpis">${kpiHtml(live)}</div>${workedExampleHtml()}${ledgerHtml()}${controlsHtml(categories)}
    <div id="boardtable">${boardTableHtml(live)}</div>${scatterHtml()}${evidenceHtml()}${methodPanel()}${footer()}`;
  app.setAttribute('aria-busy', 'false');
}
function refreshBoard() {
  const k = document.getElementById('kpis');
  const t = document.getElementById('boardtable');
  if (!k || !t) return renderBoard();
  const live = liveRows();
  k.innerHTML = kpiHtml(live);
  t.innerHTML = boardTableHtml(live);
}

function detailHtml(slug) {
  const f = factsBySlug.get(slug);
  if (!f) return `${header('board')}<p>Unknown protocol.</p>`;
  const p = f.protocol;
  const row = rowBySlug.get(slug);
  const launch = M.launchValue(valueModel, growth, f);
  const odds = M.launchOdds(oddsModel, growth, f);
  const implied = Math.max(1, Math.round(launch * odds));
  const groupLabel = f.aside ? (ledgerGroups.find((g) => g.key === f.aside)?.label ?? 'Set aside') : null;
  const head = `<a class="back" href="#/board">← back to the board</a>
  <div class="dhead"><div><h1>${esc(p.name)} ${f.watchlist ? '<span class="badge watchlist">watchlist</span>' : ''} ${f.aside ? `<span class="badge">${esc(groupLabel)}</span>` : row ? `<span class="badge">rank ${row.rank} of ${baseBoard.rows.length}</span>` : ''}</h1>
    <div class="mut">${esc(p.category ?? 'uncategorised')} · ${esc(p.chains.join(', ') || 'no chain listed')} · listed ${esc(p.listed_at ?? 'undated')}${f.ageDays === null ? ' (read at the pool median age)' : ''} · ${f.recordsToken ? 'records a token' : 'records no token'}</div>
    <div class="eq" style="margin-top:6px">TVL ${fmt$(p.tvl_usd)} · 7d ${fmtSigned(p.change_7d)} · no-token age ${fmtAge(f.ageDays)} · if it launches ${fmt$(launch)} · × odds ${fmtPct(odds, 1)} = implied <b>${fmt$(implied)}</b></div></div></div>`;
  let acc = 1;
  const partRows = M.launchValueParts(valueModel, growth, f).map((s) => {
    acc *= s.factor;
    return `<tr class="term"><td>${esc(s.label)}<span class="sub2">${esc(s.note)}</span></td><td class="r">×${s.factor.toFixed(3)}</td><td class="r">${fmt$(acc)}</td></tr>`;
  }).join('');
  const plan = M.farmPlan(f, row.implied_value_usd, state.scenario);
  const v = plan.verdict;
  const peers = facts
    .filter((g) => g.recordsToken && (g.protocol.mcap_usd ?? 0) > 0 && g.ageDays !== null && valueModel.looPredictions[g.protocol.slug])
    .map((g) => ({ g, d: Math.abs(Math.log(g.protocol.tvl_usd / p.tvl_usd)) + (g.protocol.category === p.category ? 0 : 0.35) }))
    .sort((a, b) => a.d - b.d).slice(0, 5);
  const peerRows = peers.map(({ g }) => {
    const guess = valueModel.looPredictions[g.protocol.slug];
    return `<tr class="term"><td>${esc(g.protocol.name)}</td><td class="r">${fmt$(g.protocol.tvl_usd)}</td><td class="r">${fmt$(g.protocol.mcap_usd)}</td><td class="r">${fmt$(guess)}</td><td class="r">×${Math.exp(Math.abs(Math.log(g.protocol.mcap_usd / guess))).toFixed(2)}</td></tr>`;
  }).join('');
  const grid = [0.03, 0.05, 0.07, 0.1, 0.15].map((d) => `<tr class="term"><td>${(d * 100).toFixed(0)}%</td>${[1000, 5000, 25000].map((t) => {
    const vv = M.verdictFor(row.implied_value_usd, p.tvl_usd, plan.fees_usd, plan.hours, { ...state.scenario, ticket_usd: t, drop_share: d });
    const hot = Math.abs(d - state.scenario.drop_share) < 1e-9 && t === state.scenario.ticket_usd;
    return `<td class="r ${hot ? 'kept' : ''}">${signed$(vv.net_usd)}</td>`;
  }).join('')}</tr>`).join('');
  const stepRows = plan.steps.map((s) => `<li><span class="tag">${esc(s.tag)}</span> ${esc(s.text)} <span class="meta">${s.cost_usd === 0 ? 'free' : money2(s.cost_usd)} · ${s.minutes === 0 ? 'no time' : s.minutes >= 60 ? `${(s.minutes / 60).toFixed(1)} h` : `${s.minutes} min`}</span></li>`).join('');
  return `${header('board')}${head}
  <div class="cols2">
    <div class="panel"><h2>Value build-up — <b>launchValue()</b></h2>
      <table><thead><tr><th>Step</th><th class="r">Factor</th><th class="r">Running value</th></tr></thead><tbody>${partRows}
      <tr class="term"><td>launchOdds()<span class="sub2">the peers’ record at its age, family and category</span></td><td class="r">×${odds.toFixed(3)}</td><td class="r"><b>${fmt$(row.implied_value_usd)}</b></td></tr></tbody></table>
      <p class="small mut">Held-out range P25–P75 ${fmt$(row.range_2575[0])} – ${fmt$(row.range_2575[1])} · P10–P90 ${fmt$(row.range_1090[0])} – ${fmt$(row.range_1090[1])} · bootstrap rank ${Math.round(row.rank_range[0])}–${Math.round(row.rank_range[1])} over 200 refits — the model’s measured miss, not a confidence promise.</p></div>
    <div class="panel"><h2>Nearest priced peers — the model asked blind</h2>
      <table><thead><tr><th>Peer</th><th class="r">TVL</th><th class="r">Actual cap</th><th class="r">Blind guess</th><th class="r">Miss</th></tr></thead><tbody>${peerRows}</tbody></table>
      <p class="small mut">Each guess comes from a fit that never saw that protocol. Median miss across ${valueModel.poolSize} priced tokens: ×${valueModel.miss.testA.toFixed(2)} — the honest precision of every number here.</p></div>
  </div>
  <div class="panel"><h2>Verdict — <b>verdictFor()</b> at your scenario</h2>
      <table><tbody class="term">${[
        ['Deposit placed (ticket capped at 0.5% of TVL)', money2(v.deposit_usd)],
        [`Drop slice at ${(state.scenario.drop_share * 100).toFixed(1)}% share`, money2(v.slice_usd)],
        [`Plan fees (gas on ${esc(p.chains[0] ?? 'Ethereum')})`, `−${money2(v.fees_usd)}`],
        [`T-bill interest forgone (${(state.scenario.tbill_rate * 100).toFixed(2)}%, ${state.scenario.horizon_weeks} weeks)`, `−${money2(v.opportunity_usd)}`],
        [`Net over ${plan.hours.toFixed(1)} hands-on hours`, `<b>${signed$(v.net_usd)} · ${signed$(v.net_per_hour)}/h</b>`],
        [`Verdict at your $${state.scenario.time_value_usd}/h wage bar`, `<span class="verdict v-${v.verdict}">${v.verdict}</span>`],
        ['Break-even ticket', v.break_even_usd ? `${money2(v.break_even_usd)} — smallest ticket that turns FARM` : 'no ticket pays at this wage and share'],
      ].map(([l, val]) => `<tr><td>${l}</td><td class="r">${val}</td></tr>`).join('')}</tbody></table>
      <h2 style="margin-top:14px">Net sensitivity — drop share × ticket</h2>
      <table><thead><tr><th>Share</th>${[1000, 5000, 25000].map((t) => `<th class="r">${fmt$(t)}</th>`).join('')}</tr></thead><tbody>${grid}</tbody></table></div>
  <div class="panel"><h2>The farm plan — <b>farmPlan()</b> · ${esc(plan.archetype)} · ${plan.steps.length} steps · ${plan.hours.toFixed(1)} hours · fees ${money2(plan.fees_usd)}</h2>
    <ol class="steps">${stepRows}</ol>
    <p class="small mut">The same strings board.json carries, generated per category from the row’s chain, TVL and scenario.</p></div>
  ${footer()}`;
}

function methodPanel() {
  const o = data.model.odds;
  return `<div class="panel"><h2>Method — the functions, the keep rule, the assumptions</h2>
    <table><tbody class="term">${[
      ['impliedValue(f)', 'launchValue(f) × launchOdds(f), rounded — the board’s number'],
      ['launchValue(f)', 'the fitted size curve at f’s TVL, plus the terms that survived testing'],
      ['launchOdds(f)', 'a logit on the dated record: age, name family, category record'],
      ['ledgerOf()', 'every protocol in one named group; the groups sum to the snapshot'],
      ['farmPlan(f) · verdictFor()', 'ten steps per category with cost and time · slice − fees − forgone interest vs your wage'],
    ].map(([a, b]) => `<tr><td>${a}</td><td>${b}</td></tr>`).join('')}</tbody></table>
    <p class="small">Keep rule: a term joins the model only when it cuts the combined held-out score by ≥1% across two tests — leave-one-out and walk-forward for value, ten-fold and walk-forward Brier for odds. Dropped terms stay in the tables above with their numbers, the placebo control included; no constant was set by hand. Growth is winsorised at the dated pool’s 2.5% / 97.5% points (${data.model.growth.lo.toFixed(1)}% to +${data.model.growth.hi.toFixed(1)}%) before any fit. The odds sign is whatever the record says — here the odds <b>rise</b> with no-token age: ${o.cohorts.map((c) => `${esc(c.label)} ${fmtPct(c.rate)} of ${c.n}`).join(' · ')}. Undated protocols (${facts.filter((f) => f.ageDays === null).length}) are read at the pool median age, ${o.median_age_years.toFixed(2)} years. Scenario defaults: ticket $${M.DEFAULT_SCENARIO.ticket_usd.toLocaleString('en-US')}, drop share ${(M.DEFAULT_SCENARIO.drop_share * 100).toFixed(0)}%, ${M.DEFAULT_SCENARIO.horizon_weeks} weeks, T-bill ${(M.DEFAULT_SCENARIO.tbill_rate * 100).toFixed(0)}%, your time $${M.DEFAULT_SCENARIO.time_value_usd}/h. Fees come from the plan’s steps: a per-chain gas table in the code (Ethereum $3.20, most L2s and alt-L1s $0.01–$0.25, $0.50 unlisted) plus $2 fixed; deposits are sizeDeposit() — the ticket capped at 0.5% of TVL, floor $250.</p>
  </div>`;
}

function ledgerGroupHtml(key) {
  const g = ledgerGroups.find((x) => x.key === key);
  if (!g) return `${header('board')}<p>Unknown group.</p>`;
  const members = facts.filter((f) => {
    if (f.recordsToken) return key === ((f.protocol.mcap_usd ?? 0) > 0 ? 'token-priced' : 'token-no-cap');
    if (f.aside) return f.aside === key;
    return badgeOf.get(f.protocol.slug) === key;
  }).sort((a, b) => b.protocol.tvl_usd - a.protocol.tvl_usd);
  const priced = key === 'token-priced';
  const items = members.map((f) => {
    const row = rowBySlug.get(f.protocol.slug);
    let extra;
    if (row) extra = `rank ${row.rank} · implied ${fmt$(row.implied_value_usd)}`;
    else if (priced) {
      const loo = valueModel.looPredictions[f.protocol.slug];
      extra = `cap ${fmt$(f.protocol.mcap_usd ?? 0)} · fitted ${fmt$(M.launchValue(valueModel, growth, f))}${loo ? ` · blind guess ${fmt$(loo)} · miss ×${Math.exp(Math.abs(Math.log(f.protocol.mcap_usd / loo))).toFixed(2)}` : ''}`;
    } else if (f.recordsToken) extra = 'records a token, no cap';
    else extra = `priced anyway at ${fmt$(M.impliedValue(valueModel, oddsModel, growth, f))} — not ranked`;
    return `<tr data-detail="${esc(f.protocol.slug)}"><td><a href="#/detail/${esc(f.protocol.slug)}">${esc(f.protocol.name)}</a><span class="sub2">${esc(f.protocol.category ?? '')}</span></td><td class="n r">${fmt$(f.protocol.tvl_usd)}</td><td class="small">${extra}</td></tr>`;
  }).join('');
  return `${header(priced ? 'trading' : 'board')}<a class="back" href="#/board">← back to the board</a>
  <div class="panel"><h2>${esc(g.label)} — ${g.count}</h2>
  ${priced ? '<p class="small mut">Fitted = the final model at its own TVL; blind guess = a refit that never saw it. The gap is the miss that sets every range on the board.</p>' : ''}
  <table><thead><tr><th>Protocol</th><th class="r">TVL</th><th></th></tr></thead><tbody>${items}</tbody></table></div>${footer()}`;
}

function render() {
  const parts = (location.hash || '#/board').replace(/^#\//, '').split('/');
  if (parts[0] === 'detail' && parts[1]) app.innerHTML = detailHtml(decodeURIComponent(parts[1]));
  else if (parts[0] === 'trading') app.innerHTML = ledgerGroupHtml('token-priced');
  else if (parts[0] === 'ledger' && parts[1]) app.innerHTML = ledgerGroupHtml(parts[1]);
  else { renderBoard(); return; }
  app.setAttribute('aria-busy', 'false');
  window.scrollTo(0, 0);
}
window.addEventListener('hashchange', render);
app.addEventListener('click', (e) => {
  const nav = e.target.closest('[data-nav]');
  if (nav) { location.hash = `#/${nav.dataset.nav}`; return; }
  if (e.target.id === 'moneyview') { state.verdict = 'FARM'; state.sort = 'nethour'; renderBoard(); return; }
  const tr = e.target.closest('tr[data-detail]');
  if (tr && !e.target.closest('a')) location.hash = `#/detail/${tr.dataset.detail}`;
});
app.addEventListener('change', (e) => {
  const id = e.target.id, n = Number(e.target.value) || 0;
  if (id === 'fcat') state.category = e.target.value;
  else if (id === 'fverdict') state.verdict = e.target.value;
  else if (id === 'fsort') state.sort = e.target.value;
  else if (id === 's_ticket') state.scenario.ticket_usd = Math.max(0, n);
  else if (id === 's_drop') state.scenario.drop_share = Math.min(1, Math.max(0, n / 100));
  else if (id === 's_weeks') state.scenario.horizon_weeks = Math.min(52, Math.max(1, n || 12));
  else if (id === 's_tbill') state.scenario.tbill_rate = Math.min(1, Math.max(0, n / 100));
  else if (id === 's_time') state.scenario.time_value_usd = Math.max(0, n);
  else return;
  refreshBoard();
});
render();
