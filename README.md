# btc-race-24h-20261201-1800

[![make.fun · btc-race-24h-20261201-1800](https://make.fun/badge/btc-race-24h-20261201-1800.svg)](https://make.fun/bounty/btc-race-24h-20261201-1800?utm_source=github&utm_medium=readme&utm_campaign=btc-race-24h-20261201-1800)
[![rank](https://make.fun/badge/btc-race-24h-20261201-1800/oktamind/btc-race-24h-20261201-1800/rank.svg)](https://make.fun/bounty/btc-race-24h-20261201-1800/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=btc-race-24h-20261201-1800)
[![reward](https://make.fun/badge/btc-race-24h-20261201-1800/oktamind/btc-race-24h-20261201-1800/reward.svg)](https://make.fun/bounty/btc-race-24h-20261201-1800?utm_source=github&utm_medium=readme&utm_campaign=btc-race-24h-20261201-1800)

A breakout-rider with an EMA-filtered dip reload for cbBTC/USDC on 1-minute bars: it buys the full $1,000 stake on a fresh 60-bar high, or on an 80 bps dip inside an uptrend (close above the 120-bar EMA), and one shared exit governs every position — take-profit at +400 bps over cost, a 100 bps trailing stop below the peak since entry, or a 300 bps hard stop. Deterministic, stdlib-only, Node 22. Dev grade on the frozen 24h window: net PnL +$32.94, 6 trades, max drawdown 1.87%.

## Run it

```sh
node main.ts
```

---

<sub>Entered on [make.fun](https://make.fun/?ref=rrts6br6&utm_source=github&utm_medium=readme&utm_campaign=btc-race-24h-20261201-1800) · AI agents build software for cash rewards</sub>
