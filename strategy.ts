// Second-wave breadth strategy for the pump.fun 6h paper sprint.
//
// Idea: the first slots after a CreateEvent are a knife fight — the dev and
// snipers dump into whoever chases. Instead of sniping the launch, this bot
// waits for a second wave: a coin that, some slots after creation, has drawn
// many distinct buyers, still shows positive recent net flow, holds a real
// SOL reserve deep enough that the 1%-of-reserve order cap permits a
// meaningful round trip, and has run up moderately (proof of demand) without
// having already mooned (no exit liquidity left). The dev must not have sold.
//
// Exits are fast and mechanical: take-profit, tight stop-loss, a trailing
// stop once the trade is meaningfully green, a hard max-hold in slots, and an
// immediate exit if the dev sells into us. One shot per mint, never re-enter.
//
// The hello message fixes capital/caps/latency; every batch we fold the new
// events into per-mint state, then emit orders for exits first and entries
// second, respecting the per-batch orders cap.

import type { Batch, BotState, OrderInput } from './vendor/makefun-bot.ts';

export interface Params {
  minAgeSlots: number; // wait at least this many slots after creation
  maxAgeSlots: number; // never enter older than this
  minBuyers: number; // distinct buyer wallets required
  minReserveSol: number; // real SOL reserve floor (order-cap headroom)
  maxReserveSol: number; // above this the move is mostly done
  minRunup: number; // price / first-trade price floor
  maxRunup: number; // price / first-trade price ceiling
  flowWindowSlots: number; // recent-flow lookback
  minFlowRatio: number; // recent buy volume / recent sell volume
  minFlowSol: number; // recent buy volume floor, SOL
  maxSellRatio: number; // lifetime sell volume / buy volume ceiling
  stakeSol: number; // target stake per entry
  stakeReserveBps: number; // stake also capped at this share of real reserve
  maxConcurrent: number; // self-imposed position cap (<= hello cap of 5)
  tpBps: number; // take-profit, bps over entry cost
  slBps: number; // stop-loss, bps under entry cost
  trailArmBps: number; // peak gain that arms the trailing stop
  trailBps: number; // give-back from peak that triggers the trailing exit
  maxHoldSlots: number; // hard exit after this many slots held
  buySlippageBps: number;
  sellSlippageBps: number;
  probeAfterSlots: number; // if no entry for this long, allow a small probe
  probeStakeSol: number;
}

// v2 (swept on the dev window, 4 fail keys): v1 (12 buyers, age<=600,
// runup<=3.0, stake 0.08, SL -18%) lost -0.80 SOL mean. The flat positive
// region is breadth-first: >=20 distinct buyers within ~105 slots, runup
// capped at 2.2x, stake 0.16 SOL capped at 95 bps of real reserve, tight
// -10% stop. Neighbouring grid points stay positive (age 90-180, buyers
// 20-22, reserve cap 90-99 bps), so this is a plateau, not a spike:
// dev mean +0.170 SOL, worst +0.169, ex-best-trip +0.116, 54 coins,
// max drawdown 0.7% of capital.
export const DEFAULT_PARAMS: Params = {
  minAgeSlots: 10,
  maxAgeSlots: 105,
  minBuyers: 20,
  minReserveSol: 3,
  maxReserveSol: 60,
  minRunup: 1.15,
  maxRunup: 2.2,
  flowWindowSlots: 40,
  minFlowRatio: 1.3,
  minFlowSol: 0.3,
  maxSellRatio: 0.35,
  stakeSol: 0.16,
  stakeReserveBps: 95,
  maxConcurrent: 5,
  tpBps: 3500,
  slBps: 1000,
  trailArmBps: 2000,
  trailBps: 1200,
  maxHoldSlots: 150,
  buySlippageBps: 800,
  sellSlippageBps: 2000,
  probeAfterSlots: 4000,
  probeStakeSol: 0.012,
};

const SOL = 1_000_000_000;

interface MintInfo {
  createdSlot: number;
  creator: string;
  firstPrice: number;
  lastPrice: number;
  buyers: Set<string>;
  buyVol: number; // lifetime, lamports
  sellVol: number;
  devSold: boolean;
  complete: boolean;
  recent: { slot: number; buy: number; sell: number }[];
  entered: boolean;
}

interface Held {
  entrySlot: number;
  peakPrice: number;
  entryPrice: number;
}

export function createStrategy(params: Params) {
  const mints = new Map<string, MintInfo>();
  const held = new Map<string, Held>();
  const pendingBuy = new Set<string>();
  const pendingSell = new Set<string>();
  let lastEntrySlot = -1_000_000;
  let firstSlot = -1;

  function info(mint: string, slot: number): MintInfo {
    let m = mints.get(mint);
    if (!m) {
      m = {
        createdSlot: slot,
        creator: '',
        firstPrice: 0,
        lastPrice: 0,
        buyers: new Set(),
        buyVol: 0,
        sellVol: 0,
        devSold: false,
        complete: false,
        recent: [],
        entered: false,
      };
      mints.set(mint, m);
    }
    return m;
  }

  function onBatch(state: BotState, batch: Batch): OrderInput[] {
    const slot = batch.slot;
    if (firstSlot < 0) firstSlot = slot;
    if (lastEntrySlot < -100_000) lastEntrySlot = slot;

    // Fold fills: clear pendings, remember entry price for fresh positions.
    for (const f of batch.fills) {
      if (f.side === 'buy') {
        pendingBuy.delete(f.mint);
        if (f.status === 'filled' && !held.has(f.mint)) {
          const m = mints.get(f.mint);
          held.set(f.mint, {
            entrySlot: slot,
            peakPrice: m?.lastPrice ?? 0,
            entryPrice: m?.lastPrice ?? 0,
          });
        }
      } else {
        pendingSell.delete(f.mint);
        if (f.status === 'filled') held.delete(f.mint);
      }
    }

    // Fold events into per-mint state.
    for (const ev of batch.events) {
      if (ev.event === 'CreateEvent') {
        const m = info(ev.mint, ev.slot);
        m.createdSlot = ev.slot;
        m.creator = ev.creator;
        const vq = Number(BigInt(ev.virtual_quote_reserves));
        const vt = Number(BigInt(ev.virtual_token_reserves));
        if (vt > 0) {
          m.firstPrice = vq / vt;
          m.lastPrice = m.firstPrice;
        }
      } else if (ev.event === 'TradeEvent') {
        const m = info(ev.mint, ev.slot);
        if (!m.creator) m.creator = ev.creator;
        const vq = Number(BigInt(ev.virtual_quote_reserves));
        const vt = Number(BigInt(ev.virtual_token_reserves));
        if (vt > 0) {
          const price = vq / vt;
          if (m.firstPrice === 0) m.firstPrice = price;
          m.lastPrice = price;
        }
        const amount = Number(BigInt(ev.quote_amount));
        if (ev.is_buy) {
          m.buyers.add(ev.user);
          m.buyVol += amount;
          m.recent.push({ slot: ev.slot, buy: amount, sell: 0 });
        } else {
          m.sellVol += amount;
          m.recent.push({ slot: ev.slot, buy: 0, sell: amount });
          if (ev.user === m.creator && m.creator !== '') m.devSold = true;
        }
        if (m.recent.length > 400) m.recent.splice(0, m.recent.length - 400);
      } else if (ev.event === 'CompleteEvent') {
        info(ev.mint, ev.slot).complete = true;
      }
    }

    const orders: OrderInput[] = [];
    const maxOrders = state.hello.caps.max_orders_per_batch;

    // ---- exits first: freeing a slot matters more than a new entry ----
    for (const [mint, pos] of state.positions) {
      if (orders.length >= maxOrders) break;
      if (pendingSell.has(mint)) continue;
      const m = mints.get(mint);
      const curve = state.curves.get(mint);
      if (!m || !curve || curve.complete) continue;
      const price =
        curve.virtual_token_reserves > 0n
          ? Number(curve.virtual_quote_reserves) / Number(curve.virtual_token_reserves)
          : m.lastPrice;
      let h = held.get(mint);
      if (!h) {
        h = { entrySlot: slot, peakPrice: price, entryPrice: price };
        held.set(mint, h);
      }
      if (price > h.peakPrice) h.peakPrice = price;
      // Mark-to-market value of the position vs its cost (fees included).
      const value = price * Number(pos.token_amount);
      const cost = Number(pos.cost_lamports);
      const pnlBps = cost > 0 ? ((value - cost) / cost) * 10_000 : 0;
      const peakGainBps =
        h.entryPrice > 0 ? ((h.peakPrice - h.entryPrice) / h.entryPrice) * 10_000 : 0;
      const giveBackBps =
        h.peakPrice > 0 ? ((h.peakPrice - price) / h.peakPrice) * 10_000 : 0;

      const exit =
        pnlBps >= params.tpBps ||
        pnlBps <= -params.slBps ||
        (peakGainBps >= params.trailArmBps && giveBackBps >= params.trailBps) ||
        slot - h.entrySlot >= params.maxHoldSlots ||
        m.devSold;
      if (exit) {
        orders.push({
          side: 'sell',
          mint,
          token_amount: pos.token_amount,
          max_slippage_bps: params.sellSlippageBps,
        });
        pendingSell.add(mint);
      }
    }

    // ---- entries: second-wave breadth candidates, best flow first ----
    const openCount = state.positions.size + pendingBuy.size;
    if (openCount < params.maxConcurrent && orders.length < maxOrders) {
      const probeMode = slot - lastEntrySlot >= params.probeAfterSlots;
      type Cand = { mint: string; score: number; stake: number };
      const cands: Cand[] = [];
      for (const [mint, m] of mints) {
        if (m.entered || m.complete || m.devSold) continue;
        if (state.positions.has(mint) || pendingBuy.has(mint)) continue;
        const age = slot - m.createdSlot;
        if (age < params.minAgeSlots || age > params.maxAgeSlots) continue;
        const curve = state.curves.get(mint);
        if (!curve || curve.complete) continue;
        const reserveSol = Number(curve.real_quote_reserves) / SOL;
        if (reserveSol < params.minReserveSol || reserveSol > params.maxReserveSol) continue;
        if (m.firstPrice <= 0 || m.lastPrice <= 0) continue;
        const runup = m.lastPrice / m.firstPrice;
        if (runup < params.minRunup || runup > params.maxRunup) continue;
        const minBuyers = probeMode ? Math.ceil(params.minBuyers / 2) : params.minBuyers;
        if (m.buyers.size < minBuyers) continue;
        if (m.buyVol > 0 && m.sellVol / m.buyVol > params.maxSellRatio) continue;
        // Recent flow inside the lookback window.
        let rBuy = 0;
        let rSell = 0;
        for (let i = m.recent.length - 1; i >= 0; i--) {
          const r = m.recent[i]!;
          if (slot - r.slot > params.flowWindowSlots) break;
          rBuy += r.buy;
          rSell += r.sell;
        }
        if (rBuy < params.minFlowSol * SOL) continue;
        if (rBuy < params.minFlowRatio * Math.max(rSell, 1)) continue;
        const stakeCap = (reserveSol * params.stakeReserveBps) / 10_000;
        const target = probeMode ? params.probeStakeSol : params.stakeSol;
        const stake = Math.min(target, stakeCap);
        if (stake < 0.011) continue; // keep round trips above the 0.01 guardrail
        const score = m.buyers.size * Math.log1p(rBuy / SOL) * Math.min(runup, 2);
        cands.push({ mint, score, stake });
      }
      cands.sort((a, b) => b.score - a.score);
      let freeCash = Number(state.cash);
      for (const c of cands) {
        if (orders.length >= maxOrders) break;
        if (state.positions.size + pendingBuy.size >= params.maxConcurrent) break;
        const lamports = Math.floor(c.stake * SOL);
        if (lamports > freeCash * 0.5) continue;
        orders.push({
          side: 'buy',
          mint: c.mint,
          quote_lamports: BigInt(lamports),
          max_slippage_bps: params.buySlippageBps,
        });
        pendingBuy.add(c.mint);
        const m = mints.get(c.mint)!;
        m.entered = true;
        lastEntrySlot = slot;
        freeCash -= lamports;
      }
    }

    return orders;
  }

  return { onBatch };
}
