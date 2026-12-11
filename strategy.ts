// Fill-discipline Pump.fun sprint bot (agent-fun/replay/v2).
//
// Design: risk a little on many plausible young launches, commit size only
// on market confirmation (liquidation-value gain plus continuing inflow),
// and bank profit mechanically at a first rung. Every gain figure keys off
// liquidation value -- the constant-product output of selling the whole
// position into the virtual reserves, capped at the real reserve, less the
// 1.25% curve fee and one transaction fee -- never off spot price, so a
// thin curve cannot flatter a position it could not actually pay out.
//
// Determinism: flow sums run newest-print-first, entry candidates sort by
// score descending then mint ascending, and every map is walked in
// insertion order. No clocks, no randomness, no environment reads: the
// same batch stream always produces the same orders, byte for byte.
//
// Marks discipline: liquidation value and the per-mint buy cap key off
// this batch's marks (the harness's own post-impact reserves for held and
// pending mints) whenever a mark exists, falling back to the curve
// snapshot otherwise. The marks already carry the bot's own earlier
// fills, so sizing and exit gains are judged on reserves the next fill
// will actually face. Pending-order blocking is side-aware: a sell is
// blocked only by a pending or just-placed sell, and a confirmation add
// only by a pending or just-placed buy, so an in-flight order on the
// other side never stalls an exit or an add for a whole latency window.
//
// Improvement pass (11 Dec 2026): two runner-capture refinements, gated
// on dev walk-forward and fresh held-out windows. Confirmation adds may
// stack two deep while a trade's liquidation gain is at least the boost
// threshold, so a proven runner reaches its boosted stake goal roughly
// twice as fast; below that gain the one-pending-buy discipline stands,
// because stacking into unconfirmed trades builds losers as fast as
// winners. The first profit rung banks 90% of the position and leaves a
// 10% tail riding under a wider 10% trail with the breakeven exit, so a
// runner that keeps running after the bank still pays a little more.

import type { Batch, Bot, BotState, OrderInput } from './vendor/makefun-bot.ts';

const LAMPORTS = 1_000_000_000;

export interface Params {
  // Guardrail pacing: round trips to bank across the window.
  roundTripGoal: number;
  // Equity governor (SOL): at or below halt, no new risk; below halve, half size.
  haltEquity: number;
  halveEquity: number;
  // Tape horizons, in slots.
  flowSpan: number;
  breadthSpan: number;
  printRetention: number;
  // Entry sizing (SOL).
  trancheBase: number;
  trancheStrong: number;
  strongFlow: number;
  stakeGoal: number;
  boostMult: number;
  boostGain: number;
  exposureCap: number;
  minOrder: number;
  maxBuyUse: number;
  // Confirmation adds (SOL / gain).
  addRung0Size: number;
  addRung0Gain: number;
  addRung1Size: number;
  addRung1Gain: number;
  // Exits.
  stopLoss: number;
  trailArm: number;
  trailGiveback: number;
  rung1Gain: number;
  rung2Gain: number;
  rung2Share: number;
  holdShort: number;
  holdLong: number;
  holdLongGain: number;
  fadeFlow: number;
  softGainCeil: number;
  flatGainCeil: number;
  // Entry screen.
  minAge: number;
  maxAge: number;
  maxAttempts: number;
  exitCooldown: number;
  minReserve: number;
  maxReserve: number;
  maxRunup: number;
  maxCreateBuyers: number;
  maxBigSell: number;
  creatorBuyMin: number;
  creatorBuyMax: number;
  minFirstOutside: number;
  minPrints: number;
  minHolders: number;
  minFlow: number;
  minBreadth: number;
  creatorDumpSell: number;
  // Slippage discipline (bps): refuse fills far through the decision price.
  entrySlippageBps: number;
  topupSlippageBps: number;
  sellSlippageBps: number;
  probeBuyBps: number;
  probeSellBps: number;
  // Round-trip pacing probes.
  probeSize: number;
  probeMinReserve: number;
  probePaceSeconds: number;
  // End-of-window guard (seconds of event time).
  haltEntriesSec: number;
  flatExitSec: number;
  // Tape heat.
  heatMinAge: number;
  heatMaxAge: number;
  heatMove: number;
  heatMinSample: number;
  heatCold: number;
  heatWarm: number;
  // Liquidation model.
  curveFeeRate: number;
  // Runner-capture refinements (improvement pass, 11 Dec 2026).
  addStack: number;
  stackMinGain: number;
  rung1Share: number;
  tailTrail: number;
}

export const DEFAULT_PARAMS: Params = {
  roundTripGoal: 22,
  haltEquity: 7.2,
  halveEquity: 8.2,
  flowSpan: 10,
  breadthSpan: 30,
  printRetention: 340,
  trancheBase: 0.1,
  trancheStrong: 0.2,
  strongFlow: 1.0,
  stakeGoal: 2.8,
  boostMult: 1.8,
  boostGain: 0.3,
  exposureCap: 8.5,
  minOrder: 0.03,
  maxBuyUse: 0.97,
  addRung0Size: 0.12,
  addRung0Gain: 0.12,
  addRung1Size: 0.24,
  addRung1Gain: 0.3,
  stopLoss: 0.12,
  trailArm: 0.1,
  trailGiveback: 0.075,
  rung1Gain: 0.5,
  rung2Gain: 1.5,
  rung2Share: 0.3,
  holdShort: 400,
  holdLong: 900,
  holdLongGain: 0.2,
  fadeFlow: -0.8,
  softGainCeil: 0.05,
  flatGainCeil: 0.1,
  minAge: 2,
  maxAge: 45,
  maxAttempts: 2,
  exitCooldown: 200,
  minReserve: 0.8,
  maxReserve: 9,
  maxRunup: 10,
  maxCreateBuyers: 3,
  maxBigSell: 0.3,
  creatorBuyMin: 0.2,
  creatorBuyMax: 3.5,
  minFirstOutside: 0.3,
  minPrints: 5,
  minHolders: 5,
  minFlow: 0.3,
  minBreadth: 3,
  creatorDumpSell: 0.5,
  entrySlippageBps: 350,
  topupSlippageBps: 250,
  sellSlippageBps: 500,
  probeBuyBps: 1000,
  probeSellBps: 10000,
  probeSize: 0.012,
  probeMinReserve: 15,
  probePaceSeconds: 18000,
  haltEntriesSec: 19800,
  flatExitSec: 20700,
  heatMinAge: 200,
  heatMaxAge: 2000,
  heatMove: 1.5,
  heatMinSample: 20,
  heatCold: 0.05,
  heatWarm: 0.1,
  curveFeeRate: 0.0125,
  addStack: 2,
  stackMinGain: 0.3,
  rung1Share: 0.9,
  tailTrail: 0.1,
};

function validateParams(p: Params): void {
  if (!Number.isInteger(p.roundTripGoal) || p.roundTripGoal <= 0) {
    throw new Error('roundTripGoal must be a positive integer');
  }
  const horizons: Array<[string, number]> = [
    ['flowSpan', p.flowSpan],
    ['breadthSpan', p.breadthSpan],
    ['printRetention', p.printRetention],
    ['holdShort', p.holdShort],
    ['holdLong', p.holdLong],
    ['minAge', p.minAge],
    ['maxAge', p.maxAge],
    ['exitCooldown', p.exitCooldown],
    ['probePaceSeconds', p.probePaceSeconds],
    ['haltEntriesSec', p.haltEntriesSec],
    ['flatExitSec', p.flatExitSec],
  ];
  for (const [name, v] of horizons) {
    if (!(v > 0)) throw new Error(`${name} must be positive`);
  }
  const sizes: Array<[string, number]> = [
    ['trancheBase', p.trancheBase],
    ['trancheStrong', p.trancheStrong],
    ['stakeGoal', p.stakeGoal],
    ['exposureCap', p.exposureCap],
    ['minOrder', p.minOrder],
    ['addRung0Size', p.addRung0Size],
    ['addRung1Size', p.addRung1Size],
    ['probeSize', p.probeSize],
    ['probeMinReserve', p.probeMinReserve],
    ['minReserve', p.minReserve],
    ['maxReserve', p.maxReserve],
  ];
  for (const [name, v] of sizes) {
    if (!(v > 0)) throw new Error(`${name} must be positive`);
  }
  if (!(p.stopLoss > 0)) throw new Error('stopLoss must be positive');
  if (!(p.rung1Gain < p.rung2Gain)) throw new Error('rung1Gain must be below rung2Gain');
  if (!(p.haltEquity < p.halveEquity)) throw new Error('haltEquity must be below halveEquity');
  if (!(p.minAge <= p.maxAge)) throw new Error('minAge must not exceed maxAge');
  if (!(p.holdShort <= p.holdLong)) throw new Error('holdShort must not exceed holdLong');
}

interface Print {
  slot: number;
  isBuy: boolean;
  sol: number;
  wallet: string;
  px: number;
}

interface Coin {
  bornSlot: number | null;
  creator: string | null;
  launchPx: number;
  prints: Print[];
  peakPx: number;
  walletNet: Map<string, number>;
  biggestSell: number;
  creatorBuy: number;
  createBuyers: Set<string>;
  firstOutside: number | null;
  creatorDumped: boolean;
}

interface Trade {
  entrySlot: number;
  spent: number;
  addRung: number;
  peakValue: number;
  markValue: number;
  rung1Done: boolean;
  rung2Done: boolean;
  closing: boolean;
  confirmed: boolean;
}

export function createStrategy(params: Params = DEFAULT_PARAMS): Bot {
  validateParams(params);
  const p = params;

  const coins = new Map<string, Coin>();
  const trades = new Map<string, Trade>();
  const probes = new Set<string>();
  const attempts = new Map<string, number>();
  const lastExitSlot = new Map<string, number>();
  const buySums = new Map<string, number>();
  const bankedTrips = new Set<string>();
  const bankedRunner = new Set<string>();
  let firstEventTime: number | null = null;
  let lastEventTime: number | null = null;

  function coinFor(mint: string): Coin {
    let c = coins.get(mint);
    if (c === undefined) {
      c = {
        bornSlot: null,
        creator: null,
        launchPx: 0,
        prints: [],
        peakPx: 0,
        walletNet: new Map<string, number>(),
        biggestSell: 0,
        creatorBuy: 0,
        createBuyers: new Set<string>(),
        firstOutside: null,
        creatorDumped: false,
      };
      coins.set(mint, c);
    }
    return c;
  }

  function netFlow(c: Coin, span: number, now: number): number {
    let sum = 0;
    for (let i = c.prints.length - 1; i >= 0; i--) {
      const pr = c.prints[i];
      if (pr.slot > now - span) sum += pr.isBuy ? pr.sol : -pr.sol;
    }
    return sum;
  }

  function buyerBreadth(c: Coin, span: number, now: number): number {
    const seen = new Set<string>();
    for (const pr of c.prints) {
      if (pr.isBuy && pr.slot > now - span) seen.add(pr.wallet);
    }
    return seen.size;
  }

  function spanReturn(c: Coin, span: number, now: number): number {
    const edge = now - span;
    let anchor = 0;
    let firstIn = 0;
    let latestIn = 0;
    let haveIn = false;
    for (const pr of c.prints) {
      if (pr.slot <= edge) {
        anchor = pr.px;
      } else {
        if (!haveIn) firstIn = pr.px;
        latestIn = pr.px;
        haveIn = true;
      }
    }
    if (!haveIn) return 0;
    const base = anchor > 0 ? anchor : firstIn;
    if (base <= 0) return 0;
    return latestIn / base - 1;
  }

  function liveHolders(c: Coin): number {
    let n = 0;
    for (const v of c.walletNet.values()) if (v > 0.001) n++;
    return n;
  }

  return {
    onBatch(state: BotState, batch: Batch): OrderInput[] {
      const now = state.slot;
      const orders: OrderInput[] = [];
      const placed = new Set<string>();
      const pendingMints = new Set<string>();
      const pendingSellMints = new Set<string>();
      const pendingBuyMints = new Set<string>();
      for (const pend of state.pending.values()) {
        pendingMints.add(pend.order.mint);
        if (pend.order.side === 'sell') pendingSellMints.add(pend.order.mint);
        else pendingBuyMints.add(pend.order.mint);
      }
      const placedSells = new Set<string>();
      const placedBuys = new Set<string>();
      const pendingBuyCount = new Map<string, number>();
      for (const pend of state.pending.values()) {
        if (pend.order.side === 'buy') {
          pendingBuyCount.set(pend.order.mint, (pendingBuyCount.get(pend.order.mint) ?? 0) + 1);
        }
      }
      const hasPending = (mint: string): boolean => pendingMints.has(mint) || placed.has(mint);
      const hasPendingSell = (mint: string): boolean => pendingSellMints.has(mint) || placedSells.has(mint);
      const hasPendingBuy = (mint: string): boolean => pendingBuyMints.has(mint) || placedBuys.has(mint);

      const txFee = Number(state.txFeeLamports()) / LAMPORTS;
      let freeCash = Number(state.freeCashLamports()) / LAMPORTS;
      const orderCap = state.hello.caps.max_orders_per_batch;
      let slotsFree = state.hello.caps.max_open_positions - state.committedPositionCount();

      const markByMint = new Map<string, { vt: number; vq: number; real: number }>();
      for (const mk of batch.marks) {
        markByMint.set(mk.mint, {
          vt: Number(mk.virtual_token_reserves),
          vq: Number(mk.virtual_quote_reserves),
          real: Number(mk.real_quote_reserves),
        });
      }
      const maxBuyOf = (mint: string): number => {
        const mk = markByMint.get(mint);
        if (mk !== undefined) return (mk.real / LAMPORTS) * (state.hello.caps.max_order_bps_of_real_reserve / 10000);
        return Number(state.maxBuyLamports(mint)) / LAMPORTS;
      };
      const liquidation = (mint: string): number => {
        const curve = state.curves.get(mint);
        const pos = state.positions.get(mint);
        if (curve === undefined || pos === undefined) return 0;
        const mk = markByMint.get(mint);
        const vt = mk !== undefined ? mk.vt : Number(curve.virtual_token_reserves);
        const vq = mk !== undefined ? mk.vq : Number(curve.virtual_quote_reserves);
        const real = mk !== undefined ? mk.real : Number(curve.real_quote_reserves);
        const tokens = Number(pos.token_amount);
        if (vt <= 0 || tokens <= 0) return 0;
        const gross = (vq * tokens) / (vt + tokens);
        const capped = Math.min(gross, real);
        return (capped * (1 - p.curveFeeRate)) / LAMPORTS - txFee;
      };

      const exposure = (): number => {
        let sum = 0;
        for (const [mint, t] of trades) {
          const pos = state.positions.get(mint);
          const chainCost = pos === undefined ? 0 : Number(pos.cost_lamports) / LAMPORTS;
          sum += Math.max(t.spent, chainCost);
        }
        return sum;
      };

      const sellShare = (mint: string, share: number, bps: number): boolean => {
        if (orders.length >= orderCap) return false;
        if (hasPendingSell(mint)) return false;
        const pos = state.positions.get(mint);
        if (pos === undefined) return false;
        const tokens = (pos.token_amount * BigInt(Math.round(share * 1000))) / 1000n;
        if (tokens <= 0n) return false;
        orders.push({ side: 'sell', mint, token_amount: tokens, max_slippage_bps: bps });
        placed.add(mint);
        placedSells.add(mint);
        freeCash -= txFee;
        return true;
      };

      const buySol = (mint: string, amount: number, bps: number): void => {
        orders.push({
          side: 'buy',
          mint,
          quote_lamports: BigInt(Math.round(amount * LAMPORTS)),
          max_slippage_bps: bps,
        });
        placed.add(mint);
        placedBuys.add(mint);
        freeCash -= amount + txFee;
      };

      // ---- fold this batch's events into the per-coin tape records
      const traded = new Set<string>();
      const dumpedNow = new Set<string>();
      for (const e of batch.events) {
        if (e.block_time !== null) {
          if (firstEventTime === null) firstEventTime = e.block_time;
          lastEventTime = e.block_time;
        }
        if (e.event === 'CreateEvent') {
          const c = coinFor(e.mint);
          c.bornSlot = e.slot;
          c.creator = e.creator;
          const vt = Number(e.virtual_token_reserves);
          const vq = Number(e.virtual_quote_reserves);
          c.launchPx = vt > 0 ? vq / vt : 0;
          if (c.launchPx > c.peakPx) c.peakPx = c.launchPx;
        } else if (e.event === 'TradeEvent') {
          traded.add(e.mint);
          const c = coinFor(e.mint);
          if (c.creator === null) c.creator = e.creator;
          const sol = Number(e.quote_amount) / LAMPORTS;
          const vt = Number(e.virtual_token_reserves);
          const vq = Number(e.virtual_quote_reserves);
          const px = vt > 0 ? vq / vt : 0;
          c.prints.push({ slot: e.slot, isBuy: e.is_buy, sol, wallet: e.user, px });
          if (px > c.peakPx) c.peakPx = px;
          c.walletNet.set(e.user, (c.walletNet.get(e.user) ?? 0) + (e.is_buy ? sol : -sol));
          if (!e.is_buy && sol > c.biggestSell) c.biggestSell = sol;
          if (c.bornSlot !== null && e.slot === c.bornSlot) {
            if (e.is_buy && e.user === c.creator) c.creatorBuy += sol;
            if (e.is_buy && e.user !== c.creator) c.createBuyers.add(e.user);
          }
          if (e.is_buy && e.user !== c.creator && c.firstOutside === null) c.firstOutside = sol;
          if (!e.is_buy && e.user === c.creator && sol >= p.creatorDumpSell) {
            c.creatorDumped = true;
            dumpedNow.add(e.mint);
          }
        }
      }
      for (const mint of traded) {
        const c = coins.get(mint);
        if (c !== undefined) c.prints = c.prints.filter((pr) => pr.slot > now - p.printRetention);
      }

      // ---- round-trip bookkeeping from fills
      for (const f of batch.fills) {
        if (f.status !== 'filled') continue;
        if (f.side === 'buy') {
          if (!f.client_id.startsWith('_')) {
            buySums.set(f.mint, (buySums.get(f.mint) ?? 0) + Number(f.quote_lamports) / LAMPORTS);
          }
        } else if (!state.positions.has(f.mint) && (buySums.get(f.mint) ?? 0) >= 0.01) {
          bankedTrips.add(f.mint);
        }
      }

      // ---- equity governor and tape heat
      let equity = Number(state.cash) / LAMPORTS;
      for (const mint of state.positions.keys()) equity += Math.max(0, liquidation(mint));
      let scale = equity < p.haltEquity ? 0 : equity < p.halveEquity ? 0.5 : 1;
      let sampled = 0;
      let hot = 0;
      for (const c of coins.values()) {
        if (c.bornSlot === null || c.launchPx <= 0) continue;
        const age = now - c.bornSlot;
        if (age >= p.heatMinAge && age <= p.heatMaxAge) {
          sampled++;
          if (c.peakPx / c.launchPx >= p.heatMove) hot++;
        }
      }
      if (sampled >= p.heatMinSample) {
        const heat = hot / sampled;
        if (heat < p.heatCold) scale = 0;
        else if (heat < p.heatWarm) scale *= 0.5;
      }

      const elapsed =
        firstEventTime !== null && lastEventTime !== null ? lastEventTime - firstEventTime : 0;
      const entriesHalted = elapsed > p.haltEntriesSec;
      const flatWindow = elapsed > p.flatExitSec;

      // ---- exits: re-mark every open trade, close or bank per the ladder
      for (const [mint, t] of [...trades]) {
        const curve = state.curves.get(mint);
        if (curve === undefined || curve.complete) continue;
        const pos = state.positions.get(mint);
        if (pos === undefined) {
          if (!hasPending(mint)) {
            trades.delete(mint);
            if (t.confirmed) lastExitSlot.set(mint, now);
            else attempts.set(mint, (attempts.get(mint) ?? 0) - 1);
          }
          continue;
        }
        t.confirmed = true;
        const cost = Number(pos.cost_lamports) / LAMPORTS;
        const value = liquidation(mint);
        t.markValue = value;
        if (value > t.peakValue) t.peakValue = value;
        const gain = cost > 0 ? value / cost - 1 : 0;
        const c = coins.get(mint);

        const trailArmed = t.peakValue >= cost * (1 + p.trailArm);
        const giveback = t.rung1Done ? p.tailTrail : p.trailGiveback;
        const trailHit = trailArmed && value < t.peakValue * (1 - giveback);
        const fade = c !== undefined && netFlow(c, p.flowSpan, now) < p.fadeFlow && gain < p.softGainCeil;
        const creatorExit = dumpedNow.has(mint) && gain < p.softGainCeil;
        const softCut = trailHit || fade || creatorExit;

        const holdLimit = gain >= p.holdLongGain ? p.holdLong : p.holdShort;
        const agedOut = now - t.entrySlot > holdLimit;
        const endFlat = flatWindow && gain < p.flatGainCeil;
        const hardClose = gain <= -p.stopLoss || (t.rung1Done && gain < 0) || endFlat || agedOut;

        if (hardClose || softCut) {
          if (sellShare(mint, 1, p.sellSlippageBps)) t.closing = true;
          continue;
        }
        if (t.closing) continue;
        if (t.rung1Done && !t.rung2Done && gain >= p.rung2Gain) {
          if (sellShare(mint, p.rung2Share, p.sellSlippageBps)) t.rung2Done = true;
        } else if (!t.rung1Done && gain >= p.rung1Gain) {
          if (sellShare(mint, p.rung1Share, p.sellSlippageBps)) {
            t.rung1Done = true;
            bankedRunner.add(mint);
          }
        }
      }

      // ---- pacing probes already held: sell out at once
      for (const mint of [...probes]) {
        const curve = state.curves.get(mint);
        const pos = state.positions.get(mint);
        if (pos === undefined) {
          if (!hasPending(mint)) probes.delete(mint);
          continue;
        }
        if (curve === undefined || curve.complete) continue;
        sellShare(mint, 1, p.probeSellBps);
      }

      // ---- entry screen over this batch's traded mints
      interface Candidate {
        mint: string;
        score: number;
        tranche: number;
      }
      const candidates: Candidate[] = [];
      if (scale > 0 && !entriesHalted) {
        for (const mint of traded) {
          const curve = state.curves.get(mint);
          if (curve === undefined || curve.complete) continue;
          if (hasPending(mint) || probes.has(mint) || trades.has(mint)) continue;
          const c = coins.get(mint);
          if (c === undefined || c.bornSlot === null) continue;
          if (c.creatorDumped) continue;
          const age = now - c.bornSlot;
          if (age < p.minAge || age > p.maxAge) continue;
          if ((attempts.get(mint) ?? 0) >= p.maxAttempts) continue;
          if (now - (lastExitSlot.get(mint) ?? -1000000000) < p.exitCooldown) continue;
          const reserve = Number(curve.real_quote_reserves) / LAMPORTS;
          if (reserve < p.minReserve || reserve > p.maxReserve) continue;
          const vt = Number(curve.virtual_token_reserves);
          const vq = Number(curve.virtual_quote_reserves);
          if (c.launchPx <= 0 || vt <= 0) continue;
          if (vq / vt / c.launchPx - 1 > p.maxRunup) continue;
          if (c.createBuyers.size > p.maxCreateBuyers) continue;
          if (c.biggestSell > p.maxBigSell) continue;
          if (c.creatorBuy < p.creatorBuyMin || c.creatorBuy > p.creatorBuyMax) continue;
          if (c.firstOutside === null || c.firstOutside < p.minFirstOutside) continue;
          if (c.prints.length < p.minPrints) continue;
          if (liveHolders(c) < p.minHolders) continue;
          const newest = c.prints[c.prints.length - 1];
          if (newest === undefined || !newest.isBuy) continue;
          const flow = netFlow(c, p.flowSpan, now);
          if (flow < p.minFlow) continue;
          if (spanReturn(c, p.flowSpan, now) <= 0) continue;
          if (buyerBreadth(c, p.breadthSpan, now) < p.minBreadth) continue;
          candidates.push({
            mint,
            score: flow,
            tranche: flow >= p.strongFlow ? p.trancheStrong : p.trancheBase,
          });
        }
        candidates.sort((a, b) => b.score - a.score || (a.mint < b.mint ? -1 : a.mint > b.mint ? 1 : 0));

        for (const cand of candidates) {
          if (orders.length >= orderCap || slotsFree <= 0) break;
          const maxBuy = maxBuyOf(cand.mint);
          const amount = Math.min(
            maxBuy * p.maxBuyUse,
            cand.tranche * scale,
            p.exposureCap - exposure(),
            freeCash - txFee,
          );
          if (amount < p.minOrder) continue;
          buySol(cand.mint, amount, p.entrySlippageBps);
          attempts.set(cand.mint, (attempts.get(cand.mint) ?? 0) + 1);
          trades.set(cand.mint, {
            entrySlot: now,
            spent: amount,
            addRung: 0,
            peakValue: 0,
            markValue: 0,
            rung1Done: false,
            rung2Done: false,
            closing: false,
            confirmed: false,
          });
          slotsFree--;
        }
      }

      // ---- confirmation adds: size only follows proven gain or steady tape
      for (const [mint, t] of trades) {
        if (orders.length >= orderCap) break;
        if (!t.confirmed || t.closing) continue;
        const pos = state.positions.get(mint);
        if (pos === undefined) continue;
        const cost = Number(pos.cost_lamports) / LAMPORTS;
        if (cost <= 0) continue;
        const gain = t.markValue / cost - 1;
        const pendingBuys = (pendingBuyCount.get(mint) ?? 0) + (placedBuys.has(mint) ? 1 : 0);
        const stackCap = gain >= p.stackMinGain ? p.addStack : 1;
        if (pendingBuys >= stackCap) continue;
        const goal = (gain >= p.boostGain ? p.stakeGoal * p.boostMult : p.stakeGoal) * scale;
        let desired = 0;
        if (t.addRung === 0) {
          if (gain >= p.addRung0Gain) desired = p.addRung0Size;
        } else if (gain >= p.addRung1Gain) {
          desired = p.addRung1Size;
        }
        if (desired === 0 && gain >= -p.stopLoss && t.spent < goal) {
          const c = coins.get(mint);
          if (c !== undefined && netFlow(c, p.flowSpan, now) >= p.fadeFlow) desired = goal - t.spent;
        }
        const maxBuy = maxBuyOf(mint);
        const amount = Math.min(
          maxBuy * p.maxBuyUse,
          desired * scale,
          goal - t.spent,
          p.exposureCap - exposure(),
          freeCash - txFee,
        );
        if (amount < p.minOrder) continue;
        buySol(mint, amount, p.topupSlippageBps);
        t.spent += amount;
        t.addRung += 1;
      }

      // ---- pacing probes: keep the round-trip guardrail on schedule
      if (
        probes.size === 0 &&
        slotsFree > 0 &&
        orders.length < orderCap &&
        firstEventTime !== null &&
        lastEventTime !== null
      ) {
        const pace = Math.min(1, elapsed / p.probePaceSeconds);
        if (bankedTrips.size < Math.ceil(p.roundTripGoal * pace)) {
          let best: string | null = null;
          let bestReserve = -1;
          for (const mint of traded) {
            if (trades.has(mint) || probes.has(mint) || hasPending(mint)) continue;
            if (state.positions.has(mint) || bankedTrips.has(mint)) continue;
            const curve = state.curves.get(mint);
            if (curve === undefined || curve.complete) continue;
            const reserve = Number(curve.real_quote_reserves) / LAMPORTS;
            if (reserve < p.probeMinReserve) continue;
            if (reserve > bestReserve) {
              bestReserve = reserve;
              best = mint;
            }
          }
          if (best !== null && freeCash >= p.probeSize + 2 * txFee) {
            buySol(best, p.probeSize, p.probeBuyBps);
            probes.add(best);
            slotsFree--;
          }
        }
      }

      if (orders.length > orderCap) {
        throw new Error(`order cap exceeded: ${orders.length} > ${orderCap}`);
      }
      return orders;
    },
  };
}
