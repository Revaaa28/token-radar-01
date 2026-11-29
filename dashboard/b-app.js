'use strict';// LaunchScope's dashboard: refits the published model (a-model.js) from data.js and checks it against the shipped board. No network.
const M = window.LS_MODEL;const data = window.LS_DATA;const app = document.getElementById('app');const facts = M.factsFromData(data);const growth = M.growthScale(facts);const vm = M.fitValueModel(facts,growth,data.model.value);const om = M.fitOddsModel(facts,growth,data.model.odds);const bb = M.buildBoard(facts,vm,om,growth,M.DEFAULT_SCENARIO);const fb = new Map(facts.map((f) => [f.protocol.slug,f]));const rb = new Map(bb.rows.map((r) => [r.slug,r]));const {groups: lg,badge: bo } = M.ledgerOf(facts,data.meta.floor_usd);for (const row of bb.rows) row.badge = bo.get(row.slug) ?? row.badge;const wt = data.protocols.filter((t) => t[9]).length;const sr = data.board;const ig = {rows: false,order: false,rising: false,totals: false,watch: 0,checksum: false };{const mine = bb.rows;ig.rows = mine.length === sr.length;ig.order = mine.every((r,i) => sr[i] && sr[i][0] === r.slug && sr[i][1] === r.rank);ig.rising = mine.every((r,i) => i === 0 || r.implied_value_usd <= mine[i - 1].implied_value_usd);ig.totals = mine.reduce((s,r) => s + r.implied_value_usd,0) === sr.reduce((s,t) => s + t[2],0)
&& mine.every((r,i) => sr[i][2] === r.implied_value_usd);ig.watch = mine.filter((r) => fb.get(r.slug).watchlist).length;ig.checksum = M.modelChecksum(vm,om) === data.meta.checksum;}
const state = {scenario: {...M.DEFAULT_SCENARIO },category: 'ALL',verdict: 'ALL',sort: 'rank',tier: 'ALL' };const esc = (s) => String(s ?? '').replace(/[&<>"']/g,(c) => ({'&': '&amp;','<': '&lt;','>': '&gt;','"': '&quot;',"'": '&#39;' }[c]));function fmt$(n) {if (n == null || Number.isNaN(n)) return '—';const a = Math.abs(n);return a >= 1e9 ? `$${(n / 1e9).toFixed(2)}B` : a >= 1e6 ? `$${(n / 1e6).toFixed(1)}M` : a >= 1e3 ? `$${(n / 1e3).toFixed(1)}K` : n >= 100 ? `$${Math.round(n)}` : `$${n.toFixed(2)}`; }
const fmtPct = (x, d = 0) => (x === null || x === undefined ? '—' : `${(x * 100).toFixed(d)}%`);
const fmtSigned = (n) => (n === null || n === undefined ? '—' : `${n > 0 ? '+' : ''}${n.toFixed(1)}%`);
const fmtAge = (days) => (days === null ? 'undated' : days >= 365 ? `${(days / 365.25).toFixed(1)} yr` : `${Math.round(days / 30.4)} mo`);
const money2 = (n) => (n >= 100 ? `$${Math.round(n).toLocaleString('en-US')}` : `$${n.toFixed(2)}`);
const signed$ = (n) => `${n >= 0 ? '+' : '−'}${fmt$(Math.abs(n))}`;
const liveRows = () => bb.rows.map((r) => ({ row: r, plan: M.farmPlan(fb.get(r.slug), r.implied_value_usd, state.scenario) }));
const stepsHtml = (plan) => plan.steps.map((x) => `<li><span class="tag">${esc(x.tag)}</span> ${esc(x.text)} <span class="meta">${x.cost_usd === 0 ? 'free' : money2(x.cost_usd)} · ${x.minutes === 0 ? 'no time' : x.minutes >= 60 ? `${(x.minutes / 60).toFixed(1)} h` : `${x.minutes} min`}</span></li>`).join('');

function header(active) {
const tabs = [['board', 'Launch board'], ['evidence', 'Evidence'], ['trading', 'Already trading']]
.map(([v, l]) => `<button data-nav="${v}" class="${active === v ? 'on' : ''}">${l}</button>`).join('');
return `<div class="topbar"><div><div class="wordmark">LAUNCH<b>SCOPE</b></div>
<div class="tagline">Pre-token protocols priced by a model fitted on the ones that launched</div></div>
<div class="stamp">snapshot ${esc(data.meta.as_of)} · ${esc(data.meta.source)}</div></div>
<div class="tabs">${tabs}</div>`;
}
const footer = () => `<div class="foot">Fitted in this page from a sealed snapshot. “Records no token” is the snapshot, not a promise; odds are the peers’ record, not a forecast; not financial advice.</div>`;

function kpiHtml() { const v = data.model.value, o = data.model.odds;
const tile = (lab, val, sub) => `<div class="kpi"><div class="lab">${lab}</div><div class="val">${val}</div><div class="sub">${sub}</div></div>`;
return `<div class="kpis">${tile('Walk-forward cap miss',`×${v.miss.b.toFixed(2)}`,`leave-one-out ×${v.miss.a.toFixed(2)} · flat ×${v.baseline.b.toFixed(2)}`)}
${tile('Range honesty — held-out',`${fmtPct(v.coverage.p50,1)} / ${fmtPct(v.coverage.p80,1)}`,'claims 50% (P25–P75) · 80% (P10–P90)')}
${tile('Odds Brier — held-out',o.brier.a.toFixed(3),`walk-forward ${o.brier.b.toFixed(3)} · base rate ${o.base_brier.a.toFixed(3)} / ${o.base_brier.b.toFixed(3)}`)}
</div>`;
}

function scatterSvg(W, H) { const PL = 46, PR = 8, PT = 8, PB = 26;
const priced = facts.filter((f) => f.recordsToken && (f.protocol.mcap_usd ?? 0) > 0);
const xs = facts.map((f) => Math.log(f.protocol.tvl_usd)); const x0 = Math.min(...xs), x1 = Math.max(...xs);
const y0 = Math.log(Math.min(...priced.map((f) => f.protocol.mcap_usd), 1e6));
const y1 = Math.log(Math.max(...priced.map((f) => f.protocol.mcap_usd)));
const X = (t) => PL + ((Math.log(t) - x0) / (x1 - x0)) * (W - PL - PR);
const Y = (c) => PT + (1 - (Math.log(c) - y0) / (y1 - y0)) * (H - PT - PB);
const sqI = vm.columns.indexOf('size2'); const curve = (t) => { const x = Math.log(t / 1e8); return Math.exp(vm.beta[0] + vm.beta[1] * x + (sqI > 0 ? vm.beta[sqI] * x * x : 0)); }; const line = (m) => { let d = '';
for (let i = 0; i <= 24; i++) { const t = Math.exp(x0 + ((x1 - x0) * i) / 24); d += `${i ? 'L' : 'M'}${X(t).toFixed(1)},${Y(Math.max(Math.exp(y0),curve(t) * m)).toFixed(1)} `; } return d; };
const grid = [1e6, 1e8, 1e10].filter((v) => v >= Math.exp(y0) && v <= Math.exp(y1))
.map((v) => `<line x1="${PL}" y1="${Y(v)}" x2="${W - PR}" y2="${Y(v)}" stroke="#1b2a3f"/><text x="4" y="${Y(v) + 3}" fill="#5b7189" font-size="9">${v >= 1e9 ? `$${v / 1e9}B` : `$${v / 1e6}M`}</text>`).join('');
const dotsP = priced.map((f) => `<circle cx="${X(f.protocol.tvl_usd)}" cy="${Y(f.protocol.mcap_usd)}" r="2.4" fill="#4c7dd9" opacity="0.75"></circle>`).join('');
const dotsT = bb.rows.map((r) => `<circle cx="${X(r.tvl_usd)}" cy="${Y(Math.max(Math.exp(y0), r.implied_value_usd))}" r="1.9" fill="#3ef2b6" opacity="0.8"></circle>`).join('');
return `<svg viewBox="0 0 ${W} ${H}" width="100%">${grid}
<path d="${line(Math.exp(vm.bandQuantiles.p75))}" stroke="#8ba0b8" stroke-dasharray="3 3" fill="none"/>
<path d="${line(1)}" stroke="#3ef2b6" fill="none" stroke-width="1.4"/>
<path d="${line(Math.exp(vm.bandQuantiles.p25))}" stroke="#8ba0b8" stroke-dasharray="3 3" fill="none"/>${dotsP}${dotsT}
<text x="${PL}" y="${H - 6}" fill="#5b7189" font-size="9">TVL → (log) · blue priced · green implied · dashed P25–P75</text></svg>`;
}
const scatterHtml = () => `<div class="panel"><h2>The fit — implied value against TVL</h2>${scatterSvg(660,300)}</div>`;

function termTable(pub, kind, compact) {
const rows = pub.terms.map((t) => `<tr class="term"><td>${esc(t.name)}${compact ? '' : `<span class="sub2">${esc(t.detail)}</span>`}</td>
<td class="r">${kind === 'value' ? `×${t.test_a.toFixed(2)}` : t.test_a.toFixed(3)}</td>
<td class="r">${kind === 'value' ? `×${t.test_b.toFixed(2)}` : t.test_b.toFixed(3)}</td>
${compact ? '' : `<td class="r">${t.sign === null || t.sign === undefined ? '—' : `${Math.round(t.sign * 100)}%`}</td>`}
<td class="${t.kept ? 'kept' : 'drop'}">${t.name === 'flat median multiple' || t.name === 'base rate of peers' ? (compact ? 'base' : 'the starting point') : t.kept ? 'KEPT' : 'dropped'}</td></tr>`).join('');
return `<table><thead><tr><th>Candidate term</th><th class="r">${kind === 'value' ? (compact ? 'LOO miss' : 'Leave-one-out miss') : (compact ? '10-fold Brier' : 'Ten-fold Brier')}</th><th class="r">${compact ? 'Walk-fwd' : 'Walk-forward'}</th>${compact ? '' : '<th class="r">Sign holds</th>'}<th>Verdict</th></tr></thead><tbody>${rows}</tbody></table>`; }

function evidenceBandHtml() { const v = data.model.value, o = data.model.odds; const top = bb.rows[0]; const f = fb.get(top.slug); let acc = 1;
const running = M.launchValueParts(vm, growth, f).map((p) => { acc *= p.factor; return `${esc(p.label)} ${fmt$(acc)}`; }); const odds = M.launchOdds(om, growth, f);
return `<div class="panel band">
<div class="bandcol"><h2>Priced by a fitted model — <b>impliedValue()</b></h2>
<div class="formula sm">impliedValue(${esc(top.name)}) = ${running.join(' → ')} → launchValue ${fmt$(top.launch_value_usd)} × launchOdds ${fmtPct(odds,1)} = <b>${fmt$(top.implied_value_usd)}</b></div>
<p class="small mut">ln(cap) = ${vm.beta[0].toFixed(3)} + ${vm.beta[1].toFixed(3)} ± ${vm.betaSe[1].toFixed(3)} · ln(TVL)${vm.columns.indexOf('size2') > 0 ? ` + ${vm.beta[vm.columns.indexOf('size2')].toFixed(3)} ± ${vm.betaSe[vm.columns.indexOf('size2')].toFixed(3)} · ln(TVL)²` : ''} on ${vm.poolSize} priced tokens, offsets shrunk K = ${vm.categoryK}. Sign holds: share of 200 bootstrap refits agreeing in sign.</p>
${scatterSvg(400,118)}</div>
<div class="bandcol"><h2>Value terms — median cap miss</h2>${termTable(v,'value',true)}
<p class="small mut">Range honesty, held-out: P25–P75 holds ${fmtPct(v.coverage.p50,1)} (claims 50%), P10–P90 ${fmtPct(v.coverage.p80,1)} (claims 80%). Era: older ${fmtPct(v.coverage.era_early[0],1)} / ${fmtPct(v.coverage.era_early[1], 1)}, newer ${fmtPct(v.coverage.era_late[0], 1)} / ${fmtPct(v.coverage.era_late[1],1)}.</p></div>
<div class="bandcol"><h2>Odds terms — Brier score</h2>${termTable(o,'odds',true)}
<p class="small mut">Final Brier ${o.brier.a.toFixed(3)} / ${o.brier.b.toFixed(3)} vs base rate ${o.base_brier.a.toFixed(3)} / ${o.base_brier.b.toFixed(3)} (${o.pool} dated, base ${fmtPct(o.base_rate,1)}).</p></div>
</div>`;
}

function evidenceHtml() { const v = data.model.value, o = data.model.odds;
return `<div class="panel"><h2>Term evidence — every candidate tested, the failures kept</h2>
<h2 style="margin-top:4px">Value terms — median cap miss</h2>${termTable(v,'value',false)}
<p class="small mut">Final: ${esc(vm.terms.join(' + '))} · miss ×${v.miss.a.toFixed(2)} / ×${v.miss.b.toFixed(2)} vs flat ×${v.baseline.a.toFixed(2)} / ×${v.baseline.b.toFixed(2)}. Range honesty, held-out: P25–P75 ${fmtPct(v.coverage.p50,1)} (claims 50%), P10–P90 ${fmtPct(v.coverage.p80,1)} (claims 80%); by era — older ${fmtPct(v.coverage.era_early[0],1)} / ${fmtPct(v.coverage.era_early[1], 1)}, newer ${fmtPct(v.coverage.era_late[0], 1)} / ${fmtPct(v.coverage.era_late[1],1)}.</p>
<h2 style="margin-top:14px">Odds terms — Brier score</h2>${termTable(o,'odds',false)}
<p class="small mut">Final Brier ${o.brier.a.toFixed(3)} / ${o.brier.b.toFixed(3)} vs base rate ${o.base_brier.a.toFixed(3)} / ${o.base_brier.b.toFixed(3)} on ${o.pool} dated protocols (base rate ${fmtPct(o.base_rate,1)}).</p></div>`;
}

const LEDGER_COLORS = { 'ranked-watchlist': '#ffb02e', 'ranked-off-list': '#3ef2b6', 'ranked-early': '#2a9d8f', 'token-priced': '#4c7dd9', 'token-no-cap': '#5b7189', 'out-bridge': '#8a6fd6', 'out-liquid-staking': '#c65d8f', 'out-exchange': '#a35d3f', 'out-wrapped': '#7d8590', 'out-versioned': '#5f6b7a' }; function ledgerHtml() { const total = lg.reduce((s, g) => s + g.count, 0);
const n = (k) => lg.find((g) => g.key === k)?.count ?? 0;
const ranked = n('ranked-watchlist') + n('ranked-off-list') + n('ranked-early');
const out = lg.filter((g) => g.key.startsWith('out-')).reduce((s, g) => s + g.count, 0);
const bar = lg.map((g) => `<i style="background:${LEDGER_COLORS[g.key]}; width:${(g.count / total) * 100}%"></i>`).join('');
const legend = lg.map((g) => `<span><i style="background:${LEDGER_COLORS[g.key]}"></i>${esc(g.label)} · <span class="num">${g.count}</span></span>`).join('');
return `<div class="panel"><h2>Every protocol accounted for — <b>ledgerOf()</b> · this page recomputed the board</h2>
<div class="eq">${total} = ${ranked} ranked + ${n('token-priced')} trading (priced) + ${n('token-no-cap')} records a token, no cap + ${out} set aside by the house rules</div>
<div class="ledgerbar">${bar}</div><div class="legend">${legend}</div>
<div class="checks" style="margin-top:8px">${[[ig.rows,`rows ${bb.rows.length} of ${sr.length} recomputed`],[ig.order,'ranks in order'],[ig.rising,'values never rise'],[ig.totals,'implied all match'],[ig.watch === wt,`watchlist ${ig.watch} of ${wt}`],[ig.checksum,`checksum = build’s ${esc(data.meta.checksum)}`],[data.meta.names_in_code === 0,`${data.meta.names_in_code} protocol names in code (build-counted)`],[total === data.meta.protocol_count,`ledger ${total} of ${data.meta.protocol_count}`]].map(([o,l]) => `<span${o ? '' : ' class="bad"'}>${l}</span>`).join('')}</div></div>`;
}

function tierStripHtml(live) {
const counts = { watchlist: 0, 'off-list': 0, early: 0 };
for (const r of bb.rows) counts[r.badge] = (counts[r.badge] ?? 0) + 1;
const tab = (key, label, n) => `<button data-tier="${key}" class="${state.tier === key ? 'on' : ''}">${label} · ${n}</button>`;
const farms = live.filter((x) => x.plan.verdict.verdict === 'FARM')
.sort((a, b) => b.plan.verdict.net_per_hour - a.plan.verdict.net_per_hour).slice(0, 3); const strip = farms.length
? `<div class="farmfirst">Farm first: ${farms.map((x) => `<a href="#/detail/${esc(x.row.slug)}">${esc(x.row.name)}</a> <span class="num">+${money2(x.plan.verdict.net_per_hour)}/h</span>`).join(' · ')}</div>`
: `<div class="farmfirst">Farm first: no row clears the wage bar here.</div>`;
return `<div class="tierrow"><div class="tiers">${tab('ALL','All tiers',bb.rows.length)}${tab('watchlist','Watchlist',counts.watchlist)}${tab('off-list','Off-list',counts['off-list'])}${tab('early','Early',counts.early)}</div>${strip}</div>`; }

function controlsHtml(categories) { const s = state.scenario;
return `<div class="controls">
<div><label>Category</label><select id="fcat"><option value="ALL">All categories</option>${categories.map((c) => `<option value="${esc(c)}" ${state.category === c ? 'selected' : ''}>${esc(c)}</option>`).join('')}</select></div>
<div><label>Verdict</label><select id="fverdict"><option value="ALL">All verdicts</option>${['FARM','MARGINAL','SKIP'].map((v) => `<option ${state.verdict === v ? 'selected' : ''}>${v}</option>`).join('')}</select></div>
<div><label>Sort</label><select id="fsort">${[['rank','Rank (implied)'],['nethour','Net per hour'],['odds','Launch odds'],['tvl','TVL']].map(([v,l]) => `<option value="${v}" ${state.sort === v ? 'selected' : ''}>${l}</option>`).join('')}</select></div>
<div><label>Money view</label><button id="moneyview" type="button">FARM by net/hour</button></div>
${[['Ticket $','s_ticket',s.ticket_usd],['Drop share %','s_drop',Math.round(s.drop_share * 10000) / 100],['Horizon weeks','s_weeks',s.horizon_weeks],['T-bill %','s_tbill',Math.round(s.tbill_rate * 10000) / 100],['Your time $/h','s_time',s.time_value_usd]].map(([l,id,val]) => `<div><label>${l}</label><input id="${id}" type="number" value="${val}"></div>`).join('')}</div>
<div class="small mut">Deposit: your ticket capped at 0.5% of TVL (floor $250). Verdicts re-price with the scenario; implied values do not move.</div>`;
}

function boardTableHtml(live) { let items = live.filter(({ row, plan }) => {
if (state.tier !== 'ALL' && row.badge !== state.tier) return false;
if (state.category !== 'ALL' && row.category !== state.category) return false;
if (state.verdict !== 'ALL' && plan.verdict.verdict !== state.verdict) return false; return true; });
const sortKey = { nethour: (x) => -x.plan.verdict.net_per_hour, odds: (x) => -x.row.odds, tvl: (x) => -x.row.tvl_usd, rank: (x) => x.row.rank };
items.sort((a, b) => sortKey[state.sort](a) - sortKey[state.sort](b)); const rows = items.map(({ row, plan }) => { const v = plan.verdict;
return `<tr data-detail="${esc(row.slug)}">
<td class="n">${row.rank}<span class="sub2">boot ${Math.round(row.rank_range[0])}–${Math.round(row.rank_range[1])}</span></td>
<td><a href="#/detail/${esc(row.slug)}">${esc(row.name)}</a> <span class="badge ${esc(row.badge)}">${esc(row.badge)}</span><span class="sub2">${esc(row.category ?? '—')}</span></td>
<td class="n r">${fmt$(row.tvl_usd)}</td>
<td class="n r ${row.change_7d === null ? '' : row.change_7d >= 0 ? 'up' : 'down'}">${fmtSigned(row.change_7d)}</td>
<td class="n r">${fmtAge(row.age_days)}</td>
<td class="n"><span class="oddsbar"><i style="width:${Math.round(row.odds * 100)}%"></i></span>${fmtPct(row.odds)}</td>
<td class="n r"><b>${fmt$(row.implied_value_usd)}</b><span class="sub2">launch ${fmt$(row.launch_value_usd)} × ${fmtPct(row.odds)}</span><span class="sub2">${fmt$(row.range_2575[0])}–${fmt$(row.range_2575[1])} P25–P75</span></td>
<td class="verdict v-${v.verdict}">${v.verdict}<span class="sub2">${signed$(v.net_usd)} net</span><span class="sub2">${fmt$(v.slice_usd)} slice · ${fmt$(v.fees_usd + v.opportunity_usd)} costs</span></td>
<td class="n r">${signed$(v.net_per_hour)}/h</td>
<td class="n r">${v.break_even_usd ? fmt$(v.break_even_usd) : '—'}</td>
<td class="small">${esc(row.archetype)}<span class="sub2">${row.plan_steps} steps · ${row.plan_hours.toFixed(1)} h</span></td></tr>`;
}).join(''); let openPlan = '';
if (state.verdict === 'FARM' && state.sort === 'nethour' && items.length) { const { row, plan } = items[0];
openPlan = `<div class="panel openplan"><h2>The top farm, opened — <b>farmPlan()</b> · <a href="#/detail/${esc(row.slug)}">${esc(row.name)}</a> · rank ${row.rank} · ${plan.steps.length} steps · ${row.plan_hours} h · fees ${money2(plan.fees_usd)} · net ${signed$(plan.verdict.net_usd)} (${signed$(plan.verdict.net_per_hour)}/h)</h2>
<ol class="steps">${stepsHtml(plan)}</ol></div>`;
}
return `<div class="small mut" style="margin:8px 0">${items.length} of ${bb.rows.length} rows · click a row for its full page</div>
<table class="board"><thead><tr><th>Rank</th><th>Protocol</th><th class="r">TVL</th><th class="r">7d</th><th class="r">Age</th><th>Odds</th><th class="r">Implied</th><th>Verdict · net</th><th class="r">Net/hour</th><th class="r">Break-even</th><th>Plan</th></tr></thead>
<tbody>${rows || '<tr><td colspan="12" class="mut">No rows match the filters.</td></tr>'}</tbody></table>${openPlan}`;
}

function renderBoard() {
const categories = [...new Set(bb.rows.map((r) => r.category).filter(Boolean))].sort(); const live = liveRows();
app.innerHTML = `${header('board')}<div id="kpis">${kpiHtml()}</div>${evidenceBandHtml()}${ledgerHtml()}<div id="stripzone">${tierStripHtml(live)}</div>${controlsHtml(categories)}
<div id="boardtable">${boardTableHtml(live)}</div>${scatterHtml()}${methodPanel()}${footer()}`;
} function refreshBoard() { const k = document.getElementById('kpis'); const s = document.getElementById('stripzone'); const t = document.getElementById('boardtable'); if (!k || !t) return renderBoard(); const live = liveRows(); k.innerHTML = kpiHtml(); if (s) s.innerHTML = tierStripHtml(live); t.innerHTML = boardTableHtml(live); }

function detailHtml(slug) { const f = fb.get(slug);
if (!f) return `${header('board')}<p>Unknown protocol.</p>`; const p = f.protocol; const row = rb.get(slug); const launch = M.launchValue(vm, growth, f); const odds = M.launchOdds(om, growth, f); const implied = Math.max(1, Math.round(launch * odds));
const groupLabel = f.aside ? (lg.find((g) => g.key === f.aside)?.label ?? 'Set aside') : null;
const head = `<a class="back" href="#/board">← back to the board</a>
<div class="dhead"><div><h1>${esc(p.name)} ${f.watchlist ? '<span class="badge watchlist">watchlist</span>' : ''} ${f.aside ? `<span class="badge">${esc(groupLabel)}</span>` : row ? `<span class="badge">rank ${row.rank} of ${bb.rows.length}</span>` : ''}</h1>
<div class="mut">${esc(p.category ?? 'uncategorised')} · ${esc(p.chains.join(', ') || 'no chain listed')} · listed ${esc(p.listed_at ?? 'undated')}${f.ageDays === null ? ' (at the pool median age)' : ''} · ${f.recordsToken ? 'records a token' : 'records no token'}</div>
<div class="eq" style="margin-top:6px">TVL ${fmt$(p.tvl_usd)} · 7d ${fmtSigned(p.change_7d)} · no-token age ${fmtAge(f.ageDays)} · if it launches ${fmt$(launch)} · × odds ${fmtPct(odds,1)} = implied <b>${fmt$(implied)}</b></div></div></div>`;
const vtrial = Object.fromEntries(data.model.value.terms.map((t) => [t.name, t])); let acc = 1;
const partRows = M.launchValueParts(vm, growth, f).map((s) => { acc *= s.factor;
const termName = s.label.endsWith(' term') ? s.label.slice(0, -5) : s.label === 'category offset' ? 'category' : null; const tr = termName ? vtrial[termName] : null;
const held = tr ? ` · held-out with it ×${tr.test_a.toFixed(2)} / ×${tr.test_b.toFixed(2)}` : '';
return `<tr class="term"><td>${esc(s.label)}<span class="sub2">${esc(s.note)}${held}</span></td><td class="r">${s.factor >= 1000 ? fmt$(s.factor) : `×${s.factor.toFixed(3)}`}</td><td class="r">${fmt$(acc)}</td></tr>`; }).join('');
const plan = M.farmPlan(f, row.implied_value_usd, state.scenario); const v = plan.verdict; const peers = facts
.filter((g) => g.recordsToken && (g.protocol.mcap_usd ?? 0) > 0 && g.ageDays !== null && vm.looPredictions[g.protocol.slug])
.map((g) => ({ g, d: Math.abs(Math.log(g.protocol.tvl_usd / p.tvl_usd)) + (g.protocol.category === p.category ? 0 : 0.35) }))
.sort((a, b) => a.d - b.d).slice(0, 5); const peerRows = peers.map(({ g }) => { const guess = vm.looPredictions[g.protocol.slug];
return `<tr class="term"><td>${esc(g.protocol.name)}</td><td class="r">${fmt$(g.protocol.tvl_usd)}</td><td class="r">${fmt$(g.protocol.mcap_usd)}</td><td class="r">${fmt$(guess)}</td><td class="r">×${Math.exp(Math.abs(Math.log(g.protocol.mcap_usd / guess))).toFixed(2)}</td></tr>`; }).join(''); const dropped = [
...data.model.value.terms.filter((t) => !t.kept && t.name !== 'flat median multiple').map((t) => ({ t, kind: 'value', fmt: (x) => `×${x.toFixed(2)}` })),
...data.model.odds.terms.filter((t) => !t.kept && t.name !== 'base rate of peers').map((t) => ({ t, kind: 'odds', fmt: (x) => x.toFixed(3) })),
];
const droppedRows = dropped.map(({ t, kind, fmt }) => `<tr class="term"><td>${esc(t.name)}<span class="sub2">${esc(t.detail)}</span></td><td>${kind}</td><td class="r">${fmt(t.test_a)}</td><td class="r">${fmt(t.test_b)}</td><td class="drop">dropped</td></tr>`).join(''); const baseAge = f.ageYears ?? om.medianAgeYears; const sensRows = [
['TVL −30%', { ...f, protocol: { ...p, tvl_usd: p.tvl_usd * 0.7 } }],
['TVL +30%', { ...f, protocol: { ...p, tvl_usd: p.tvl_usd * 1.3 } }],
['Six more months tokenless', { ...f, ageYears: baseAge + 0.5, ageDays: (f.ageDays ?? Math.round(baseAge * 365.25)) + 183 }],
['Six months younger', { ...f, ageYears: Math.max(0, baseAge - 0.5), ageDays: Math.max(0, (f.ageDays ?? Math.round(baseAge * 365.25)) - 183) }],
].map(([label, g]) => { const moved = M.impliedValue(vm, om, growth, g);
return `<tr class="term"><td>${label}</td><td class="r">${fmt$(moved)}</td><td class="r">×${(moved / implied).toFixed(2)}</td></tr>`; }).join('');
return `${header('board')}${head}
<div class="cols2">
<div class="panel"><h2>Value build-up — <b>launchValue()</b></h2>
<table><thead><tr><th>Step</th><th class="r">Factor</th><th class="r">Running value</th></tr></thead><tbody>${partRows}
<tr class="term"><td>launchOdds()<span class="sub2">the peers’ record at its age, family and category · Brier ${data.model.odds.brier.a.toFixed(3)} / ${data.model.odds.brier.b.toFixed(3)} held-out</span></td><td class="r">×${odds.toFixed(3)}</td><td class="r"><b>${fmt$(row.implied_value_usd)}</b></td></tr>
<tr class="term"><td>next-12-months hazard<span class="sub2">from the same fitted curve — (F(age + 1) − F(age)) / (1 − F(age)): of peers still tokenless at this age, the share recording a token within a year. Derived; prices nothing.</span></td><td class="r">${fmtPct(M.launchHazard12m(om,growth,f),1)}</td><td class="r">—</td></tr></tbody></table>
<p class="small mut">Held-out range P25–P75 ${fmt$(row.range_2575[0])} – ${fmt$(row.range_2575[1])} · P10–P90 ${fmt$(row.range_1090[0])} – ${fmt$(row.range_1090[1])} · bootstrap rank ${Math.round(row.rank_range[0])}–${Math.round(row.rank_range[1])}, 200 refits.</p></div>
<div class="panel"><h2>Nearest priced peers — asked blind</h2>
<table><thead><tr><th>Peer</th><th class="r">TVL</th><th class="r">Actual cap</th><th class="r">Blind guess</th><th class="r">Miss</th></tr></thead><tbody>${peerRows}</tbody></table>
<p class="small mut">Each guess: a fit that never saw it. Median miss over ${vm.poolSize} priced tokens: ×${vm.miss.testA.toFixed(2)}.</p></div>
</div>
<div class="panel"><h2>Verdict — <b>verdictFor()</b></h2>
<table><tbody class="term">${[
['Deposit (ticket capped at 0.5% of TVL)',money2(v.deposit_usd)],[`Drop slice at ${(state.scenario.drop_share * 100).toFixed(1)}% share`,money2(v.slice_usd)],[`Plan fees (gas on ${esc(p.chains[0] ?? 'Ethereum')})`,`−${money2(v.fees_usd)}`],[`T-bill interest forgone (${(state.scenario.tbill_rate * 100).toFixed(2)}%, ${state.scenario.horizon_weeks} weeks)`,`−${money2(v.opportunity_usd)}`],[`Net over ${row ? row.plan_hours : plan.hours} hands-on hours`,`<b>${signed$(v.net_usd)} · ${signed$(v.net_per_hour)}/h</b>`],[`Verdict at your $${state.scenario.time_value_usd}/h wage bar`,`<span class="verdict v-${v.verdict}">${v.verdict}</span>`],['Break-even ticket',v.break_even_usd ? `${money2(v.break_even_usd)} — smallest ticket turning FARM` : 'no ticket pays at this wage and share'],].map(([l,val]) => `<tr><td>${l}</td><td class="r">${val}</td></tr>`).join('')}</tbody></table>
<p class="small mut">Read as a bet: if it launches, the drop on this deposit is ${money2(launch * state.scenario.drop_share * (v.deposit_usd / (p.tvl_usd + v.deposit_usd)))}; at ${fmtPct(odds,1)} odds the expected drop is ${money2(v.slice_usd)}; minus ${money2(v.fees_usd)} fees and ${money2(v.opportunity_usd)} forgone interest = <b>${signed$(v.net_usd)}</b> — ${signed$(v.net_per_hour)} an hour.</p>
<h2 style="margin-top:14px">What moves the value</h2>
<table><thead><tr><th>Change</th><th class="r">Implied becomes</th><th class="r">Factor</th></tr></thead><tbody>${sensRows}</tbody></table>
<p class="small mut">Each row re-runs impliedValue() with one input moved — the size curve answers TVL, the odds curve answers age.</p></div>
<div class="panel"><h2>Tested, not used — the failures stay printed</h2>
<table><thead><tr><th>Candidate term</th><th>Model</th><th class="r">First test</th><th class="r">Walk-forward</th><th>Verdict</th></tr></thead><tbody>${droppedRows}</tbody></table>
<p class="small mut">Kept when a term cuts the combined held-out score by ≥1% across both tests. These did not. (One probe exception, size2, is flagged on the evidence page.)</p></div>
<div class="panel"><h2>The farm plan — <b>farmPlan()</b> · ${esc(plan.archetype)} · ${plan.steps.length} steps · ${row ? row.plan_hours : plan.hours} hours · fees ${money2(plan.fees_usd)}</h2>
<ol class="steps">${stepsHtml(plan)}</ol>
<p class="small mut">The same strings board.json carries.</p></div>
${footer()}`;
}

function methodPanel() { const o = data.model.odds;
return `<div class="panel"><h2>Method — the functions, the keep rule, the assumptions</h2>
<table><tbody class="term">${[
['impliedValue(f)','launchValue(f) × launchOdds(f), rounded'],['launchValue(f)','the fitted size curve at f’s TVL, plus the terms testing kept (one probe excepted)'],['launchOdds(f)','a logit on the dated record: age, name family, category record, family size'],['launchHazard12m(f)','the fitted curve’s next-year hazard at f’s age — derived and printed, never priced with'],['ledgerOf()','every protocol in one named group; the groups sum to the snapshot'],['farmPlan(f) · verdictFor()','ten steps with cost and time · slice − fees − forgone interest vs your wage'],].map(([a,b]) => `<tr><td>${a}</td><td>${b}</td></tr>`).join('')}</tbody></table>
<p class="small">Keep rule: a term joins only when it cuts the combined held-out score by ≥1% across two tests — leave-one-out and walk-forward for value, ten-fold and walk-forward Brier for odds.${data.model.value.terms.some((t) => t.kept && t.name === 'size2') ? ' Exception, flagged: size2 (ln TVL squared) rides as a probe despite failing that bar — best walk-forward of the dropped set.' : ''} Sign holds print beside each kept term: the share of 200 bootstrap refits agreeing in sign. Dropped terms stay printed, placebo included; no constant was set by hand. Growth is winsorised at the dated pool’s 2.5% / 97.5% points (${data.model.growth.lo.toFixed(1)}% to +${data.model.growth.hi.toFixed(1)}%). The odds sign is whatever the record says — here they <b>rise</b> with no-token age: ${o.cohorts.map((c) => `${esc(c.label)} ${fmtPct(c.rate)} of ${c.n}`).join(' · ')}. Undated protocols (${facts.filter((f) => f.ageDays === null).length}) read at the pool median age, ${o.median_age_years.toFixed(2)} years. Fees: a per-chain gas table (Ethereum $3.20, L2s and alt-L1s $0.01–$0.25, $0.50 unlisted) plus $2 fixed; the weekly check is read-only, priced $0; plan hours differ by archetype.</p>
</div>`;
}

function evidencePageHtml() {
return `${header('evidence')}${evidenceHtml()}${scatterHtml()}${methodPanel()}${footer()}`; }

function tradingHtml() { const g = lg.find((x) => x.key === 'token-priced');
const members = facts.filter((f) => f.recordsToken && (f.protocol.mcap_usd ?? 0) > 0).sort((a, b) => b.protocol.tvl_usd - a.protocol.tvl_usd); const items = members.map((f) => { const loo = vm.looPredictions[f.protocol.slug];
return `<tr data-detail="${esc(f.protocol.slug)}"><td><a href="#/detail/${esc(f.protocol.slug)}">${esc(f.protocol.name)}</a><span class="sub2">${esc(f.protocol.category ?? '')}</span></td><td class="n r">${fmt$(f.protocol.tvl_usd)}</td><td class="small">cap ${fmt$(f.protocol.mcap_usd ?? 0)} · fitted ${fmt$(M.launchValue(vm,growth,f))}${loo ? ` · blind guess ${fmt$(loo)} · miss ×${Math.exp(Math.abs(Math.log(f.protocol.mcap_usd / loo))).toFixed(2)}` : ''}</td></tr>`; }).join('');
return `${header('trading')}<a class="back" href="#/board">← back to the board</a>
<div class="panel"><h2>${esc(g.label)} — ${g.count}</h2>
<p class="small mut">Fitted: the final model at its own TVL. Blind guess: a refit that never saw it — the value model's training pool, printed whole.</p>
<table><thead><tr><th>Protocol</th><th class="r">TVL</th><th></th></tr></thead><tbody>${items}</tbody></table></div>${footer()}`;
}

function render() {
const parts = (location.hash || '#/board').replace(/^#\//, '').split('/');
if (parts[0] === 'detail' && parts[1]) app.innerHTML = detailHtml(decodeURIComponent(parts[1]));
else if (parts[0] === 'evidence') app.innerHTML = evidencePageHtml();
else if (parts[0] === 'trading') app.innerHTML = tradingHtml(); else { renderBoard(); return; } window.scrollTo(0, 0); } window.addEventListener('hashchange', render); app.addEventListener('click', (e) => { const nav = e.target.closest('[data-nav]');
if (nav) { location.hash = `#/${nav.dataset.nav}`; return; } const tier = e.target.closest('[data-tier]');
if (tier) { state.tier = tier.dataset.tier; renderBoard(); window.scrollTo(0, 0); return; }
if (e.target.id === 'moneyview') { state.verdict = 'FARM'; state.sort = 'nethour'; renderBoard(); return; } const tr = e.target.closest('tr[data-detail]');
if (tr && !e.target.closest('a')) location.hash = `#/detail/${tr.dataset.detail}`; }); app.addEventListener('change', (e) => {
const id = e.target.id, n = Number(e.target.value) || 0; if (id === 'fcat') state.category = e.target.value;
else if (id === 'fverdict') state.verdict = e.target.value; else if (id === 'fsort') state.sort = e.target.value;
else if (id === 's_ticket') state.scenario.ticket_usd = Math.max(0, n);
else if (id === 's_drop') state.scenario.drop_share = Math.min(1, Math.max(0, n / 100));
else if (id === 's_weeks') state.scenario.horizon_weeks = Math.min(52, Math.max(1, n || 12));
else if (id === 's_tbill') state.scenario.tbill_rate = Math.min(1, Math.max(0, n / 100));
else if (id === 's_time') state.scenario.time_value_usd = Math.max(0, n); else return; refreshBoard(); }); render();
