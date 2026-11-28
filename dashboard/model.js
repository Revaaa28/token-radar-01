'use strict';
/*
 * LaunchScope's model in plain script form — the board's own code.
 * The page refits the published model from data.js and compares it against the
 * shipped board. No network, no clock, no unseeded randomness.
 */
window.LS_MODEL = (() => {
  const MODEL_VERSION = 'launchfit-2';
  const BOOTSTRAP_REFITS = 200;
  const BOOTSTRAP_SEED = 20261114;
  const DAY_MS = 86_400_000;
  const DEFAULT_SCENARIO = { ticket_usd: 5000, drop_share: 0.07, horizon_weeks: 12, tbill_rate: 0.04, time_value_usd: 25 };

  const clamp = (n, lo, hi) => Math.min(hi, Math.max(lo, n));
  function median(values) {
    if (values.length === 0) return 0;
    const sorted = [...values].sort((a, b) => a - b);
    const mid = sorted.length >> 1;
    return sorted.length % 2 === 1 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
  }
  function quantile(values, q) {
    if (values.length === 0) return 0;
    const sorted = [...values].sort((a, b) => a - b);
    return sorted[clamp(Math.floor(q * sorted.length), 0, sorted.length - 1)];
  }
  function stdDev(values) {
    if (values.length === 0) return 0;
    const mean = values.reduce((s, v) => s + v, 0) / values.length;
    return Math.sqrt(values.reduce((s, v) => s + (v - mean) ** 2, 0) / values.length);
  }
  function mulberry32(seed) {
    let a = seed >>> 0;
    return () => {
      a = (a + 0x6d2b79f5) >>> 0;
      let t = a;
      t = Math.imul(t ^ (t >>> 15), t | 1);
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }
  function solve(A0, b0) {
    const k = b0.length;
    const M = A0.map((row, i) => [...row, b0[i]]);
    for (let col = 0, r = 0; col < k; col++, r++) {
      let piv = r;
      for (let i = r + 1; i < k; i++) if (Math.abs(M[i][col]) > Math.abs(M[piv][col])) piv = i;
      const swap = M[r];
      M[r] = M[piv];
      M[piv] = swap;
      const d = M[r][col] || 1e-12;
      for (let j = col; j <= k; j++) M[r][j] /= d;
      for (let i = 0; i < k; i++) {
        if (i === r) continue;
        const f = M[i][col];
        if (f === 0) continue;
        for (let j = col; j <= k; j++) M[i][j] -= f * M[r][j];
      }
    }
    return M.map((row) => row[k]);
  }
  function ols(X, y) {
    const k = X[0].length;
    const A = Array.from({ length: k }, () => new Array(k).fill(0));
    const b = new Array(k).fill(0);
    for (let i = 0; i < X.length; i++) {
      for (let a = 0; a < k; a++) {
        b[a] += X[i][a] * y[i];
        for (let c = 0; c < k; c++) A[a][c] += X[i][a] * X[i][c];
      }
    }
    for (let a = 0; a < k; a++) A[a][a] += 1e-8;
    return solve(A, b);
  }
  function logitFit(X, y, ridge = 1) {
    const k = X[0].length;
    let beta = new Array(k).fill(0);
    for (let iter = 0; iter < 60; iter++) {
      const A = Array.from({ length: k }, () => new Array(k).fill(0));
      const g = new Array(k).fill(0);
      X.forEach((row, i) => {
        const z = clamp(row.reduce((s, v, j) => s + v * beta[j], 0), -30, 30);
        const p = 1 / (1 + Math.exp(-z));
        const w = Math.max(p * (1 - p), 1e-6);
        for (let a = 0; a < k; a++) {
          g[a] += row[a] * (y[i] - p);
          for (let c = 0; c < k; c++) A[a][c] += row[a] * w * row[c];
        }
      });
      for (let a = 0; a < k; a++) {
        A[a][a] += ridge;
        g[a] -= ridge * beta[a];
      }
      const step = solve(A, g);
      beta = beta.map((v, j) => v + step[j]);
      if (Math.max(...step.map(Math.abs)) < 1e-10) break;
    }
    return beta;
  }
  function sigmoid(beta, x) {
    const z = x.reduce((s, v, j) => s + v * beta[j], 0);
    return 1 / (1 + Math.exp(-clamp(z, -30, 30)));
  }

  // --- protocol facts

  function nameStem(name) {
    const cleaned = name
      .toLowerCase()
      .replace(/[^a-z0-9 ]/g, ' ')
      .replace(/\s+/g, ' ')
      .trim()
      .replace(/\s+(v\d+(\.\d+)?|\d+\.\d+)$/, '');
    return cleaned.split(' ')[0];
  }
  const BRIDGE_CATEGORIES = new Set(['Bridge', 'Canonical Bridge', 'Cross Chain Bridge']);
  const STAKING_CATEGORIES = new Set(['Liquid Staking', 'Liquid Restaking', 'Restaked BTC']);
  const PRODUCT_WORD = /\b(wrapped|staked|staking)\b/i;
  const VERSION_TAIL = /\s(V\d+(\.\d+)?|v\d+(\.\d+)?|\d+\.\d+)$/;

  function asideReason(p) {
    if (BRIDGE_CATEGORIES.has(p.category ?? '')) return 'out-bridge';
    if (STAKING_CATEGORIES.has(p.category ?? '')) return 'out-liquid-staking';
    if (p.category === 'CEX') return 'out-exchange';
    if (PRODUCT_WORD.test(p.name)) return 'out-wrapped';
    if (VERSION_TAIL.test(p.name)) return 'out-versioned';
    return null;
  }

  /** The page's facts, rebuilt from the data.js tuples in the shipped order. */
  function factsFromData(data) {
    const asOf = new Date(`${data.meta.as_of}T00:00:00Z`).getTime();
    const protocols = data.protocols.map((t) => ({
      slug: t[0], name: t[1], category: t[2], chains: t[3], tvl_usd: t[4],
      change_7d: t[5], mcap_usd: t[6], listed_at: t[7], gecko_id: t[8] ? 'g' : null, symbol: null,
    }));
    const stems = protocols.map((p) => nameStem(p.name));
    const stemRecords = new Map();
    const stemCounts = new Map();
    const stemPriced = new Map();
    protocols.forEach((p, i) => {
      stemCounts.set(stems[i], (stemCounts.get(stems[i]) ?? 0) + 1);
      if (data.protocols[i][8]) stemRecords.set(stems[i], (stemRecords.get(stems[i]) ?? 0) + 1);
      if ((p.mcap_usd ?? 0) > 0) stemPriced.set(stems[i], (stemPriced.get(stems[i]) ?? 0) + 1);
    });
    return protocols.map((p, i) => {
      const t = data.protocols[i];
      const ageDays = p.listed_at === null ? null : Math.round((asOf - new Date(`${p.listed_at}T00:00:00Z`).getTime()) / DAY_MS);
      const selfRecords = t[8] === 1;
      return {
        protocol: p,
        ageDays,
        ageYears: ageDays === null ? null : ageDays / 365.25,
        recordsToken: selfRecords,
        kin: (stemRecords.get(stems[i]) ?? 0) > (selfRecords ? 1 : 0),
        stemCount: stemCounts.get(stems[i]) ?? 1,
        kinPriced: (stemPriced.get(stems[i]) ?? 0) > ((p.mcap_usd ?? 0) > 0 ? 1 : 0),
        aside: asideReason(p),
        watchlist: t[9] === 1,
      };
    });
  }

  function growthScale(facts) {
    const dated = facts.filter((f) => f.ageDays !== null).map((f) => f.protocol.change_7d ?? 0);
    const lo = quantile(dated, 0.025);
    const hi = quantile(dated, 0.975);
    return { lo, hi, winsor: (change) => clamp(change ?? 0, lo, hi) };
  }

  // --- the value model


  function valueDesign(pool, growth) {
    const centre = median(pool.map((f) => growth.winsor(f.protocol.change_7d)));
    const placebo = new Map();
    pool.forEach((f, i) => placebo.set(f.protocol.slug, growth.winsor(pool[(i + 37) % pool.length].protocol.change_7d) / 10));
    const design = {
      column(term, f) {
        switch (term) {
          case 'size': return Math.log(f.protocol.tvl_usd / 1e8);
          case 'family': return f.kin ? 1 : 0;
          case 'growth': return growth.winsor(f.protocol.change_7d) / 10;
          case 'age': return f.ageYears ?? 0;
          case 'chains': return Math.log(f.protocol.chains.length);
          case 'relmom': return (growth.winsor(f.protocol.change_7d) - centre) / 10;
          case 'placebo': return placebo.get(f.protocol.slug) ?? 0;
          default: return 0;
        }
      },
    };
    return { design, centre };
  }

  function fitValue(rows, terms, design, categoryK) {
    const cols = terms.filter((t) => t !== 'category');
    const X = rows.map((f) => [1, ...cols.map((t) => design.column(t, f))]);
    const y = rows.map((f) => Math.log(f.protocol.mcap_usd));
    const beta = ols(X, y);
    const offsets = new Map();
    if (terms.includes('category')) {
      const resid = rows.map((f, i) => y[i] - X[i].reduce((s, x, j) => s + x * beta[j], 0));
      const sum = new Map();
      const n = new Map();
      rows.forEach((f, i) => {
        const c = f.protocol.category ?? '';
        sum.set(c, (sum.get(c) ?? 0) + resid[i]);
        n.set(c, (n.get(c) ?? 0) + 1);
      });
      for (const [c, s] of sum) {
        const count = n.get(c);
        offsets.set(c, clamp((s / count) * (count / (count + categoryK)), -Math.log(4), Math.log(4)));
      }
    }
    const flatMultiple = median(rows.map((r) => r.protocol.mcap_usd / r.protocol.tvl_usd));
    return {
      beta,
      offsets,
      predict(f) {
        if (cols.length === 0 && !terms.includes('category')) return flatMultiple * f.protocol.tvl_usd;
        const x = [1, ...cols.map((t) => design.column(t, f))];
        const base = x.reduce((s, v, j) => s + v * beta[j], 0);
        return Math.exp(base + (offsets.get(f.protocol.category ?? '') ?? 0));
      },
    };
  }


  // The page refits the published model; the checksum proves the refit matches.
  const keptTerms = (pub) => pub.terms.filter((t) => t.kept && t.name !== 'flat median multiple' && t.name !== 'base rate of peers').map((t) => t.name);

  function fitValueModel(facts, growth, pub) {
    const pool = facts.filter((f) => f.recordsToken && (f.protocol.mcap_usd ?? 0) > 0 && f.ageDays !== null);
    const { design, centre } = valueDesign(pool, growth);
    const kept = keptTerms(pub);
    const keptK = pub.k_shrinkage;
    const finalFit = fitValue(pool, kept, design, keptK);
    const looPredictions = {};
    const looResid = [];
    pool.forEach((f, i) => {
      const pred = fitValue(pool.filter((_, j) => j !== i), kept, design, keptK).predict(f);
      looPredictions[f.protocol.slug] = pred;
      looResid.push(Math.log(f.protocol.mcap_usd) - Math.log(pred));
    });
    const bandQuantiles = {
      p10: quantile(looResid, 0.1),
      p25: quantile(looResid, 0.25),
      p75: quantile(looResid, 0.75),
      p90: quantile(looResid, 0.9),
    };
    const rand = mulberry32(BOOTSTRAP_SEED);
    const samples = finalFit.beta.map(() => []);
    for (let b = 0; b < BOOTSTRAP_REFITS; b++) {
      const sample = Array.from({ length: pool.length }, () => pool[Math.floor(rand() * pool.length)]);
      const fit = fitValue(sample, kept, design, keptK);
      fit.beta.forEach((v, j) => samples[j].push(v));
    }
    const offsetsRecord = {};
    for (const [c, v] of finalFit.offsets) offsetsRecord[c] = v;
    return {
      terms: kept,
      beta: finalFit.beta,
      columns: ['intercept', ...kept.filter((t) => t !== 'category')],
      categoryK: keptK,
      categoryOffsets: offsetsRecord,
      baseline: { testA: pub.baseline.a, testB: pub.baseline.b },
      miss: { testA: pub.miss.a, testB: pub.miss.b },
      bandQuantiles,
      betaSe: finalFit.beta.map((_, j) => stdDev(samples[j])),
      poolSize: pool.length,
      looPredictions,
      design,
    };
  }

  function launchValueParts(model, growth, f) {
    const steps = [];
    steps.push({ label: 'curve at $100M of TVL', factor: Math.exp(model.beta[0]), note: `fitted on ${model.poolSize} priced tokens` });
    model.columns.slice(1).forEach((name, j) => {
      steps.push({
        label: `${name} term`,
        factor: Math.exp(model.beta[j + 1] * model.design.column(name, f)),
        note: `coefficient ${model.beta[j + 1].toFixed(3)} ± ${model.betaSe[j + 1].toFixed(3)}`,
      });
    });
    if (model.terms.includes('category')) {
      steps.push({
        label: 'category offset',
        factor: Math.exp(model.categoryOffsets[f.protocol.category ?? ''] ?? 0),
        note: `${f.protocol.category ?? 'uncategorised'}, shrunk with K = ${model.categoryK}`,
      });
    }
    return steps;
  }

  function launchValue(model, growth, f) {
    return launchValueParts(model, growth, f).reduce((s, step) => s * step.factor, 1);
  }

  // --- the odds model


  function shrunkCategoryRates(rows) {
    const sum = new Map();
    const n = new Map();
    rows.forEach((f) => {
      const c = f.protocol.category ?? '';
      sum.set(c, (sum.get(c) ?? 0) + (f.recordsToken ? 1 : 0));
      n.set(c, (n.get(c) ?? 0) + 1);
    });
    const base = rows.reduce((s, f) => s + (f.recordsToken ? 1 : 0), 0) / rows.length;
    const out = new Map();
    for (const [c, s] of sum) out.set(c, (s + 10 * base) / (n.get(c) + 10));
    return out;
  }

  function fitOddsModel(facts, growth, pub) {
    const pool = facts.filter((f) => f.ageDays !== null);
    const y = pool.map((f) => (f.recordsToken ? 1 : 0));
    const baseRate = y.reduce((s, v) => s + v, 0) / y.length;
    const kept = keptTerms(pub);
    const ratesRecord = {};
    for (const [c, v] of shrunkCategoryRates(pool)) ratesRecord[c] = v;
    const column = (term, f) => {
      switch (term) {
        case 'age': return f.ageYears ?? 0;
        case 'family': return f.kin ? 1 : 0;
        case 'size': return Math.log(f.protocol.tvl_usd / 1e8);
        case 'growth': return growth.winsor(f.protocol.change_7d) / 10;
        case 'chains': return Math.log(f.protocol.chains.length);
        case 'catrate': return ratesRecord[f.protocol.category ?? ''] ?? baseRate;
        case 'stemcount': return Math.log(f.stemCount);
        case 'kinpriced': return f.kinPriced ? 1 : 0;
        default: return 0;
      }
    };
    const X = pool.map((f) => [1, ...kept.map((t) => column(t, f))]);
    const beta = logitFit(X, y);
    return {
      terms: kept,
      beta,
      columns: ['intercept', ...kept],
      baseline: { testA: pub.base_brier.a, testB: pub.base_brier.b },
      brier: { testA: pub.brier.a, testB: pub.brier.b },
      baseRate,
      categoryRates: ratesRecord,
      column,
      medianAgeYears: median(pool.map((f) => f.ageYears ?? 0)),
      poolSize: pool.length,
    };
  }

  function launchOdds(model, growth, f) {
    const aged = f.ageYears === null ? { ...f, ageYears: model.medianAgeYears } : f;
    const x = [1, ...model.terms.map((t) => model.column(t, aged))];
    return clamp(sigmoid(model.beta, x), 0.02, 0.97);
  }

  // The next-twelve-months hazard, derived from the fitted odds curve.
  function launchHazard12m(model, growth, f) {
    const age = f.ageYears ?? model.medianAgeYears;
    const raw = (a) => { const aged = { ...f, ageYears: a }; return sigmoid(model.beta, [1, ...model.terms.map((t) => model.column(t, aged))]); };
    const now = raw(age);
    const later = raw(age + 1);
    return clamp((later - now) / Math.max(1 - now, 1e-6), 0, 0.999);
  }

  function impliedValue(value, odds, growth, f) {
    return Math.max(1, Math.round(launchValue(value, growth, f) * launchOdds(odds, growth, f)));
  }

  function modelChecksum(value, odds) {
    const canon = [
      value.terms.join('+'),
      String(value.categoryK),
      ...value.beta.map((v) => v.toFixed(6)),
      ...[value.bandQuantiles.p10, value.bandQuantiles.p25, value.bandQuantiles.p75, value.bandQuantiles.p90].map((v) => v.toFixed(4)),
      odds.terms.join('+'),
      ...odds.beta.map((v) => v.toFixed(6)),
    ].join('|');
    let h = 0x811c9dc5;
    for (let i = 0; i < canon.length; i++) {
      h ^= canon.charCodeAt(i);
      h = Math.imul(h, 0x01000193);
    }
    return (h >>> 0).toString(16).padStart(8, '0');
  }

  // --- plans and verdicts

  const GAS_USD = {
    Ethereum: 3.2, Polygon: 0.02, Arbitrum: 0.1, Optimism: 0.08, Base: 0.05,
    Solana: 0.05, Avalanche: 0.25, Tron: 1.0, Sui: 0.01, Plasma: 0.05, Monad: 0.05, Ink: 0.05,
    Flare: 0.01, Stellar: 0.01, Bittensor: 0.1, 'World Chain': 0.05, 'Robinhood Chain': 0.05,
    Berachain: 0.05, Linea: 0.05, 'zkSync Era': 0.05,
    Mantle: 0.02, Near: 0.01, Aptos: 0.01,
  };
  const GAS_DEFAULT_USD = 0.5;
  const gasUsd = (chain) => GAS_USD[chain] ?? GAS_DEFAULT_USD;

  const ARCHETYPES = {
    'Risk Curators': ['Curated vault', 'Deposit the plan amount into {name}’s flagship curated vault on {chain} and hold the receipt token; note whether it earns points while held.', 'Route a second, smaller deposit to the vault’s largest market, so the wallet uses more than one of {name}’s markets.'],
    Lending: ['Supply & borrow', 'Supply the plan amount of the main asset to {name} on {chain}, unlevered.', 'Borrow a small amount against the supply once and re-supply it, then repay inside the week, so the wallet shows both sides of {name}’s market.'],
    Dexs: ['Liquidity & swaps', 'Provide the plan amount as liquidity to {name}’s main pool on {chain}, split between its two assets as its docs direct.', 'Make two small swaps through {name} in the same week, so the wallet is a user, not only a depositor.'],
    CDP: ['Mint against collateral', 'Deposit collateral into {name} on {chain} and mint a little of its stablecoin against it, well inside the liquidation line.', 'Park the minted stablecoin in the savings or stability module {name} names, and hold both legs.'],
    RWA: ['Tokenised asset', 'Buy the plan amount of the tokenised real-world asset {name} issues on {chain} and hold it.', 'Hold the asset through one full distribution or attestation cycle, and use it as collateral only where {name} lists it.'],
    Yield: ['Yield vault', 'Deposit the plan amount into {name}’s flagship vault on {chain} and hold the vault share.', 'Stake or re-deposit the vault share where {name} lists a boost, never looped more than once.'],
    'Onchain Capital Allocator': ['Allocator vault', 'Deposit the plan amount into {name}’s allocator vault on {chain}; the vault routes it among its own strategies.', 'Switch on the vault’s auto-compound or rebalancing option if offered, and leave routing to the allocator.'],
    'Basis Trading': ['Basis position', 'Open {name}’s basis position with the plan amount as margin on {chain}, at its smallest allowed size.', 'Rebalance weekly against its funding print, keeping the hedge matched to the spot leg.'],
    Restaking: ['Restaking deposit', 'Stake or restake the plan amount through {name} on {chain} and hold the receipt token.', 'Pick one operator or strategy inside {name} and stay with it; do not chase rotating boosts.'],
    Chain: ['Native chain activity', 'Bridge the plan amount to the chain {name} tracks and use its native apps — a swap, a lend and a stake — inside the first week.', 'Keep a weekly transaction cadence on the chain: small amounts, real applications only.'],
    Derivatives: ['Derivatives margin', 'Deposit the plan amount as margin with {name} on {chain} and open its smallest position.', 'Roll or re-open a minimal position weekly; the point is a real trading record, not profit.'],
    Payments: ['Payments flow', 'Route a real payment of the plan amount through {name} on {chain} to a second wallet of yours.', 'Repeat a smaller payment weekly, so the wallet shows a payments history, not one transfer.'],
    'Prediction Market': ['Prediction book', 'Take small positions totalling the plan amount, spread over {name}’s most liquid markets on {chain}.', 'Add one new market a week and let positions settle; a settled record is the farm.'],
    Indexes: ['Index basket', 'Buy the plan amount of {name}’s index product on {chain} and hold the basket token.', 'Rebalance once, midway, if the index itself rebalances in that window.'],
    'Leveraged Farming': ['Leveraged farm', 'Deposit the plan amount into {name}’s main farm on {chain} at its lowest leverage; leverage is not the farm.', 'Harvest or compound the farm’s rewards weekly; never raise the leverage to chase them.'],
  };
  const DEFAULT_ARCHETYPE = ['Core product', 'Use {name}’s main product on {chain} with the plan amount, just as its docs describe a first position.', 'Use a second surface of {name} — another market, vault or pool — once, so the wallet is a user, not a passer-by.'];

  function archetypeFor(category) {
    let t = ARCHETYPES[category ?? ''];
    if (category === 'CDP Manager') t = ARCHETYPES.CDP;
    else if (category === 'Yield Aggregator') t = ARCHETYPES.Yield;
    else if (category === 'Collateral Markets' || category === 'Collateral Management' || category === 'Staking Pool') t = ARCHETYPES.Restaking;
    else if (category === 'Options' || category === 'Options Vault' || category === 'Interest Rate Derivatives') t = ARCHETYPES.Derivatives;
    else if (category === 'Crypto Card Issuer') t = ARCHETYPES.Payments;
    else if (category === 'Farm') t = ARCHETYPES['Leveraged Farming'];
    const a = t ?? DEFAULT_ARCHETYPE;
    return { label: a[0], core: a[1], deepen: a[2] };
  }

  function sizeDeposit(ticketUsd, tvlUsd) {
    return Math.min(ticketUsd, Math.max(250, 0.005 * tvlUsd));
  }

  function verdictFor(impliedUsd, tvlUsd, feesUsd, hours, scenario) {
    const at = (ticket) => {
      const deposit = sizeDeposit(ticket, tvlUsd);
      const slice = impliedUsd * scenario.drop_share * (deposit / (tvlUsd + deposit));
      const opportunity = deposit * scenario.tbill_rate * (scenario.horizon_weeks / 52);
      const net = slice - feesUsd - opportunity;
      return {
        deposit_usd: deposit,
        slice_usd: slice,
        fees_usd: feesUsd,
        opportunity_usd: opportunity,
        net_usd: net,
        net_per_hour: hours > 0 ? net / hours : 0,
        verdict: net <= 0 ? 'SKIP' : net / hours >= scenario.time_value_usd ? 'FARM' : 'MARGINAL',
      };
    };
    const here = at(scenario.ticket_usd);
    let breakEven = null;
    for (let ticket = 100; ticket <= 5_000_000; ticket *= 1.25) {
      if (at(ticket).verdict === 'FARM') {
        breakEven = Math.round(ticket);
        break;
      }
    }
    return { ...here, break_even_usd: breakEven };
  }

  const money = (n) => (n >= 100 ? `$${Math.round(n).toLocaleString('en-US')}` : `$${n.toFixed(2)}`);

  function farmPlan(f, impliedUsd, scenario) {
    const p = f.protocol;
    const chain = p.chains[0] ?? 'Ethereum';
    const gas = gasUsd(chain);
    const arch = archetypeFor(p.category);
    const weeks = scenario.horizon_weeks;
    const deposit = sizeDeposit(scenario.ticket_usd, p.tvl_usd);
    const fill = (t) => t.replaceAll('{name}', p.name).replaceAll('{chain}', chain);
    const raw = [
      ['SETUP', `Set up a wallet on ${chain} used only for this farm (hardware-backed is best), seed phrase offline; never reuse a wallet that holds other positions.`, 1, 10],
      ['VERIFY', `Reach ${p.name} from its official listing and match contract addresses against its own docs before signing; never sign an approval from a link in a direct message.`, 0, 8],
      ['FUND', `Move the ${money(deposit)} plan deposit to ${chain} from an exchange that supports it, or bridge it with a large, well-used bridge; test with a small amount first if the route is new.`, 1 + gas, 12],
      ['RISK', `Read ${p.name}’s strategy and risk pages end to end: the deposit is the capital at risk, no token is promised, and this plan prices its record, not a forecast.`, 0, 10],
      ['CORE', fill(arch.core), 3 * gas, 15],
      ['DEEPEN', fill(arch.deepen), 2 * gas, 10],
      ['CADENCE', `Touch the position weekly for ${weeks} weeks — a top-up, a claim or a vote — so the wallet shows steady use of ${p.name}, not one deposit.`, gas * weeks, 5 * weeks],
      ['WATCH', `Exit rule, checked weekly: withdraw if ${p.name}’s TVL prints below ${money(p.tvl_usd * 0.83)} (17% under today’s ${money(p.tvl_usd)}), if withdrawals pause, or if the team says a snapshot has been taken.`, 0, 5 * weeks],
      ['RECORD', 'Keep a ledger from the first transaction: date, hash, asset, amount, and the dollar value of every deposit, top-up, claim and withdrawal; a claim may ask the wallet to prove its history, and a drop is taxable income in many places.', 0, 10],
    ];
    const steps = raw.map(([tag, text, cost_usd, minutes]) => ({ tag, text, cost_usd, minutes }));
    const fees = steps.reduce((sum, st) => sum + st.cost_usd, 0);
    const hours = steps.reduce((sum, st) => sum + st.minutes, 0) / 60;
    const verdict = verdictFor(impliedUsd, p.tvl_usd, fees, hours, scenario);
    steps.push({
      tag: 'BUDGET',
      text:
        `Budget at this scenario: the modelled drop is ${money(verdict.slice_usd)} on a ${money(verdict.deposit_usd)} deposit over ${weeks} weeks; ` +
        `fees of ${money(verdict.fees_usd)} and ${money(verdict.opportunity_usd)} of T-bill interest forgone leave a net of ${money(verdict.net_usd)} ` +
        `for ${hours.toFixed(1)} hours of hands-on work — ${money(verdict.net_per_hour)} an hour. ` +
        (verdict.break_even_usd !== null
          ? `It pays from a ${money(verdict.break_even_usd)} ticket at this wage.`
          : 'No ticket size pays at this wage and drop share.'),
      cost_usd: 0,
      minutes: 0,
    });
    return { archetype: arch.label, steps, fees_usd: fees, hours, verdict };
  }

  function stepText(step) {
    const cost = step.cost_usd === 0 ? 'Cost: free' : `Cost: ${money(step.cost_usd)}`;
    const time = step.minutes === 0 ? 'Time: none' : step.minutes >= 60 ? `Time: ${(step.minutes / 60).toFixed(1)} hours` : `Time: ${step.minutes} minutes`;
    return `${step.tag} · ${step.text} ${cost}. ${time}.`;
  }

  // --- the ledger and the board

  const LEDGER_LABELS = {
    'ranked-watchlist': 'Ranked · watchlist',
    'ranked-off-list': 'Ranked · above the floor',
    'ranked-early': 'Ranked · early',
    'token-priced': 'Records a token · priced',
    'token-no-cap': 'Records a token · no cap',
    'out-bridge': 'Set aside · bridge',
    'out-liquid-staking': 'Set aside · liquid staking',
    'out-exchange': 'Set aside · exchange',
    'out-wrapped': 'Set aside · wrapped or staked product',
    'out-versioned': 'Set aside · versioned name',
  };

  function ledgerOf(facts, floorUsd) {
    const counts = new Map();
    const badge = new Map();
    const bump = (key) => counts.set(key, (counts.get(key) ?? 0) + 1);
    for (const f of facts) {
      if (f.recordsToken) {
        bump((f.protocol.mcap_usd ?? 0) > 0 ? 'token-priced' : 'token-no-cap');
      } else if (f.aside !== null) {
        bump(f.aside);
      } else if (f.watchlist) {
        bump('ranked-watchlist');
        badge.set(f.protocol.slug, 'watchlist');
      } else if (f.protocol.tvl_usd >= floorUsd) {
        bump('ranked-off-list');
        badge.set(f.protocol.slug, 'off-list');
      } else {
        bump('ranked-early');
        badge.set(f.protocol.slug, 'early');
      }
    }
    const groups = Object.keys(LEDGER_LABELS)
      .filter((k) => (counts.get(k) ?? 0) > 0)
      .map((k) => ({ key: k, label: LEDGER_LABELS[k], count: counts.get(k) }));
    return { groups, badge };
  }

  function buildBoard(facts, value, odds, growth, scenario) {
    const ranked = facts.filter((f) => !f.recordsToken && f.aside === null);
    const priced = ranked.map((f) => {
      const launch = launchValue(value, growth, f);
      const o = launchOdds(odds, growth, f);
      const implied = Math.max(1, Math.round(launch * o));
      return { f, launch, odds: o, implied };
    });
    priced.sort((a, b) => b.implied - a.implied || b.f.protocol.tvl_usd - a.f.protocol.tvl_usd || (a.f.protocol.slug < b.f.protocol.slug ? -1 : 1));
    const pool = facts.filter((f) => f.recordsToken && (f.protocol.mcap_usd ?? 0) > 0 && f.ageDays !== null);
    const { design } = valueDesign(pool, growth);
    const rand = mulberry32(BOOTSTRAP_SEED + 1);
    const rankLists = new Map(priced.map((r) => [r.f.protocol.slug, []]));
    for (let b = 0; b < BOOTSTRAP_REFITS; b++) {
      const sample = Array.from({ length: pool.length }, () => pool[Math.floor(rand() * pool.length)]);
      const fit = fitValue(sample, value.terms, design, value.categoryK);
      const boot = priced.map((r) => ({ slug: r.f.protocol.slug, v: fit.predict(r.f) * r.odds, tvl: r.f.protocol.tvl_usd }));
      boot.sort((a, c) => c.v - a.v || c.tvl - a.tvl || (a.slug < c.slug ? -1 : 1));
      boot.forEach((r, i) => rankLists.get(r.slug).push(i + 1));
    }
    const rows = priced.map((r, i) => {
      const rng = (q) => Math.max(1, Math.round(r.launch * Math.exp(q) * r.odds));
      const plan = farmPlan(r.f, r.implied, scenario);
      const ranks = rankLists.get(r.f.protocol.slug);
      return {
        slug: r.f.protocol.slug,
        name: r.f.protocol.name,
        rank: i + 1,
        implied_value_usd: r.implied,
        farm_steps: plan.steps.map(stepText),
        category: r.f.protocol.category,
        chains: r.f.protocol.chains,
        tvl_usd: r.f.protocol.tvl_usd,
        change_7d: r.f.protocol.change_7d,
        age_days: r.f.ageDays,
        launch_value_usd: Math.round(r.launch),
        odds: Math.round(r.odds * 1000) / 1000,
        hazard_12m: Math.round(launchHazard12m(odds, growth, r.f) * 1000) / 1000,
        drop_if_launches_usd: Math.round(r.launch * scenario.drop_share * (plan.verdict.deposit_usd / (r.f.protocol.tvl_usd + plan.verdict.deposit_usd))),
        range_2575: [rng(value.bandQuantiles.p25), rng(value.bandQuantiles.p75)],
        range_1090: [rng(value.bandQuantiles.p10), rng(value.bandQuantiles.p90)],
        rank_range: [quantile(ranks, 0.25), quantile(ranks, 0.75)],
        badge: r.f.watchlist ? 'watchlist' : 'off-list',
        archetype: plan.archetype,
        plan_steps: plan.steps.length,
        plan_hours: Math.round(plan.hours * 10) / 10,
        verdict: plan.verdict.verdict,
        net_usd: Math.round(plan.verdict.net_usd),
        net_per_hour: Math.round(plan.verdict.net_per_hour * 100) / 100,
        break_even_usd: plan.verdict.break_even_usd,
      };
    });
    return { rows, totalImplied: rows.reduce((s, r) => s + r.implied_value_usd, 0) };
  }

  return {
    DEFAULT_SCENARIO, factsFromData, growthScale, fitValueModel, fitOddsModel,
    launchValue, launchValueParts, launchOdds, launchHazard12m, impliedValue, modelChecksum,
    verdictFor, farmPlan, ledgerOf, buildBoard,
  };
})();
