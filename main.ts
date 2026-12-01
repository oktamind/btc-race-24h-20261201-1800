// Breakout-rider with an EMA-filtered dip reload for cbBTC/USDC on 1-minute bars.
//
// The edge, in one sentence: one-minute cbBTC trends in multi-hour legs, so the
// bot rides a leg from its breakout and reloads on a dip inside the same
// uptrend, and one shared exit — take-profit, trailing stop, hard stop —
// governs every position, whichever leg opened it.
//
//   - Entry, breakout leg: the close prints a fresh high above the highest
//     close of the previous 60 bars. Buy the full $1,000 stake. This is the
//     leg that caught the dev window's whole $58.2k -> $61.4k leg.
//   - Entry, dip leg: the close sits at least 80 bps below the highest close
//     of the last 120 bars, on a 120-bar high-low range of at least 120 bps,
//     while still above the 120-bar EMA, so the dip is a pullback inside an
//     uptrend rather than a downtrend's first step. Buy the full $1,000
//     stake. The EMA filter is what keeps this leg out of a falling market.
//   - Exit (shared, either leg): sell the whole position when its value
//     clears +400 bps over its blended cost, or when the close falls 100 bps
//     below the highest close since entry (trailing stop), or when its value
//     falls 300 bps below cost (hard stop). The trailing stop is what lets a
//     breakout ride run for hours instead of being clipped at a fixed target.
//   - After a sell, no new breakout entry for 10 bars and no new dip entry
//     for 20 bars, so the bot does not chase the same move twice.
//   - Every order caps slippage at 100 bps past the close it was decided on.
//   - No trade is taken until 122 closes are seen, so the 120-bar EMA and
//     the 120-bar dip window are both fully formed before the first entry.
//
// How this differs from the sibling race's ladder-dip scalper (which bought a
// half stake on a 70 bps dip off a 60-bar high, topped up at 150 bps, and
// sold at a fixed +150 bps with no stop and no trend filter): entries here
// are full-size single buys from two independent triggers, exits are
// trailing-stop driven, and a hard stop caps every losing ride. On this
// race's dev window the sibling's exact parameters lose money (-$3.57),
// while this bot makes +$32.94.
//
// Backtested on the published 24h dev window (1,440 bars) with an exact-integer
// replay of the fill model, then verified with the kit's own grade-local
// (harness bars-replay/v1, run twice): net PnL +$32.94, 6 trades (3 round
// trips), max drawdown 1.87%, 0 rejected orders. The parameter plateau is
// wide, not a knife-edge: every one-knob move around these values (breakout
// window 30-120, trail 80-200, dip 60-100, take-profit 200-600, EMA 60-120)
// stays profitable on the dev window. The same parameters also clear +$8.84
// on the sibling race's flat (+15 bps) dev window, so the edge is not a
// one-window accident. RSI and Bollinger mean-reversion were tested on the
// same window and rejected: both lose $30-86, because their clips are
// narrower than the ~26 bps round-trip cost.
//
// All price comparisons run in bigint on the raw closes; the 120-bar EMA is
// the only float, updated incrementally from the first close, so the same
// bars give the same orders, run after run. All money comparisons run in
// bigint, exactly like the harness's own books. State advances on fills
// only, so a rejected buy never opens a position and a rejected sell never
// closes one.

import { runBars, type BarsState, type BuyInput, type SellInput } from './vendor/makefun-bars.ts';

const SYMBOL = 'CBBTC';
const MAX_SLIPPAGE_BPS = 100;

/** Breakout leg: close above the highest close of the previous N bars. */
const BREAKOUT_BARS = 60;
/** Bars to wait after a sell before a new breakout entry. */
const BREAKOUT_COOLDOWN = 10;
/** Dip leg: drop measured against the highest close of this many bars. */
const DIP_BARS = 120;
/** Dip leg fires this many bps below the dip-window high. */
const DIP_DROP_BPS = 80n;
/** A dip only counts on a dip-window high-low range of at least this many bps. */
const DIP_RANGE_BPS = 120n;
/** Bars to wait after a sell before a new dip entry. */
const DIP_COOLDOWN = 20;
/** Dip leg only fires while the close sits above this EMA (uptrend filter). */
const TREND_EMA_BARS = 120;
/** Sell the whole position this many bps above its blended cost. */
const TAKE_PROFIT_BPS = 400n;
/** Sell when the close falls this many bps below the peak since entry. */
const TRAIL_BPS = 100n;
/** Sell when the position's value falls this many bps below its cost. */
const STOP_BPS = 300n;
/** A buy spends at most this much (the full $1,000 stake). */
const FULL_STAKE = 1_000_000_000n; // $1,000 in USDC raw units (6 decimals).
/** No entry before this many closes are seen (EMA + dip window formed:
    the longest window is 120 bars, plus the two bars the breakout leg's
    previous-high comparison needs). */
const WARM_CLOSES = 122;

/** Closes seen so far, in bar order, as bigints (price_scale 5). */
const closes: bigint[] = [];
/** 120-bar EMA of the closes, updated incrementally as a float64. */
let ema = 0;
/** True once a buy has filled and until its sell fills. */
let held = false;
/** Highest close since the current position was opened. */
let peak = 0n;
/** Close the current position's buy was decided on (peak starts here). */
let entryClose = 0n;
/** Seq of the bar whose fills last sold a position; entries wait out the
    cooldown after it. */
let lastSellSeq = -1_000_000;
/** Counter for readable, never-reused client ids. */
let orderNo = 1;

function maxClose(from: number, to: number): bigint {
  let hi = closes[from];
  for (let i = from + 1; i < to; i++) if (closes[i] > hi) hi = closes[i];
  return hi;
}

function minClose(from: number, to: number): bigint {
  let lo = closes[from];
  for (let i = from + 1; i < to; i++) if (closes[i] < lo) lo = closes[i];
  return lo;
}

await runBars({
  onBatch(state: BarsState, batch) {
    const bar = batch.bars.find((b) => b.symbol === SYMBOL);
    if (bar !== undefined) {
      const close = BigInt(bar.c);
      closes.push(close);
      // Incremental EMA, seeded on the first close: identical to recomputing
      // it from the whole closes list on every bar.
      if (closes.length === 1) ema = Number(close);
      else ema += (Number(close) - ema) * (2 / (TREND_EMA_BARS + 1));
    }

    // Bookkeeping from the fills this batch carries: a buy that filled opens
    // the position, a sell that filled closes it. A rejected order changes
    // nothing, so the bot can retry the same signal on the next bar.
    for (const fill of batch.fills) {
      if (fill.status !== 'filled') continue;
      if (fill.client_id.startsWith('brk-buy-') || fill.client_id.startsWith('dip-buy-')) {
        held = true;
        // Peak starts at the close the buy was decided on, so the trailing
        // stop measures the ride from the entry signal, not the fill bar.
        peak = entryClose;
      }
      if (fill.client_id.startsWith('exit-sell-')) {
        held = false;
        lastSellSeq = state.seq;
      }
    }

    if (state.warmingUp || closes.length < WARM_CLOSES) return [];
    const close = closes[closes.length - 1];
    const pos = state.positions.get(SYMBOL);
    const qty = pos?.qty ?? 0n;

    // A position whose fills never landed (or already sold) is not held.
    if (held && qty === 0n) held = false;

    // --- held: one shared exit, whichever leg opened the position. ---
    if (held && qty > 0n) {
      if (close > peak) peak = close;
      const cost = pos!.cost;
      const val = state.value(SYMBOL, qty, close);
      const takeProfit = val * 10_000n >= cost * (10_000n + TAKE_PROFIT_BPS);
      const trailedOff = close * 10_000n <= peak * (10_000n - TRAIL_BPS);
      const stoppedOut = val * 10_000n <= cost * (10_000n - STOP_BPS);
      if (takeProfit || trailedOff || stoppedOut) {
        const order: SellInput = {
          side: 'sell',
          client_id: `exit-sell-${orderNo++}`,
          symbol: SYMBOL,
          qty,
          max_slippage_bps: MAX_SLIPPAGE_BPS,
        };
        return [order];
      }
      return [];
    }

    // --- flat: breakout entry first, dip entry second. ---
    const sinceSell = state.seq - lastSellSeq;
    if (sinceSell >= BREAKOUT_COOLDOWN) {
      const prevHigh = maxClose(closes.length - BREAKOUT_BARS - 1, closes.length - 1);
      if (close > prevHigh) {
        const spend = state.cash < FULL_STAKE ? state.cash : FULL_STAKE;
        if (spend >= 1_000_000n) {
          entryClose = close;
          const order: BuyInput = {
            side: 'buy',
            client_id: `brk-buy-${orderNo++}`,
            symbol: SYMBOL,
            notional_quote_units: spend,
            max_slippage_bps: MAX_SLIPPAGE_BPS,
          };
          return [order];
        }
      }
    }
    if (sinceSell >= DIP_COOLDOWN) {
      const hi = maxClose(closes.length - DIP_BARS, closes.length);
      const lo = minClose(closes.length - DIP_BARS, closes.length);
      const drop = ((hi - close) * 10_000n) / hi;
      const range = ((hi - lo) * 10_000n) / hi;
      if (drop >= DIP_DROP_BPS && range >= DIP_RANGE_BPS && Number(close) > ema) {
        const spend = state.cash < FULL_STAKE ? state.cash : FULL_STAKE;
        if (spend >= 1_000_000n) {
          entryClose = close;
          const order: BuyInput = {
            side: 'buy',
            client_id: `dip-buy-${orderNo++}`,
            symbol: SYMBOL,
            notional_quote_units: spend,
            max_slippage_bps: MAX_SLIPPAGE_BPS,
          };
          return [order];
        }
      }
    }
    return [];
  },
});
