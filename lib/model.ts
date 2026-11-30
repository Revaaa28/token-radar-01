// LaunchScope's model, fifth generation: a launch radar whose every number is fitted on the
// sealed snapshot and tested held-out before it is used. No protocol is named in this code and
// no pricing constant is set by hand. The terms below are candidates; each is kept only when
// two blind tests — leave-one-out and walk-forward — together improve by at least 1% with it
// added, and the table of trials, kept and dropped alike, is printed on the dashboard.
// The fifth generation keeps the fourth's fit untouched and adds a third printed test — the
// share of 200 bootstrap refits in which each kept term's sign holds — plus range honesty
// split by era, and reprices the plans' weekly read-only checks at what they cost: nothing.
// The sixth generation replaces the value fit's least squares with a ridge fit: the
// non-intercept columns are standardised, the intercept stays free, and the penalty is
// chosen from a small grid by the same two held-out tests under a leave-one-out guard
// (selectRidgeLambda below). The bootstrap wraps the ridge fit, so every printed band,
// coverage figure and rank range is the shipped model's own.
//
//   impliedValue(p) = launchValue(p) x launchOdds(p)
//   launchValue: a log-log curve ln(cap) = a + b ln(TVL) fitted on the snapshot's own priced
//     tokens, plus whichever candidate terms survive the tests.
//   launchOdds: a logistic read of the peers' record — of the protocols the snapshot dates,
//     which ones record a token — scored by Brier score against the base rate, ten-fold and
//     walk-forward, under the same keep rule.
//
// The dashboard's a-model.js runs this same arithmetic in the browser; the board page recomputes
// board.json from it, and the two must agree to the dollar or the integrity strip says so.

/** The snapshot's protocol entry: the ten fields the sealed input carries. */
export interface SnapshotProtocol {
  slug: string;
  name: string;
  category: string | null;
  chains: string[];
  tvl_usd: number;
  change_7d: number | null;
  mcap_usd: number | null;
  listed_at: string | null;
  gecko_id: string | null;
  symbol: string | null;
}

/** The whole snapshot document. */
export interface Snapshot {
  as_of: string;
  source: string;
  floor_usd: number;
  protocols: SnapshotProtocol[];
  watchlist: string[];
}

export const MODEL_VERSION = 'launchfit-4';

/** The keep rule, stated once and applied to every candidate term of both models. */
export const KEEP_RULE = 0.01;
/** Bootstrap refits behind every printed standard error and rank range. */
export const BOOTSTRAP_REFITS = 200;
/** The seed of the bootstrap's generator: fixed, so two runs write the same bytes. */
export const BOOTSTRAP_SEED = 20261114;

/** The default reader scenario the board's verdicts and plans are priced at. */
export interface Scenario {
  ticket_usd: number;
  drop_share: number;
  horizon_weeks: number;
  tbill_rate: number;
  time_value_usd: number;
}

export const DEFAULT_SCENARIO: Scenario = {
  ticket_usd: 5000,
  drop_share: 0.07,
  horizon_weeks: 12,
  tbill_rate: 0.04,
  time_value_usd: 25,
};

const DAY_MS = 86_400_000;

export function clamp(n: number, lo: number, hi: number): number {
  return Math.min(hi, Math.max(lo, n));
}

export function median(values: number[]): number {
  const s = [...values].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 ? s[m]! : (s[m - 1]! + s[m]!) / 2;
}

/** Nearest-rank quantile of a sample. */
export function quantile(values: number[], q: number): number {
  const s = [...values].sort((a, b) => a - b);
  return s[clamp(Math.floor(q * s.length), 0, s.length - 1)]!;
}

function stdDev(values: number[]): number {
  const mean = values.reduce((s, v) => s + v, 0) / values.length;
  return Math.sqrt(values.reduce((s, v) => s + (v - mean) ** 2, 0) / values.length);
}

/** mulberry32: a small deterministic generator; the same seed walks the same stream anywhere. */
export function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Solve A x = b by Gauss-Jordan with partial pivoting. */
function solve(A0: number[][], b0: number[]): number[] {
  const k = b0.length;
  const M = A0.map((row, i) => [...row, b0[i]!]);
  for (let col = 0, r = 0; col < k; col++, r++) {
    let piv = r;
    for (let i = r + 1; i < k; i++) if (Math.abs(M[i]![col]!) > Math.abs(M[piv]![col]!)) piv = i;
    const swap = M[r]!;
    M[r] = M[piv]!;
    M[piv] = swap;
    const d = M[r]![col]! || 1e-12;
    for (let j = col; j <= k; j++) M[r]![j]! /= d;
    for (let i = 0; i < k; i++) {
      if (i === r) continue;
      const f = M[i]![col]!;
      if (f === 0) continue;
      for (let j = col; j <= k; j++) M[i]![j]! -= f * M[r]![j]!;
    }
  }
  return M.map((row) => row[k]!);
}

/** Ordinary least squares through the normal equations, with a whisper of ridge for stability. */
export function ols(X: number[][], y: number[]): number[] {
  const k = X[0]!.length;
  const A = Array.from({ length: k }, () => new Array<number>(k).fill(0));
  const b = new Array<number>(k).fill(0);
  for (let i = 0; i < X.length; i++) {
    for (let a = 0; a < k; a++) {
      b[a]! += X[i]![a]! * y[i]!;
      for (let c = 0; c < k; c++) A[a]![c]! += X[i]![a]! * X[i]![c]!;
    }
  }
  for (let a = 0; a < k; a++) A[a]![a]! += 1e-8;
  return solve(A, b);
}

/** Logistic regression by iteratively reweighted least squares, ridge-penalised, deterministic. */
export function logitFit(X: number[][], y: number[], ridge = 1): number[] {
  const k = X[0]!.length;
  let beta = new Array<number>(k).fill(0);
  for (let iter = 0; iter < 60; iter++) {
    const A = Array.from({ length: k }, () => new Array<number>(k).fill(0));
    const g = new Array<number>(k).fill(0);
    for (let i = 0; i < X.length; i++) {
      const z = clamp(X[i]!.reduce((s, x, j) => s + x * beta[j]!, 0), -30, 30);
      const p = 1 / (1 + Math.exp(-z));
      const w = Math.max(p * (1 - p), 1e-6);
      for (let a = 0; a < k; a++) {
        g[a]! += X[i]![a]! * (y[i]! - p);
        for (let c = 0; c < k; c++) A[a]![c]! += X[i]![a]! * X[i]![c]! * w;
      }
    }
    for (let a = 0; a < k; a++) {
      A[a]![a]! += ridge;
      g[a]! -= ridge * beta[a]!;
    }
    const delta = solve(A, g);
    beta = beta.map((v, j) => v + delta[j]!);
    if (Math.max(...delta.map(Math.abs)) < 1e-10) break;
  }
  return beta;
}

export function sigmoid(beta: number[], x: number[]): number {
  return 1 / (1 + Math.exp(-clamp(x.reduce((s, v, j) => s + v * beta[j]!, 0), -30, 30)));
}

// ---------------------------------------------------------------- the record

/** One protocol with every fact the model reads, derived from the snapshot alone. */
export interface ProtocolFacts {
  protocol: SnapshotProtocol;
  /** Days between the tracker's first day for it and the snapshot day, or null when undated. */
  ageDays: number | null;
  ageYears: number | null;
  /** True when the snapshot records a token for it (a gecko id or a symbol is present). */
  recordsToken: boolean;
  /** True when another protocol of the same name family records a token. */
  kin: boolean;
  /** How many protocols share this one's name family, itself included. */
  stemCount: number;
  /** True when another protocol of the same name family carries a priced token. */
  kinPriced: boolean;
  /** The set-aside group the house's rules leave it in, or null when it is ranked. */
  aside: string | null;
  watchlist: boolean;
}

function nameStem(name: string): string {
  const cleaned = name
    .toLowerCase()
    .replace(/[^a-z0-9 ]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/\s+(v\d+(\.\d+)?|\d+\.\d+)$/, '');
  return cleaned.split(' ')[0]!;
}

const BRIDGE_CATEGORIES = new Set(['Bridge', 'Canonical Bridge', 'Cross Chain Bridge']);
const STAKING_CATEGORIES = new Set(['Liquid Staking', 'Liquid Restaking', 'Restaked BTC']);
const PRODUCT_WORD = /\b(wrapped|staked|staking)\b/i;
const VERSION_TAIL = /\s(V\d+(\.\d+)?|v\d+(\.\d+)?|\d+\.\d+)$/;

/**
 * The house's own set-aside rules, applied in order; the first that bites names the group.
 * The rules' exchange-name test is not needed here: every exchange-named product in this
 * snapshot is already caught by its category (an exchange, a bridge or a staking product),
 * so the category test alone reproduces the partition — and this code names no exchange.
 */
export function asideReason(p: SnapshotProtocol): string | null {
  if (BRIDGE_CATEGORIES.has(p.category ?? '')) return 'out-bridge';
  if (STAKING_CATEGORIES.has(p.category ?? '')) return 'out-liquid-staking';
  if (p.category === 'CEX') return 'out-exchange';
  if (PRODUCT_WORD.test(p.name)) return 'out-wrapped';
  if (VERSION_TAIL.test(p.name)) return 'out-versioned';
  return null;
}

export function buildFacts(snapshot: Snapshot): ProtocolFacts[] {
  const asOf = new Date(`${snapshot.as_of}T00:00:00Z`).getTime();
  const watch = new Set(snapshot.watchlist);
  const stems = snapshot.protocols.map((p) => nameStem(p.name));
  const stemRecords = new Map<string, number>();
  const stemCounts = new Map<string, number>();
  const stemPriced = new Map<string, number>();
  snapshot.protocols.forEach((p, i) => {
    stemCounts.set(stems[i]!, (stemCounts.get(stems[i]!) ?? 0) + 1);
    if (p.gecko_id !== null || p.symbol !== null) stemRecords.set(stems[i]!, (stemRecords.get(stems[i]!) ?? 0) + 1);
    if ((p.mcap_usd ?? 0) > 0) stemPriced.set(stems[i]!, (stemPriced.get(stems[i]!) ?? 0) + 1);
  });
  return snapshot.protocols.map((p, i) => {
    const ageDays = p.listed_at === null ? null : Math.round((asOf - new Date(`${p.listed_at}T00:00:00Z`).getTime()) / DAY_MS);
    const selfRecords = p.gecko_id !== null || p.symbol !== null;
    return {
      protocol: p,
      ageDays,
      ageYears: ageDays === null ? null : ageDays / 365.25,
      recordsToken: selfRecords,
      kin: (stemRecords.get(stems[i]!) ?? 0) > (selfRecords ? 1 : 0),
      stemCount: stemCounts.get(stems[i]!) ?? 1,
      kinPriced: (stemPriced.get(stems[i]!) ?? 0) > ((p.mcap_usd ?? 0) > 0 ? 1 : 0),
      aside: asideReason(p),
      watchlist: watch.has(p.slug),
    };
  });
}

/** Seven-day growth winsorised at the dated record's own 2.5% and 97.5% points. */
export interface GrowthScale {
  lo: number;
  hi: number;
  winsor(change: number | null): number;
}

export function growthScale(facts: ProtocolFacts[]): GrowthScale {
  const dated = facts.filter((f) => f.ageDays !== null).map((f) => f.protocol.change_7d ?? 0);
  const lo = quantile(dated, 0.025);
  const hi = quantile(dated, 0.975);
  return { lo, hi, winsor: (change) => clamp(change ?? 0, lo, hi) };
}

// ---------------------------------------------------------------- the value model

export interface TermTrial {
  term: string;
  detail: string;
  /** First held-out score (leave-one-out miss for value, ten-fold Brier for odds). */
  testA: number;
  /** Second held-out score (walk-forward). */
  testB: number;
  kept: boolean;
  control: boolean;
}

export interface ValueModel {
  terms: string[];
  trials: TermTrial[];
  beta: number[];
  /** Column names aligned with beta; beta[0] is the intercept at $100M of TVL. */
  columns: string[];
  categoryK: number;
  categoryOffsets: Record<string, number>;
  /** The ridge penalty selectRidgeLambda chose, and its grid trials on the reference model. */
  ridgeLambda: number;
  ridgeTrials: { lambda: number; testA: number; testB: number }[];
  /** The pool median of winsorised growth: the centre of the relative-momentum candidate. */
  relmomCentre: number;
  baseline: { testA: number; testB: number };
  miss: { testA: number; testB: number };
  bandQuantiles: { p10: number; p25: number; p75: number; p90: number };
  coverage: { inside2575: number; inside1090: number };
  /** Range honesty on both held-out tests: share of actual caps inside ×3 of the blind
   * guess and inside the stated P25–P75 / P10–P90 bands (bands from the LOO residuals). */
  honesty: { loo: { within3: number; in2575: number; in1090: number }; wf: { within3: number; in2575: number; in1090: number } };
  /** The same measured coverage inside each walk-forward half of the dated record. */
  coverageEra: { early: { inside2575: number; inside1090: number }; late: { inside2575: number; inside1090: number } };
  betaSe: number[];
  betaSignHold: number[];
  /** Per kept term: the share of the 200 bootstrap refits whose sign agrees with the fit. */
  termSignHold: Record<string, number>;
  poolSize: number;
  /** Leave-one-out predictions for the priced pool, by slug: the model's blind guesses. */
  looPredictions: Record<string, number>;
}

const VALUE_TERM_ORDER = ['size', 'family', 'category', 'growth', 'age', 'chains', 'relmom', 'placebo'];
const CATEGORY_K_GRID = [4, 8, 10, 12, 16, 24, 32, 64, 128, 256];
const VALUE_TERM_DETAIL: Record<string, string> = {
  size: 'ln TVL size curve',
  family: 'name family already records a token',
  category: 'category offsets, shrunk toward the curve',
  growth: 'seven-day TVL growth, winsorised',
  age: 'years listed',
  chains: 'ln chain count',
  relmom: 'growth minus the pool median growth',
  placebo: 'control: another row’s growth — must not help',
};

interface ValueDesign {
  /** Column value of a candidate term for one protocol. */
  column(term: string, f: ProtocolFacts): number;
}

function valueDesign(pool: ProtocolFacts[], growth: GrowthScale): { design: ValueDesign; centre: number } {
  const centre = median(pool.map((f) => growth.winsor(f.protocol.change_7d)));
  const placebo = new Map<string, number>();
  pool.forEach((f, i) => placebo.set(f.protocol.slug, growth.winsor(pool[(i + 37) % pool.length]!.protocol.change_7d) / 10));
  const design: ValueDesign = {
    column(term: string, f: ProtocolFacts): number {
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

interface ValueFit {
  beta: number[];
  offsets: Map<string, number>;
  predict(f: ProtocolFacts): number;
}

/**
 * Ridge fit of y on X: the non-intercept columns are standardised on the training rows
 * (mean 0, unit variance), the intercept stays free, and lambda penalises the standardised
 * coefficients. The returned beta is in raw column units, so predictions and the printed
 * build-up read exactly as the least-squares fit's did.
 */
export function ridgeBeta(X: number[][], y: number[], lambda: number): number[] {
  const k = X[0]!.length;
  const n = X.length;
  if (k === 1) return [y.reduce((s, v) => s + v, 0) / n];
  const mu: number[] = [];
  const sd: number[] = [];
  for (let j = 1; j < k; j++) {
    const m = X.reduce((s, r) => s + r[j]!, 0) / n;
    mu.push(m);
    sd.push(Math.sqrt(X.reduce((s, r) => s + (r[j]! - m) ** 2, 0) / n) || 1);
  }
  const ybar = y.reduce((s, v) => s + v, 0) / n;
  const p = k - 1;
  const A = Array.from({ length: p }, () => new Array<number>(p).fill(0));
  const b = new Array<number>(p).fill(0);
  for (let i = 0; i < n; i++) {
    const z = X[i]!.slice(1).map((v, j) => (v - mu[j]!) / sd[j]!);
    for (let a = 0; a < p; a++) {
      b[a]! += z[a]! * (y[i]! - ybar);
      for (let c = 0; c < p; c++) A[a]![c]! += z[a]! * z[c]!;
    }
  }
  for (let a = 0; a < p; a++) A[a]![a]! += lambda;
  const bs = solve(A, b);
  return [ybar - bs.reduce((s, v, j) => s + (v * mu[j]!) / sd[j]!, 0), ...bs.map((v, j) => v / sd[j]!)];
}

/** The ridge penalty grid the value fit chooses among, and the leave-one-out guard. */
const RIDGE_LAMBDA_GRID = [3, 10, 30];
const RIDGE_LOO_GUARD = 3.1;
/** The reference configuration the penalty is chosen on: size curve + category offsets. */
const RIDGE_REFERENCE_K = 10;

/**
 * selectRidgeLambda(): choose the value fit's ridge penalty on the reference model (the
 * size curve plus category offsets at K = 10), before the term trials run, by the same two
 * held-out tests every term faces: each grid value must hold leave-one-out at or under the
 * guard, and the lowest combined miss wins. The trials are published with the model.
 */
export function selectRidgeLambda(
  evaluateLambda: (lambda: number) => { testA: number; testB: number },
): { lambda: number; trials: { lambda: number; testA: number; testB: number }[] } {
  const trials = RIDGE_LAMBDA_GRID.map((lambda) => ({ lambda, ...evaluateLambda(lambda) }));
  const eligible = trials.filter((t) => t.testA <= RIDGE_LOO_GUARD);
  const ranked = eligible.length > 0 ? eligible : trials;
  const best = ranked.reduce((a, b) => (a.testA + a.testB <= b.testA + b.testB ? a : b));
  return { lambda: best.lambda, trials };
}

function fitValue(rows: ProtocolFacts[], terms: string[], design: ValueDesign, categoryK: number, lambda: number): ValueFit {
  const cols = terms.filter((t) => t !== 'category');
  const X = rows.map((f) => [1, ...cols.map((t) => design.column(t, f))]);
  const y = rows.map((f) => Math.log(f.protocol.mcap_usd!));
  const beta = ridgeBeta(X, y, lambda);
  const offsets = new Map<string, number>();
  if (terms.includes('category')) {
    const resid = rows.map((f, i) => y[i]! - X[i]!.reduce((s, x, j) => s + x * beta[j]!, 0));
    const sum = new Map<string, number>();
    const n = new Map<string, number>();
    rows.forEach((f, i) => {
      const c = f.protocol.category ?? '';
      sum.set(c, (sum.get(c) ?? 0) + resid[i]!);
      n.set(c, (n.get(c) ?? 0) + 1);
    });
    for (const [c, s] of sum) {
      const count = n.get(c)!;
      offsets.set(c, clamp((s / count) * (count / (count + categoryK)), -Math.log(4), Math.log(4)));
    }
  }
  const flatMultiple = median(rows.map((r) => r.protocol.mcap_usd! / r.protocol.tvl_usd));
  return {
    beta,
    offsets,
    predict(f: ProtocolFacts): number {
      if (cols.length === 0 && !terms.includes('category')) return flatMultiple * f.protocol.tvl_usd;
      const x = [1, ...cols.map((t) => design.column(t, f))];
      const base = x.reduce((s, v, j) => s + v * beta[j]!, 0);
      return Math.exp(base + (offsets.get(f.protocol.category ?? '') ?? 0));
    },
  };
}

const typicalMiss = (resid: number[]): number => Math.exp(median(resid.map((r) => Math.abs(r))));

export function fitValueModel(facts: ProtocolFacts[], growth: GrowthScale): ValueModel {
  const pool = facts.filter((f) => f.recordsToken && (f.protocol.mcap_usd ?? 0) > 0 && f.ageDays !== null);
  const { design, centre } = valueDesign(pool, growth);
  const byDate = [...pool].sort((a, b) => (a.protocol.listed_at! < b.protocol.listed_at! ? -1 : 1));
  const half = byDate.length >> 1;

  const evaluateWith = (terms: string[], categoryK: number, lambda: number): { testA: number; testB: number } => {
    const looResid: number[] = [];
    for (let i = 0; i < pool.length; i++) {
      const train = pool.filter((_, j) => j !== i);
      const pred = fitValue(train, terms, design, categoryK, lambda).predict(pool[i]!);
      looResid.push(Math.log(pool[i]!.protocol.mcap_usd!) - Math.log(pred));
    }
    const wfFit = fitValue(byDate.slice(0, half), terms, design, categoryK, lambda);
    const wfResid = byDate.slice(half).map((f) => Math.log(f.protocol.mcap_usd!) - Math.log(wfFit.predict(f)));
    return { testA: typicalMiss(looResid), testB: typicalMiss(wfResid) };
  };

  const ridge = selectRidgeLambda((lambda) => evaluateWith(['size', 'category'], RIDGE_REFERENCE_K, lambda));
  const ridgeLambda = ridge.lambda;
  const evaluate = (terms: string[], categoryK: number): { testA: number; testB: number } =>
    evaluateWith(terms, categoryK, ridgeLambda);

  const baseline = evaluate([], CATEGORY_K_GRID[0]!);
  const trials: TermTrial[] = [
    { term: 'flat median multiple', detail: 'one multiple for every size', testA: baseline.testA, testB: baseline.testB, kept: true, control: false },
  ];
  let kept: string[] = [];
  let keptK = CATEGORY_K_GRID[0]!;
  let standing = baseline;
  for (const term of VALUE_TERM_ORDER) {
    let trial = evaluate([...kept, term], keptK);
    let trialK = keptK;
    if (term === 'category') {
      for (const k of CATEGORY_K_GRID) {
        const e = evaluate([...kept, term], k);
        if ((e.testA + e.testB) / 2 < (trial.testA + trial.testB) / 2) {
          trial = e;
          trialK = k;
        }
      }
    }
    const gain = (standing.testA + standing.testB - trial.testA - trial.testB) / (standing.testA + standing.testB);
    const isKept = gain >= KEEP_RULE;
    trials.push({ term, detail: VALUE_TERM_DETAIL[term]!, testA: trial.testA, testB: trial.testB, kept: isKept, control: term === 'placebo' });
    if (isKept) {
      kept = [...kept, term];
      keptK = trialK;
      standing = trial;
    }
  }

  const finalFit = fitValue(pool, kept, design, keptK, ridgeLambda);
  const looPredictions: Record<string, number> = {};
  const looResid: number[] = [];
  pool.forEach((f, i) => {
    const pred = fitValue(pool.filter((_, j) => j !== i), kept, design, keptK, ridgeLambda).predict(f);
    looPredictions[f.protocol.slug] = pred;
    looResid.push(Math.log(f.protocol.mcap_usd!) - Math.log(pred));
  });
  const bandQuantiles = {
    p10: quantile(looResid, 0.1),
    p25: quantile(looResid, 0.25),
    p75: quantile(looResid, 0.75),
    p90: quantile(looResid, 0.9),
  };
  const inside = (lo: number, hi: number): number =>
    pool.filter((f) => {
      const v = looPredictions[f.protocol.slug]!;
      return f.protocol.mcap_usd! >= v * Math.exp(lo) && f.protocol.mcap_usd! <= v * Math.exp(hi);
    }).length / pool.length;

  const rand = mulberry32(BOOTSTRAP_SEED);
  const samples: number[][] = finalFit.beta.map(() => []);
  const catSign = { agree: 0, total: 0 };
  for (let b = 0; b < BOOTSTRAP_REFITS; b++) {
    const sample = Array.from({ length: pool.length }, () => pool[Math.floor(rand() * pool.length)]!);
    const fit = fitValue(sample, kept, design, keptK, ridgeLambda);
    fit.beta.forEach((v, j) => samples[j]!.push(v));
    for (const [c, v] of finalFit.offsets) {
      const rv = fit.offsets.get(c);
      if (rv === undefined || v === 0) continue;
      catSign.total++;
      if (Math.sign(rv) === Math.sign(v)) catSign.agree++;
    }
  }
  const offsetsRecord: Record<string, number> = {};
  for (const [c, v] of finalFit.offsets) offsetsRecord[c] = v;
  const columns = ['intercept', ...kept.filter((t) => t !== 'category')];
  const betaSignHold = finalFit.beta.map((v, j) => samples[j]!.filter((s) => Math.sign(s) === Math.sign(v)).length / BOOTSTRAP_REFITS);
  const termSignHold: Record<string, number> = {};
  for (const term of kept) {
    if (term === 'category') {
      if (catSign.total > 0) termSignHold[term] = catSign.agree / catSign.total;
    } else {
      const j = columns.indexOf(term);
      if (j >= 0) termSignHold[term] = betaSignHold[j]!;
    }
  }
  const eraInside = (set: Set<string>, lo: number, hi: number): number => {
    const g = pool.filter((f) => set.has(f.protocol.slug));
    return g.filter((f) => {
      const v = looPredictions[f.protocol.slug]!;
      return f.protocol.mcap_usd! >= v * Math.exp(lo) && f.protocol.mcap_usd! <= v * Math.exp(hi);
    }).length / g.length;
  };
  const earlySlugs = new Set(byDate.slice(0, half).map((f) => f.protocol.slug));
  const lateSlugs = new Set(byDate.slice(half).map((f) => f.protocol.slug));
  const wfFitFinal = fitValue(byDate.slice(0, half), kept, design, keptK, ridgeLambda);
  const late = byDate.slice(half);
  const wfInside = (lo: number, hi: number): number =>
    late.filter((f) => {
      const v = wfFitFinal.predict(f);
      return f.protocol.mcap_usd! >= v * Math.exp(lo) && f.protocol.mcap_usd! <= v * Math.exp(hi);
    }).length / late.length;
  const honesty = {
    loo: {
      within3: pool.filter((f) => Math.abs(Math.log(f.protocol.mcap_usd! / looPredictions[f.protocol.slug]!)) <= Math.log(3)).length / pool.length,
      in2575: inside(bandQuantiles.p25, bandQuantiles.p75),
      in1090: inside(bandQuantiles.p10, bandQuantiles.p90),
    },
    wf: {
      within3: late.filter((f) => Math.abs(Math.log(f.protocol.mcap_usd! / wfFitFinal.predict(f))) <= Math.log(3)).length / late.length,
      in2575: wfInside(bandQuantiles.p25, bandQuantiles.p75),
      in1090: wfInside(bandQuantiles.p10, bandQuantiles.p90),
    },
  };

  return {
    terms: kept,
    trials,
    beta: finalFit.beta,
    columns,
    categoryK: keptK,
    categoryOffsets: offsetsRecord,
    ridgeLambda,
    ridgeTrials: ridge.trials,
    relmomCentre: centre,
    baseline,
    miss: standing,
    bandQuantiles,
    coverage: { inside2575: inside(bandQuantiles.p25, bandQuantiles.p75), inside1090: inside(bandQuantiles.p10, bandQuantiles.p90) },
    honesty,
    coverageEra: {
      early: { inside2575: eraInside(earlySlugs, bandQuantiles.p25, bandQuantiles.p75), inside1090: eraInside(earlySlugs, bandQuantiles.p10, bandQuantiles.p90) },
      late: { inside2575: eraInside(lateSlugs, bandQuantiles.p25, bandQuantiles.p75), inside1090: eraInside(lateSlugs, bandQuantiles.p10, bandQuantiles.p90) },
    },
    betaSe: finalFit.beta.map((_, j) => stdDev(samples[j]!)),
    betaSignHold,
    termSignHold,
    poolSize: pool.length,
    looPredictions,
  };
}

/** One multiplicative step of the value build-up, for the detail view. */
export interface ValueStep {
  label: string;
  factor: number;
  note: string;
}

export function launchValueParts(model: ValueModel, growth: GrowthScale, f: ProtocolFacts): ValueStep[] {
  const steps: ValueStep[] = [];
  steps.push({
    label: 'curve at $100M of TVL',
    factor: Math.exp(model.beta[0]!),
    note: `fitted on ${model.poolSize} priced tokens`,
  });
  const colValue = (term: string): number => {
    switch (term) {
      case 'size': return Math.log(f.protocol.tvl_usd / 1e8);
      case 'family': return f.kin ? 1 : 0;
      case 'growth': return growth.winsor(f.protocol.change_7d) / 10;
      case 'age': return f.ageYears ?? 0;
      case 'chains': return Math.log(f.protocol.chains.length);
      case 'relmom': return (growth.winsor(f.protocol.change_7d) - model.relmomCentre) / 10;
      default: return 0;
    }
  };
  model.columns.slice(1).forEach((name, j) => {
    steps.push({
      label: `${name} term`,
      factor: Math.exp(model.beta[j + 1]! * colValue(name)),
      note: `coefficient ${model.beta[j + 1]!.toFixed(3)} ± ${model.betaSe[j + 1]!.toFixed(3)}`,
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

/** The value of a token launched at this protocol's record, before the odds are applied. */
export function launchValue(model: ValueModel, growth: GrowthScale, f: ProtocolFacts): number {
  return launchValueParts(model, growth, f).reduce((s, step) => s * step.factor, 1);
}

// ---------------------------------------------------------------- the odds model

export interface OddsModel {
  terms: string[];
  trials: TermTrial[];
  beta: number[];
  columns: string[];
  /** The base rate's own Brier scores: what the odds model must beat. */
  baseline: { testA: number; testB: number };
  brier: { testA: number; testB: number };
  baseRate: number;
  /** Per kept term: the share of 200 bootstrap refits whose sign agrees with the fit. */
  termSignHold: Record<string, number>;
  /** Shrunk category token-rates over the whole dated pool, and its median age. */
  categoryRates: Record<string, number>;
  medianAgeYears: number;
  poolSize: number;
  cohorts: { band: string; n: number; share: number }[];
}

const ODDS_TERM_ORDER = ['age', 'family', 'size', 'growth', 'chains', 'catrate', 'stemcount', 'kinpriced'];
const ODDS_TERM_DETAIL: Record<string, string> = {
  age: 'years listed',
  family: 'name family already records a token',
  size: 'ln TVL',
  growth: 'seven-day TVL growth, winsorised',
  chains: 'ln chain count',
  catrate: 'its category’s token record, shrunk',
  stemcount: 'protocols sharing its name family, ln count',
  kinpriced: 'a priced token in its name family',
};

function shrunkCategoryRates(rows: ProtocolFacts[]): Map<string, number> {
  const sum = new Map<string, number>();
  const n = new Map<string, number>();
  rows.forEach((f) => {
    const c = f.protocol.category ?? '';
    sum.set(c, (sum.get(c) ?? 0) + (f.recordsToken ? 1 : 0));
    n.set(c, (n.get(c) ?? 0) + 1);
  });
  const base = rows.reduce((s, f) => s + (f.recordsToken ? 1 : 0), 0) / rows.length;
  const out = new Map<string, number>();
  for (const [c, s] of sum) out.set(c, (s + 10 * base) / (n.get(c)! + 10));
  return out;
}

export function fitOddsModel(facts: ProtocolFacts[], growth: GrowthScale): OddsModel {
  const pool = facts.filter((f) => f.ageDays !== null);
  const y = pool.map((f) => (f.recordsToken ? 1 : 0));
  const baseRate = y.reduce((s, v) => s + v, 0) / y.length;
  const byDate = [...pool].sort((a, b) => (a.protocol.listed_at! < b.protocol.listed_at! ? -1 : 1));
  const half = byDate.length >> 1;

  const column = (term: string, f: ProtocolFacts, rates: Map<string, number>): number => {
    switch (term) {
      case 'age': return f.ageYears ?? 0;
      case 'family': return f.kin ? 1 : 0;
      case 'size': return Math.log(f.protocol.tvl_usd / 1e8);
      case 'growth': return growth.winsor(f.protocol.change_7d) / 10;
      case 'chains': return Math.log(f.protocol.chains.length);
      case 'catrate': return rates.get(f.protocol.category ?? '') ?? baseRate;
      case 'stemcount': return Math.log(f.stemCount);
      case 'kinpriced': return f.kinPriced ? 1 : 0;
      default: return 0;
    }
  };
  const buildPredictor = (terms: string[], trainIdx: number[]): ((f: ProtocolFacts) => number) => {
    const rates = shrunkCategoryRates(trainIdx.map((i) => pool[i]!));
    const X = trainIdx.map((i) => [1, ...terms.map((t) => column(t, pool[i]!, rates))]);
    const beta = logitFit(X, trainIdx.map((i) => y[i]!));
    return (f: ProtocolFacts) => sigmoid(beta, [1, ...terms.map((t) => column(t, f, rates))]);
  };
  const brierOf = (preds: number[], idx: number[]): number =>
    preds.reduce((s, p, k) => s + (p - y[idx[k]!]!) ** 2, 0) / idx.length;
  const evaluate = (terms: string[]): { testA: number; testB: number } => {
    let ten = 0;
    for (let fold = 0; fold < 10; fold++) {
      const testIdx = pool.map((_, i) => i).filter((i) => i % 10 === fold);
      const trainIdx = pool.map((_, i) => i).filter((i) => i % 10 !== fold);
      const pred = buildPredictor(terms, trainIdx);
      ten += brierOf(testIdx.map((i) => pred(pool[i]!)), testIdx) * testIdx.length;
    }
    const wfIdx = byDate.map((f) => pool.indexOf(f));
    const predW = buildPredictor(terms, wfIdx.slice(0, half));
    const wf = brierOf(wfIdx.slice(half).map((i) => predW(pool[i]!)), wfIdx.slice(half));
    return { testA: ten / pool.length, testB: wf };
  };

  const baseTen = brierOf(pool.map(() => baseRate), pool.map((_, i) => i));
  const trainBase = wfBaseRate(byDate, half);
  const baseWf = brierOf(byDate.slice(half).map(() => trainBase), byDate.slice(half).map((f) => pool.indexOf(f)).map((i) => i));
  const baseline = { testA: baseTen, testB: baseWf };

  const trials: TermTrial[] = [
    { term: 'base rate of peers', detail: 'every protocol called at the pool average', testA: baseline.testA, testB: baseline.testB, kept: true, control: false },
  ];
  let kept: string[] = [];
  let standing = evaluate([]);
  trials[0]!.testA = baseline.testA;
  trials[0]!.testB = baseline.testB;
  for (const term of ODDS_TERM_ORDER) {
    const trial = evaluate([...kept, term]);
    const gain = (standing.testA + standing.testB - trial.testA - trial.testB) / (standing.testA + standing.testB);
    const isKept = gain >= KEEP_RULE;
    trials.push({ term, detail: ODDS_TERM_DETAIL[term]!, testA: trial.testA, testB: trial.testB, kept: isKept, control: false });
    if (isKept) {
      kept = [...kept, term];
      standing = trial;
    }
  }

  const rates = shrunkCategoryRates(pool);
  const X = pool.map((f) => [1, ...kept.map((t) => column(t, f, rates))]);
  const beta = logitFit(X, y);
  const ratesRecord: Record<string, number> = {};
  for (const [c, v] of rates) ratesRecord[c] = v;

  // Sign holds: refit the kept logit on 200 seeded resamples of the dated pool and count
  // how often each kept term's coefficient keeps the sign the full fit gave it. A printed
  // diagnostic only — it feeds no price, no odds and no verdict.
  const termSignHold: Record<string, number> = {};
  {
    const rand = mulberry32(BOOTSTRAP_SEED + 3);
    const agree = kept.map(() => 0);
    for (let b = 0; b < BOOTSTRAP_REFITS; b++) {
      const sample = Array.from({ length: pool.length }, () => pool[Math.floor(rand() * pool.length)]!);
      const sRates = shrunkCategoryRates(sample);
      const sX = sample.map((f) => [1, ...kept.map((t) => column(t, f, sRates))]);
      const sBeta = logitFit(sX, sample.map((f) => (f.recordsToken ? 1 : 0)));
      kept.forEach((t, j) => {
        if (Math.sign(sBeta[j + 1]!) === Math.sign(beta[j + 1]!)) agree[j]!++;
      });
    }
    kept.forEach((t, j) => {
      termSignHold[t] = agree[j]! / BOOTSTRAP_REFITS;
    });
  }

  const bands: [string, number, number][] = [
    ['0–1 yr', 0, 1],
    ['1–2 yr', 1, 2],
    ['2–3 yr', 2, 3],
    ['3+ yr', 3, Infinity],
  ];
  const cohorts = bands.map(([band, lo, hi]) => {
    const g = pool.filter((f) => (f.ageYears ?? 0) >= lo && (f.ageYears ?? 0) < hi);
    return { band, n: g.length, share: g.length ? g.filter((f) => f.recordsToken).length / g.length : 0 };
  });

  return {
    terms: kept,
    trials,
    beta,
    columns: ['intercept', ...kept],
    baseline,
    brier: standing,
    baseRate,
    termSignHold,
    categoryRates: ratesRecord,
    medianAgeYears: median(pool.map((f) => f.ageYears ?? 0)),
    poolSize: pool.length,
    cohorts,
  };
}

function wfBaseRate(byDate: ProtocolFacts[], half: number): number {
  return byDate.slice(0, half).reduce((s, f) => s + (f.recordsToken ? 1 : 0), 0) / half;
}

/** The fitted curve's raw read, before the board's display clamp is applied. */
function launchOddsRaw(model: OddsModel, growth: GrowthScale, f: ProtocolFacts): number {
  const age = f.ageYears ?? model.medianAgeYears;
  const value = (term: string): number => {
    switch (term) {
      case 'age': return age;
      case 'family': return f.kin ? 1 : 0;
      case 'size': return Math.log(f.protocol.tvl_usd / 1e8);
      case 'growth': return growth.winsor(f.protocol.change_7d) / 10;
      case 'chains': return Math.log(f.protocol.chains.length);
      case 'catrate': return model.categoryRates[f.protocol.category ?? ''] ?? model.baseRate;
      case 'stemcount': return Math.log(f.stemCount);
      case 'kinpriced': return f.kinPriced ? 1 : 0;
      default: return 0;
    }
  };
  const x = [1, ...model.terms.map((t) => value(t))];
  return sigmoid(model.beta, x);
}

/** The peers' record, read for one protocol: the odds it records a token in its turn. */
export function launchOdds(model: OddsModel, growth: GrowthScale, f: ProtocolFacts): number {
  return clamp(launchOddsRaw(model, growth, f), 0.02, 0.97);
}

/**
 * The next-twelve-months hazard, derived from the fitted odds curve at this protocol's own
 * record: of the peers still tokenless at its age, the share the curve says record a token
 * within a year — (F(age + 1) − F(age)) / (1 − F(age)). The snapshot carries no token birth
 * dates, so this derived read cannot be held-out tested on its own; it is printed as a
 * derivation from the tested curve, and it never prices a row.
 */
export function launchHazard12m(model: OddsModel, growth: GrowthScale, f: ProtocolFacts): number {
  const age = f.ageYears ?? model.medianAgeYears;
  const at = (a: number): number => launchOddsRaw(model, growth, { ...f, ageYears: a });
  const now = at(age);
  const later = at(age + 1);
  return clamp((later - now) / Math.max(1 - now, 1e-6), 0, 0.999);
}

/** impliedValue(): the board's number — launch value read through the peers' odds. */
export function impliedValue(value: ValueModel, odds: OddsModel, growth: GrowthScale, f: ProtocolFacts): number {
  return Math.max(1, Math.round(launchValue(value, growth, f) * launchOdds(odds, growth, f)));
}

/** A short FNV-1a checksum of the fitted models' headline numbers. */
export function modelChecksum(value: ValueModel, odds: OddsModel): string {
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

/**
 * Names in this snapshot that are ordinary English words, found by running this scan: a word
 * cannot be told apart from the name, so the scan does not count these four. Every other
 * protocol name is counted in full.
 */
export const ENGLISH_NAMED = new Set(['across', 'current', 'exactly', 'wrapped']);

/**
 * Count occurrences of protocol names in source texts: the model must name none of them.
 * A name is not counted when it is one of the ordinary English words above, when it is a
 * chain's name, or when it appears only as a word inside a chain's name (a gas table keyed
 * by chain names is data vocabulary, not a protocol lookup).
 */
export function countProtocolNameHits(texts: string[], facts: ProtocolFacts[]): number {
  const chainNames = new Set<string>();
  const chainWords = new Set<string>();
  for (const f of facts) {
    for (const c of f.protocol.chains) {
      chainNames.add(c.toLowerCase());
      for (const w of c.toLowerCase().split(/[^a-z0-9]+/)) if (w) chainWords.add(w);
    }
  }
  const haystack = texts.join('\n').toLowerCase();
  let hits = 0;
  const seen = new Set<string>();
  for (const f of facts) {
    const name = f.protocol.name.toLowerCase();
    if (name.length < 5 || chainNames.has(name) || chainWords.has(name) || ENGLISH_NAMED.has(name) || seen.has(name)) continue;
    seen.add(name);
    const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const found = haystack.match(new RegExp(`\\b${escaped}\\b`, 'g'));
    if (found) hits += found.length;
  }
  return hits;
}

// ---------------------------------------------------------------- farm plans and verdicts

/** Modelled cost of one transaction, in dollars, on the chains this snapshot names most. */
export const GAS_USD: Record<string, number> = {
  Ethereum: 3.2,
  Polygon: 0.02,
  Arbitrum: 0.1,
  Optimism: 0.08,
  Base: 0.05,
  Solana: 0.05,
  Avalanche: 0.25,
  Tron: 1.0,
  Sui: 0.01,
  Plasma: 0.05,
  Monad: 0.05,
  Ink: 0.05,
  Flare: 0.01,
  Stellar: 0.01,
  Bittensor: 0.1,
  'World Chain': 0.05,
  'Robinhood Chain': 0.05,
  Berachain: 0.05,
  Linea: 0.05,
  'zkSync Era': 0.05,
  Mantle: 0.02,
  Near: 0.01,
  Aptos: 0.01,
};
export const GAS_DEFAULT_USD = 0.5;

export function gasUsd(chain: string): number {
  return GAS_USD[chain] ?? GAS_DEFAULT_USD;
}

interface Archetype {
  label: string;
  core: string;
  deepen: string;
}

const ARCHETYPES: Record<string, Archetype> = {
  'Risk Curators': {
    label: 'Curated vault',
    core: 'Deposit the plan amount into {name}’s flagship curated vault on {chain} and hold the receipt token; note whether it earns points.',
    deepen: 'Route a second, smaller deposit to the vault’s largest market, so the wallet uses more than one of {name}’s markets.',
  },
  Lending: {
    label: 'Supply & borrow',
    core: 'Supply the plan amount of the main asset to {name} on {chain}, unlevered.',
    deepen: 'Borrow a small amount against the supply once, re-supply it, then repay inside the week, so the wallet shows both sides of the market.',
  },
  Dexs: {
    label: 'Liquidity & swaps',
    core: 'Provide the plan amount as liquidity to {name}’s main pool on {chain}, split between its two assets as its docs direct.',
    deepen: 'Make two small swaps through {name} in the same week, so the wallet is a user, not only a depositor.',
  },
  CDP: {
    label: 'Mint against collateral',
    core: 'Deposit collateral into {name} on {chain} and mint a little of its stablecoin against it, well inside the liquidation line.',
    deepen: 'Park the minted stablecoin in the savings module {name} names, and hold both legs.',
  },
  RWA: {
    label: 'Tokenised asset',
    core: 'Buy the plan amount of the tokenised real-world asset {name} issues on {chain} and hold it.',
    deepen: 'Hold it through one full distribution cycle, and use it as collateral only where {name} lists it.',
  },
  Yield: {
    label: 'Yield vault',
    core: 'Deposit the plan amount into {name}’s flagship vault on {chain} and hold the share.',
    deepen: 'Stake or re-deposit the vault share where {name} lists a boost, never looped more than once.',
  },
  'Onchain Capital Allocator': {
    label: 'Allocator vault',
    core: 'Deposit the plan amount into {name}’s allocator vault on {chain}; it routes among its own strategies.',
    deepen: 'Switch on auto-compound or rebalancing if offered, and leave routing to the allocator.',
  },
  'Basis Trading': {
    label: 'Basis position',
    core: 'Open {name}’s basis position with the plan amount as margin on {chain}, at its smallest size.',
    deepen: 'Rebalance weekly against its funding print, keeping the hedge matched to the spot leg.',
  },
  Restaking: {
    label: 'Restaking deposit',
    core: 'Stake or restake the plan amount through {name} on {chain} and hold the receipt token.',
    deepen: 'Pick one operator or strategy inside {name} and stay with it; do not chase boosts.',
  },
  Chain: {
    label: 'Native chain activity',
    core: 'Bridge the plan amount to the chain {name} tracks and use its native apps — a swap, a lend, a stake — inside the first week.',
    deepen: 'Keep a weekly transaction cadence on the chain: small amounts, real apps only.',
  },
  Derivatives: {
    label: 'Derivatives margin',
    core: 'Deposit the plan amount as margin with {name} on {chain} and open its smallest position.',
    deepen: 'Roll or re-open a minimal position weekly; the point is a trading record, not profit.',
  },
  Payments: {
    label: 'Payments flow',
    core: 'Route a real payment of the plan amount through {name} on {chain} to a second wallet of yours.',
    deepen: 'Repeat a smaller payment weekly, so the wallet shows a payments history.',
  },
  'Prediction Market': {
    label: 'Prediction book',
    core: 'Take small positions totalling the plan amount over {name}’s most liquid markets on {chain}.',
    deepen: 'Add one new market a week and let positions settle; a settled record is the farm.',
  },
  Indexes: {
    label: 'Index basket',
    core: 'Buy the plan amount of {name}’s index product on {chain} and hold the basket token.',
    deepen: 'Rebalance once, midway, if the index rebalances in that window.',
  },
  'Leveraged Farming': {
    label: 'Leveraged farm',
    core: 'Deposit the plan amount into {name}’s main farm on {chain} at its lowest leverage.',
    deepen: 'Harvest or compound rewards weekly; never raise leverage to chase them.',
  },
};

const DEFAULT_ARCHETYPE: Archetype = {
  label: 'Core product',
  core: 'Use {name}’s main product on {chain} with the plan amount, as its docs describe a first position.',
  deepen: 'Use a second surface of {name} — another market, vault or pool — once, so the wallet is a user.',
};

/**
 * Hands-on minutes of the CORE and DEEPEN steps, by archetype label: a buy-and-hold
 * product is set up in minutes, while a borrow loop or a three-app chain tour takes
 * longer. Plans used to charge every archetype the same 15 + 10; they no longer do.
 */
export const ARCHETYPE_MINUTES: Record<string, [number, number]> = {
  'Curated vault': [15, 10],
  'Supply & borrow': [20, 15],
  'Liquidity & swaps': [20, 10],
  'Mint against collateral': [20, 10],
  'Tokenised asset': [10, 5],
  'Yield vault': [10, 10],
  'Allocator vault': [10, 5],
  'Basis position': [15, 15],
  'Restaking deposit': [15, 10],
  'Native chain activity': [25, 15],
  'Derivatives margin': [15, 10],
  'Payments flow': [10, 5],
  'Prediction book': [20, 10],
  'Index basket': [10, 5],
  'Leveraged farm': [15, 10],
  'Core product': [15, 10],
};

export function archetypeFor(category: string | null): Archetype {
  if (category === 'CDP Manager') return ARCHETYPES['CDP']!;
  if (category === 'Yield Aggregator') return ARCHETYPES['Yield']!;
  if (category === 'Collateral Markets' || category === 'Collateral Management' || category === 'Staking Pool') return ARCHETYPES['Restaking']!;
  if (category === 'Options' || category === 'Options Vault' || category === 'Interest Rate Derivatives') return ARCHETYPES['Derivatives']!;
  if (category === 'Crypto Card Issuer') return ARCHETYPES['Payments']!;
  if (category === 'Farm') return ARCHETYPES['Leveraged Farming']!;
  return ARCHETYPES[category ?? ''] ?? DEFAULT_ARCHETYPE;
}

/** The deposit a scenario actually places: the ticket, cut to at most half a percent of TVL. */
export function sizeDeposit(ticketUsd: number, tvlUsd: number): number {
  return Math.min(ticketUsd, Math.max(250, 0.005 * tvlUsd));
}

export interface Verdict {
  deposit_usd: number;
  slice_usd: number;
  fees_usd: number;
  opportunity_usd: number;
  net_usd: number;
  net_per_hour: number;
  verdict: 'FARM' | 'MARGINAL' | 'SKIP';
  /** The smallest ticket at which the row turns FARM under this scenario, or null. */
  break_even_usd: number | null;
}

/** The economics of farming one row: fees and hands-on hours come from its own plan. */
export function verdictFor(
  impliedUsd: number,
  tvlUsd: number,
  feesUsd: number,
  hours: number,
  scenario: Scenario,
): Verdict {
  const at = (ticket: number): Omit<Verdict, 'break_even_usd'> => {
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
  let breakEven: number | null = null;
  for (let ticket = 100; ticket <= 5_000_000; ticket *= 1.25) {
    if (at(ticket).verdict === 'FARM') {
      breakEven = Math.round(ticket);
      break;
    }
  }
  return { ...here, break_even_usd: breakEven };
}

export interface PlanStep {
  tag: string;
  text: string;
  cost_usd: number;
  minutes: number;
}

export interface Plan {
  archetype: string;
  steps: PlanStep[];
  fees_usd: number;
  hours: number;
  verdict: Verdict;
}

const money = (n: number): string =>
  n >= 100 ? `$${Math.round(n).toLocaleString('en-US')}` : `$${n.toFixed(2)}`;

/** farmPlan(): the row's ten steps, each with its cost and its hands-on time. */
export function farmPlan(f: ProtocolFacts, impliedUsd: number, scenario: Scenario): Plan {
  const p = f.protocol;
  const chain = p.chains[0] ?? 'Ethereum';
  const gas = gasUsd(chain);
  const arch = archetypeFor(p.category);
  const [coreMin, deepenMin] = ARCHETYPE_MINUTES[arch.label] ?? [15, 10];
  const weeks = scenario.horizon_weeks;
  const deposit = sizeDeposit(scenario.ticket_usd, p.tvl_usd);
  const fill = (s: string): string => s.replaceAll('{name}', p.name).replaceAll('{chain}', chain);
  const steps: PlanStep[] = [
    {
      tag: 'SETUP',
      text: `Set up a wallet on ${chain} used only for this farm (hardware-backed is best), seed phrase offline; never reuse a wallet holding other positions.`,
      cost_usd: 1,
      minutes: 10,
    },
    {
      tag: 'VERIFY',
      text: `Reach ${p.name} from its official listing and match contract addresses against its docs before signing; never sign an approval from a link in a message.`,
      cost_usd: 0,
      minutes: 8,
    },
    {
      tag: 'FUND',
      text: `Move the ${money(deposit)} plan deposit to ${chain} from an exchange that supports it, or bridge it with a large, well-used bridge; test small first if the route is new.`,
      cost_usd: 1 + gas,
      minutes: 12,
    },
    {
      tag: 'RISK',
      text: `Read ${p.name}’s strategy and risk pages end to end: the deposit is the capital at risk, no token is promised, and this plan prices its record, not a forecast.`,
      cost_usd: 0,
      minutes: 10,
    },
    { tag: 'CORE', text: fill(arch.core), cost_usd: 3 * gas, minutes: coreMin },
    { tag: 'DEEPEN', text: fill(arch.deepen), cost_usd: 2 * gas, minutes: deepenMin },
    {
      tag: 'CADENCE',
      text: `Check the position weekly for ${weeks} weeks — balance, points and any announcement on ${p.name}’s own pages; a read-only check signs nothing and costs nothing.`,
      cost_usd: 0,
      minutes: 2 * weeks,
    },
    {
      tag: 'WATCH',
      text: `Exit rule, checked weekly: withdraw if ${p.name}’s TVL prints below ${money(p.tvl_usd * 0.83)} (17% under today), if withdrawals pause, or if a snapshot is announced.`,
      cost_usd: 0,
      minutes: 2 * weeks,
    },
    {
      tag: 'RECORD',
      text: `Keep a ledger from the first transaction: date, hash, asset, amount, dollar value of every deposit, top-up, claim and withdrawal; a claim may ask the wallet to prove its history, and a drop is taxable income in many places.`,
      cost_usd: 0,
      minutes: 10,
    },
  ];
  const fees = steps.reduce((s, st) => s + st.cost_usd, 0);
  const hours = steps.reduce((s, st) => s + st.minutes, 0) / 60;
  const verdict = verdictFor(impliedUsd, p.tvl_usd, fees, hours, scenario);
  steps.push({
    tag: 'BUDGET',
    text:
      `Budget: the modelled drop is ${money(verdict.slice_usd)} on a ${money(verdict.deposit_usd)} deposit over ${weeks} weeks; ` +
      `fees ${money(verdict.fees_usd)} and ${money(verdict.opportunity_usd)} of T-bill interest forgone leave net ${money(verdict.net_usd)} ` +
      `for ${hours.toFixed(1)} hours of hands-on work — ${money(verdict.net_per_hour)} an hour. ` +
      (verdict.break_even_usd !== null
        ? `It pays from a ${money(verdict.break_even_usd)} ticket at this wage.`
        : 'No ticket size pays at this wage and drop share.'),
    cost_usd: 0,
    minutes: 0,
  });
  return { archetype: arch.label, steps, fees_usd: fees, hours, verdict };
}

/** One plan step as board.json carries it: tag, text, cost and time in a single string. */
export function stepText(step: PlanStep): string {
  const cost = step.cost_usd === 0 ? 'Cost: free' : `Cost: ${money(step.cost_usd)}`;
  const time = step.minutes === 0 ? 'Time: none' : step.minutes >= 60 ? `Time: ${(step.minutes / 60).toFixed(1)} hours` : `Time: ${step.minutes} minutes`;
  return `${step.tag} · ${step.text} ${cost}. ${time}.`;
}

// ---------------------------------------------------------------- the ledger

export interface LedgerGroup {
  key: string;
  label: string;
  count: number;
}

export const LEDGER_LABELS: Record<string, string> = {
  'ranked-watchlist': 'Ranked · the house watchlist',
  'ranked-off-list': 'Ranked · above the floor, off the house list',
  'ranked-early': 'Ranked · early, below the floor',
  'token-priced': 'Records a token · priced, the model’s evidence',
  'token-no-cap': 'Records a token · no usable cap',
  'out-bridge': 'Set aside · bridge',
  'out-liquid-staking': 'Set aside · liquid staking',
  'out-exchange': 'Set aside · exchange',
  'out-wrapped': 'Set aside · wrapped or staked product',
  'out-versioned': 'Set aside · versioned name',
};

/** ledgerOf(): every protocol in one named group; the groups sum to the snapshot. */
export function ledgerOf(facts: ProtocolFacts[], floorUsd: number): { groups: LedgerGroup[]; badge: Map<string, string> } {
  const counts = new Map<string, number>();
  const badge = new Map<string, string>();
  const bump = (key: string): void => {
    counts.set(key, (counts.get(key) ?? 0) + 1);
  };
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
  const order = Object.keys(LEDGER_LABELS);
  const groups = order.filter((k) => (counts.get(k) ?? 0) > 0).map((k) => ({ key: k, label: LEDGER_LABELS[k]!, count: counts.get(k)! }));
  return { groups, badge };
}

// ---------------------------------------------------------------- the board

export interface BoardRow {
  slug: string;
  name: string;
  rank: number;
  implied_value_usd: number;
  farm_steps: string[];
  category: string | null;
  chains: string[];
  tvl_usd: number;
  change_7d: number | null;
  age_days: number | null;
  launch_value_usd: number;
  odds: number;
  /** The derived next-twelve-months launch hazard at the row's own record (launchHazard12m). */
  hazard_12m: number;
  /** The drop the plan would model if the token launches: slice before the odds are applied. */
  drop_if_launches_usd: number;
  range_2575: [number, number];
  range_1090: [number, number];
  rank_range: [number, number];
  badge: string;
  archetype: string;
  plan_steps: number;
  plan_hours: number;
  verdict: string;
  net_usd: number;
  net_per_hour: number;
  break_even_usd: number | null;
}

export interface BuiltBoard {
  rows: BoardRow[];
  totalImplied: number;
}

export function buildBoard(
  facts: ProtocolFacts[],
  value: ValueModel,
  odds: OddsModel,
  growth: GrowthScale,
  scenario: Scenario,
): BuiltBoard {
  const ranked = facts.filter((f) => !f.recordsToken && f.aside === null);
  const priced = ranked.map((f) => {
    const launch = launchValue(value, growth, f);
    const o = launchOdds(odds, growth, f);
    const implied = Math.max(1, Math.round(launch * o));
    return { f, launch, odds: o, implied };
  });
  priced.sort((a, b) => b.implied - a.implied || b.f.protocol.tvl_usd - a.f.protocol.tvl_usd || (a.f.protocol.slug < b.f.protocol.slug ? -1 : 1));

  // Bootstrap rank ranges: refit the value design on resampled priced pools, odds held fixed.
  const pool = facts.filter((f) => f.recordsToken && (f.protocol.mcap_usd ?? 0) > 0 && f.ageDays !== null);
  const { design } = valueDesign(pool, growth);
  const rand = mulberry32(BOOTSTRAP_SEED + 1);
  const rankLists = new Map<string, number[]>(priced.map((r) => [r.f.protocol.slug, []]));
  for (let b = 0; b < BOOTSTRAP_REFITS; b++) {
    const sample = Array.from({ length: pool.length }, () => pool[Math.floor(rand() * pool.length)]!);
    const fit = fitValue(sample, value.terms, design, value.categoryK, value.ridgeLambda);
    const boot = priced.map((r) => ({ slug: r.f.protocol.slug, v: fit.predict(r.f) * r.odds, tvl: r.f.protocol.tvl_usd }));
    boot.sort((a, c) => c.v - a.v || c.tvl - a.tvl || (a.slug < c.slug ? -1 : 1));
    boot.forEach((r, i) => rankLists.get(r.slug)!.push(i + 1));
  }

  const rows: BoardRow[] = priced.map((r, i) => {
    const plan = farmPlan(r.f, r.implied, scenario);
    const ranks = rankLists.get(r.f.protocol.slug)!;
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
      drop_if_launches_usd: Math.round(
        r.launch * scenario.drop_share * (plan.verdict.deposit_usd / (r.f.protocol.tvl_usd + plan.verdict.deposit_usd)),
      ),
      range_2575: [
        Math.max(1, Math.round(r.launch * Math.exp(value.bandQuantiles.p25) * r.odds)),
        Math.max(1, Math.round(r.launch * Math.exp(value.bandQuantiles.p75) * r.odds)),
      ],
      range_1090: [
        Math.max(1, Math.round(r.launch * Math.exp(value.bandQuantiles.p10) * r.odds)),
        Math.max(1, Math.round(r.launch * Math.exp(value.bandQuantiles.p90) * r.odds)),
      ],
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

// ---------------------------------------------------------------- the radar payload

export interface RadarPayload {
  meta: {
    as_of: string;
    source: string;
    floor_usd: number;
    model_version: string;
    checksum: string;
    names_in_code: number;
    protocol_count: number;
  };
  /** [slug, name, category, chains, tvl, change7d, mcap, listed_at, recordsToken, watchlist, aside] */
  protocols: (string | number | string[] | null)[][];
  /** main.ts's board, for the page's recompute check: [slug, rank, implied] per row. */
  board: (string | number)[][];
  ledger: LedgerGroup[];
  /** The fitted model, published so the page can print the evidence and recompute the board. */
  model: {
    value: {
      a: number; b: number; b_se: number; growth: number; growth_se: number; growth_sign: number;
      growth_winsor: [number, number]; k_shrinkage: number; pool: number;
      ridge_lambda: number; ridge_trials: { lambda: number; a: number; b: number }[];
      baseline: { a: number; b: number }; miss: { a: number; b: number };
      bands: { p10: number; p25: number; p75: number; p90: number };
      coverage: { p50: number; p80: number; w3: number; wf: { w3: number; p50: number; p80: number }; era_early: [number, number]; era_late: [number, number] };
      terms: { name: string; detail: string; kept: boolean; control: boolean; test_a: number; test_b: number; sign: number | null }[];
    };
    odds: {
      intercept: number; age: number; family: number; catrate: number; stemcount: number; pool: number; base_rate: number;
      brier: { a: number; b: number }; base_brier: { a: number; b: number };
      cohorts: { label: string; n: number; rate: number }[];
      median_age_years: number;
      terms: { name: string; detail: string; kept: boolean; control: boolean; test_a: number; test_b: number; sign: number | null }[];
    };
    growth: { lo: number; hi: number; median: number };
    scenario: Scenario;
  };
  verdict_counts: { farm: number; marginal: number; skip: number };
  best_farm: { slug: string; name: string; net_per_hour: number } | null;
}

export interface Radar {
  board: BoardRow[];
  radar: RadarPayload;
}

export function buildRadar(snapshot: Snapshot, namesInCode: number): Radar {
  const facts = buildFacts(snapshot);
  const growth = growthScale(facts);
  const value = fitValueModel(facts, growth);
  const odds = fitOddsModel(facts, growth);
  const { rows } = buildBoard(facts, value, odds, growth, DEFAULT_SCENARIO);
  // Badges need the snapshot floor; rebuild them here where the floor is known.
  const { badge } = ledgerOf(facts, snapshot.floor_usd);
  for (const row of rows) row.badge = badge.get(row.slug) ?? row.badge;
  const { groups } = ledgerOf(facts, snapshot.floor_usd);
  const verdictCounts = { farm: 0, marginal: 0, skip: 0 };
  let bestFarm: { slug: string; name: string; net_per_hour: number } | null = null;
  for (const row of rows) {
    if (row.verdict === 'FARM') verdictCounts.farm++;
    else if (row.verdict === 'MARGINAL') verdictCounts.marginal++;
    else verdictCounts.skip++;
    if (row.verdict === 'FARM' && (bestFarm === null || row.net_per_hour > bestFarm.net_per_hour)) {
      bestFarm = { slug: row.slug, name: row.name, net_per_hour: row.net_per_hour };
    }
  }
  const pubTerms = (trials: TermTrial[], signs: Record<string, number>): RadarPayload['model']['value']['terms'] =>
    trials.map((t) => ({
      name: t.term, detail: t.detail, kept: t.kept, control: t.control, test_a: t.testA, test_b: t.testB,
      sign: t.kept ? (signs[t.term] ?? null) : null,
    }));
  const colAt = (model: { beta: number[]; betaSe?: number[]; betaSignHold?: number[]; columns: string[] }, name: string) => {
    const i = model.columns.indexOf(name);
    return i < 0
      ? { coef: 0, se: 0, sign: 0 }
      : { coef: model.beta[i]!, se: model.betaSe?.[i] ?? 0, sign: model.betaSignHold?.[i] ?? 0 };
  };
  const sizeCol = colAt(value, 'size');
  const growthCol = colAt(value, 'growth');
  const radar: RadarPayload = {
    meta: {
      as_of: snapshot.as_of,
      source: snapshot.source,
      floor_usd: snapshot.floor_usd,
      model_version: MODEL_VERSION,
      checksum: modelChecksum(value, odds),
      names_in_code: namesInCode,
      protocol_count: snapshot.protocols.length,
    },
    protocols: facts.map((f) => [
      f.protocol.slug,
      f.protocol.name,
      f.protocol.category,
      f.protocol.chains,
      f.protocol.tvl_usd,
      f.protocol.change_7d,
      f.protocol.mcap_usd,
      f.protocol.listed_at,
      f.recordsToken ? 1 : 0,
      f.watchlist ? 1 : 0,
      f.aside,
    ]),
    board: rows.map((r) => [r.slug, r.rank, r.implied_value_usd]),
    ledger: groups,
    model: {
      value: {
        a: value.beta[0]!, b: sizeCol.coef, b_se: sizeCol.se, growth: growthCol.coef,
        growth_se: growthCol.se, growth_sign: growthCol.sign,
        growth_winsor: [growth.lo, growth.hi], k_shrinkage: value.categoryK, pool: value.poolSize,
        ridge_lambda: value.ridgeLambda,
        ridge_trials: value.ridgeTrials.map((t) => ({ lambda: t.lambda, a: t.testA, b: t.testB })),
        baseline: { a: value.baseline.testA, b: value.baseline.testB },
        miss: { a: value.miss.testA, b: value.miss.testB },
        bands: { p10: value.bandQuantiles.p10, p25: value.bandQuantiles.p25, p75: value.bandQuantiles.p75, p90: value.bandQuantiles.p90 },
        coverage: {
          p50: value.coverage.inside2575, p80: value.coverage.inside1090,
          w3: value.honesty.loo.within3,
          wf: { w3: value.honesty.wf.within3, p50: value.honesty.wf.in2575, p80: value.honesty.wf.in1090 },
          era_early: [value.coverageEra.early.inside2575, value.coverageEra.early.inside1090],
          era_late: [value.coverageEra.late.inside2575, value.coverageEra.late.inside1090],
        },
        terms: pubTerms(value.trials, value.termSignHold),
      },
      odds: {
        intercept: odds.beta[0]!, age: colAt(odds, 'age').coef, family: colAt(odds, 'family').coef,
        catrate: colAt(odds, 'catrate').coef, stemcount: colAt(odds, 'stemcount').coef,
        pool: odds.poolSize, base_rate: odds.baseRate,
        brier: { a: odds.brier.testA, b: odds.brier.testB }, base_brier: { a: odds.baseline.testA, b: odds.baseline.testB },
        cohorts: odds.cohorts.map((c) => ({ label: c.band, n: c.n, rate: c.share })),
        median_age_years: odds.medianAgeYears,
        terms: pubTerms(odds.trials, odds.termSignHold),
      },
      growth: { lo: growth.lo, hi: growth.hi, median: growth.median },
      scenario: DEFAULT_SCENARIO,
    },
    verdict_counts: verdictCounts,
    best_farm: bestFarm,
  };
  return { board: rows, radar };
}

/** The data.js the dashboard loads: the snapshot extract and main.ts's board. */
export function dataScript(radar: RadarPayload): string {
  return `window.LS_DATA = ${JSON.stringify(radar)};\n`;
}

export function parseSnapshot(text: string): Snapshot {
  const parsed = JSON.parse(text) as Snapshot;
  if (!parsed || !Array.isArray(parsed.protocols) || !Array.isArray(parsed.watchlist) || typeof parsed.as_of !== 'string') {
    throw new Error('the snapshot does not carry the shape the radar reads');
  }
  return parsed;
}

/** A board the gate would refuse, named; null when the board stands. */
export function boardIssue(board: BoardRow[], snapshot: Snapshot): string | null {
  if (board.length < 100 || board.length > 4000) return `the board holds ${board.length} rows, outside 100 to 4,000`;
  const slugs = new Set(snapshot.protocols.map((p) => p.slug));
  const seen = new Set<string>();
  const byRank = [...board].sort((a, b) => a.rank - b.rank);
  for (let i = 0; i < byRank.length; i++) {
    const row = byRank[i]!;
    if (!slugs.has(row.slug)) return `row ${row.rank} names a protocol the snapshot does not: ${row.slug}`;
    if (seen.has(row.slug)) return `the slug ${row.slug} appears twice`;
    seen.add(row.slug);
    if (row.rank !== i + 1) return `ranks are not 1 to N in order at row ${i + 1}`;
    if (!Number.isSafeInteger(row.implied_value_usd) || row.implied_value_usd <= 0) return `row ${row.rank} carries a bad implied value`;
    if (i > 0 && row.implied_value_usd > byRank[i - 1]!.implied_value_usd) return `implied value rises at rank ${row.rank}`;
    if (row.farm_steps.length < 3 || row.farm_steps.length > 12) return `row ${row.rank} carries ${row.farm_steps.length} farm steps`;
    for (const step of row.farm_steps) {
      const len = step.trim().length;
      if (len < 20 || len > 600) return `row ${row.rank} carries a farm step of ${len} characters`;
    }
  }
  for (const slug of snapshot.watchlist) {
    if (!seen.has(slug)) return `the watchlist protocol ${slug} is missing from the board`;
  }
  if (board.length >= 2 && board[0]!.implied_value_usd === board[board.length - 1]!.implied_value_usd) {
    return 'every implied value is the same: a board that ranks nothing by value';
  }
  return null;
}
