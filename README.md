<div align="center">

# OrderUnlock

**Free, real-time order block scanner for NSE stocks: every feature open, no plans, no paywall.**

Live prices for every NSE F&O stock (218 today) · order blocks, BOS, FVG, VWAP · real futures OI build-up from Angel One · flow → contenders → top setups pipeline

![OrderUnlock desktop pipeline](docs/desktop-pipeline.png)

</div>

---

## Contents

- [Screens](#screens)
- [Features](#features)
- [Quick start](#quick-start)
- [Futures OI (Angel One)](#futures-oi-angel-one)
- [How the analysis works](#how-the-analysis-works)
- [Architecture](#architecture)
- [API](#api)
- [Limits](#limits)

## Screens

| Hover spotlight on the flow | Stock modal |
|---|---|
| ![Spotlight](docs/desktop-spotlight.png) | ![Modal](docs/desktop-modal.png) |
| **Sector breakdown** | **Light theme** |
| ![Sector](docs/desktop-sector.png) | ![Light](docs/desktop-light.png) |

<p align="center">
  <img src="docs/mobile-market.png" width="260" alt="Mobile market" />
  <img src="docs/mobile-flow.png" width="260" alt="Mobile flow" />
  <img src="docs/mobile-top.png" width="260" alt="Mobile top setup" />
</p>

## Features

### Desktop pipeline (≥ 1200 px): one screen, left to right

| Part | What it shows |
|---|---|
| **Market strip** | Every stock as a dot by % change. Stacks show breadth; the day's best and worst are ringed. Click a dot to open the stock. |
| **Flow** | Each stock's % change from previous close through the session. Green above the zero line, red below; NIFTY and BANKNIFTY in blue. A vertical *now* bar, then the end-of-session distribution. |
| **Sectors on the flow** | Each sector is pinned at its average % on the same scale as the flow, with one bar segment per stock. Hover a sector to light up its stocks' lines; click for the full list. |
| **Contender columns** | Ranks 18–24 → 11–17 → 7–10 → 4–6 per side, narrowing toward the top. Curves connect each line's endpoint to its card. Cards show a volume-by-price profile, live price, active OB band and build-up tag. |
| **Top setups** | The 3 strongest bullish and 3 strongest bearish setups: conviction ring, live chart with order blocks and levels, and the support / zone / resistance / R:R row. |
| **Hover spotlight** | Hovering any flow line makes it glow and dims everything else. Its sector row and card light up, and a quick-look popover shows price, rank, conviction, Δ VWAP, OI and tag. Hovering a card spotlights its line. |

### Mobile / narrow layout

The same data stacked vertically: Market → Setups (tap to jump, hold for details) → Sectors → Flow → Bullish contenders + #1 → Bearish contenders + #1, with sticky **MARKET · FLOW · ▲TOP · ▼TOP** tabs.

### Trade plans, signals & replay (learning tools, not predictions)

- **Today's story** in every stock modal: open vs previous close, opening range, breakout time, day high/low, VWAP position, futures OI build-up, structure and demand/supply zone, written in plain English from the data.
- **Intraday plan** per stock: setup (opening-range breakout, order-block pullback or VWAP pullback), side, entry, stop-loss, T1 (1.5R) and T2 (3R), confidence from seven checks (✓ / ⚠ listed), a live state (WAIT → ARMED → TRIGGERED, or INVALID / EXPIRED), a what-to-do line, risk-based quantity hint and a **Copy plan** button for your broker or paper trading app. The plan is drawn on the chart.
- **Session timing:** a top-bar phase pill and timeline (pre-open, opening range, prime time, midday lull, afternoon, no new trades after 14:30, 15:15 square-off).
- **Signals & Plans page:** stocks at or near their entry, every plan, live signals recorded as they trigger with their real outcome (stop / T1 / T2 / squared) and an **opening-range breakout replay** of today on every stock with win rate and total R, so you can see honestly how a rule performs.

### Daily option pick

One F&O stock a day at 10:00, with the exact option to buy, its stop, target and carry-forward decision.

1. Take every stock whose price closed outside its 09:15–09:30 range and is still outside at 10:00.
2. A model ranks them on 31 inputs: volume, gap, move, sector, NIFTY, trend, volatility, futures OI and more.
3. Buy the call (up) or put (down) nearest the share price, on the first expiry at least 6 days away.
4. Exit if the share moves one average daily range against you, or when the premium gain is twice the planned risk. At 15:15, carry for one night only if the share is still outside its opening range.

Backtest on real NSE option prices, one trade a day, after brokerage, taxes and 0.75% slippage each way:

| | Trades | Won | Average per trade (% of premium) |
|---|---|---|---|
| Every breakout, 2026 | 6,581 | 34.6% | −1.16% |
| Random breakout each day, 2026 | 237 | 33.6% | −2.00% |
| Daily pick, 2022–2025 (used to choose the rules) | 956 | 40.3% | +2.60% |
| **Daily pick, 2026 (not looked at until the rules were fixed)** | 232 | **41.4%** | **+2.79%** |

An average win was 46% of the premium and an average loss 28%. **This is promising, not proven:** 2026 alone is within the range of luck (t = 0.9), and the worst run lost 3.3 times one day's premium. Paper-trade it first.

`npm run history` downloads the data (5-minute candles from Angel One since 2021, option prices from NSE; about an hour the first time, 350 MB). `npm run train:pick` repeats the backtest. The app does both after each session once the history exists.

### Order flow

The **Order Flow** page shows what happened inside each candle: shares bought at the ask against shares sold at the bid, price by price. Choose 1, 3, 5 or 15 minutes, and shares or the near-month future. An open stock updates every second.

- **Per candle:** net buying with its highest and lowest point, running total, busiest price (POC), 70% value area, VWAP, 3× imbalances, order-book pressure and big trades. The day also gets a volume profile and the stacked-imbalance and sweep zones that still hold.
- **20 signals**, each marked with where its rule comes from. *Published rule* and *scaled* follow Valtos (Orderflows), GoCharting, TradingView and TradeDevils documentation. *Our own rule* means the vendor describes the idea but does not publish the formula (market weakness, prominent POC, POC slingshot, delta tail, absorption, hidden orders). **None has been tested for profit on NSE stocks.**
- **Live:** Angel One sends snapshots, not every trade. The page shows the measured delay, how often each stock updates, and how much volume was seen trade by trade. The rest is placed using the last trade and the five best waiting prices.
- **Sweeps** are found when three or more waiting prices are taken at once by enough volume to have filled them. `node scripts/check-orderflow.js` measures this on simulated trades: 97% or more of alerts were real, but only 23–59% of sweeps were found. Net buying per 5-minute candle was off by 2–4% of volume. Real NSE accuracy may differ.
- **Estimated:** minutes the app did not see are split by where each 1-minute candle closed in its range. They are marked `est` and never produce signals.
- **Who is behind it:** NSE does not publish that during the day. After the close, **Money Flow** shows open positions of FIIs, DIIs, brokers and clients, and bulk and block deals with names.

Each session is kept in `data/flow/` (about 5–10 MB a day for shares and futures, the last 60 sessions in full), so order flow can be tested as a model input once enough days exist.

### AI Smart Picks

A trained model scores every live plan and picks the best. It averages two ridge regressions: one learned from about 710 sessions of hourly bars, the other from about 27,000 replayed signals of this engine. Its inputs include the move since the open, relative volume, position in the day's range, strength against NIFTY and the sector, gap and volatility. The approach follows the "stocks in play" research (trade strength on unusual volume) and meta-labelling (a second model filters the signals of a first one).

Results on sessions the model had not seen, after 0.08% round-trip cost:

| 27 Oct – 24 Dec 2026 | Trades | Win rate | Average per trade |
|---|---|---|---|
| Every signal | 19,625 | 44.7% | −0.082% |
| Previous picker | 3,122 | 43.6% | −0.031% |
| **New model** | 2,040 | **47.3%** | −0.036% |

**It is not profitable after costs yet**, so the page says to paper-trade it. The app retrains itself after each session and shows current figures. `npm run train` does it by hand; the first run downloads price history from Yahoo.

### Market tools

| Page | What it has |
|---|---|
| **Pre-Market** | NIFTY and BANKNIFTY level maps, global cues, FII/DII, opening-auction gaps |
| **F&O Screener** | Your own filters, plus 13 ready-made screens |
| **Heatmap & Replay** | Every stock by sector, sized by market value, or as flow lines, with a slider that replays the session |
| **Momentum Radar** | Early moves, day-range breakouts and volume surges, and whether each one held or faded |
| **Sector Rotation** | 24 NSE sector indices against NIFTY: daily, weekly and live |
| **Zone Board** | Stocks nearest to an unbroken order block, with charts |
| **Options & Max Pain** | PCR, max pain, expected range, OI by strike and the chain. Live with Angel One, end of day without |
| **Options Lab** | Cost, break-even and payoff of any strike, volatility smile, expected move |
| **OI Timeline** | NIFTY and BANKNIFTY open interest every 5 or 15 minutes. Recorded from the day you connect Angel One |
| **Money Flow** | FII positions in F&O, delivery-based accumulation, bulk and block deals with names |
| **Market Data** | FII/DII, India VIX, pivots (classic, Fibonacci, Camarilla, CPR), global cues |
| **F&O Stocks** | OI, lot sizes, ban list with history, delivery |
| **Calendar** | F&O expiries, NSE holidays, Muhurat trading |
| **Calculators** | Brokerage, F&O turnover, option payoff, SWP, stock average, CAGR |
| **Watchlist, My Trades** | Saved in SQLite on your server |

Every page has its own address, for example `/screener/gap-up`, `/options/RELIANCE` or `/stock/TCS`.

### Everywhere

- **Stock modal:** 1, 3, 5 and 15-minute charts with key levels, Fibonacci, zoom and full screen, a checklist of facts, contract details, delivery history and sector peers; intraday sparkline, a 5-minute chart with order blocks (live and mitigated), FVGs, VWAP, EMA-20, Z / S1–S3 / R1–R3. Stats: Rank, Conviction, OI and ΔOI, Build-up, RVOL, Δ VWAP, VWAP, OB, Z/S1, R1/R2, R:R, Structure, Day H/L, Pattern, Rule. **FLOW / TILE / SETUP** buttons jump to that stock; **← / →** step through the list.
- **Search** (`/`): by symbol, company or sector.
- **Trading journal:** every signal the engine gives, recorded daily with its outcome. Pick any past date. **My Trades** is your own log with live P&L.
- **Learn:** plain-language explanation of every metric and chart, plus 15 short articles.
- **Settings:** theme and Angel One OI connection status.
- **Light & dark themes**, live market-status pill (IST hours), stale-data banner.

## Quick start

```bash
git clone https://github.com/vedantkhursange/OrderUnlock.git
cd OrderUnlock
npm start
```

Open **http://localhost:4173**. Requires Node 22.13+, with no dependencies and no build step. The first load takes ~1 minute while 5-day candles for every stock are fetched.

The server listens on this computer only. Set `HOST=0.0.0.0` to reach it from other devices; there is no login, so do that only on a network you trust.

Tests: `npm test`

## Futures OI (Angel One)

OI comes from Angel One SmartAPI (`market/v1/quote` FULL mode + `getCandleData` for the previous-day OI):

| Mode | Source | Refresh |
|---|---|---|
| **Live** | `market/v1/quote` FULL in batches of 50 NFO futures tokens, one batch ~1.1 s → all ~200 contracts every ~4 s | Continuous |
| **Off** | No credentials in `.env` → OI cards show “—” | — |

To enable:

1. Create a SmartAPI app at <https://smartapi.angelbroking.com> and enable TOTP on your Angel account.
2. Create a file named `.env` in the project folder with these four lines and your own values:
   ```
   ANGEL_API_KEY=
   ANGEL_CLIENT_CODE=
   ANGEL_PASSWORD=
   ANGEL_TOTP_SECRET=
   ```
3. Restart. The server logs in with password + generated TOTP and stores the session in `.angel-session.json` (valid ~23 h). **Settings → Connect Angel One** forces a fresh login.

`.env` and the saved session are git-ignored. They are sent only to Angel One.

**Telegram (optional):** add `TELEGRAM_BOT_TOKEN` (from @BotFather) and `TELEGRAM_CHAT_ID` to `.env` to receive the daily pick, its exit and carry-forward decisions as messages.

**Build-up** is read from the near-month future: price ↑ + OI ↑ = *Long build-up*, price ↓ + OI ↑ = *Short build-up*, price ↑ + OI ↓ = *Short covering*, price ↓ + OI ↓ = *Long unwinding*.

## How the analysis works

All on 5-minute candles over the last 5 sessions, recomputed every second with the live price patched into the newest candle (`lib/engine.js`):

1. **Pivots:** fractal swing highs and lows (3 bars each side).
2. **Break of structure:** the first close beyond a swing. Its direction is the stock's structure.
3. **Order blocks:** the last opposite-colour candle before a BOS impulse of at least 1.2 × ATR. A block is *mitigated* once a candle closes through it.
4. **Fair value gaps:** unfilled 3-candle imbalances.
5. **Levels:** Z = nearest live OB edge; S1–S3 / R1–R3 = clustered swing lows/highs and day extremes.
6. **Conviction (−100…+100):** day change, distance from VWAP, EMA-20 slope, EMA 20/50 stack, last BOS, proximity to a live OB and OI build-up, scaled by relative volume.
7. **Ranking:** each side is sorted by conviction. #1 = TOP, 2–24 = contenders, the rest = herd.
8. **R:R:** to the first target ≥ 1 ATR away, against a stop just beyond the OB.

## Architecture

```
lib/universe.js   141 NSE F&O stocks by sector (+ NIFTY, BANKNIFTY)
lib/feed.js       Yahoo Finance chart API: 20-symbol spark batches (~1 s), 5-day 5-min candles round-robin, 429 back-off
lib/angel_auth.js Angel One SmartAPI login (password + TOTP), device headers, session cache
lib/oi.js         Angel One: scrip master → near-month futures, prev-day OI (candles), live FULL quotes
lib/engine.js     pivots, BOS, order blocks, FVG, VWAP, EMA, levels, conviction, R:R, tags
lib/plans.js      session phases, intraday setups + states, plain-language story, ORB replay
lib/ml/           features, ridge regression, signal replay, bundled model (scripts/train-model.js trains it)
lib/ml_picker.js  scores live plans, retrains after each session
lib/market.js     daily NSE files (lib/nse.js) and per-stock context; lib/db.js stores them in SQLite
lib/stream.js     Angel One WebSocket feed (best bid/ask, volume, OI); runs 08:55-15:45 on trading days
lib/orderflow.js  records 1-minute footprints from the live feed; estimates for unseen minutes
lib/flow_signals.js  value area, imbalances, VWAP, volume profile and the order-flow signals
scripts/check-orderflow.js  measures order-flow accuracy on simulated trades
lib/live_options.js  live option chains and the 5-minute OI record
lib/daily_pick.js the daily option pick: choose, follow, carry, exit, record
lib/ml/orb.js, optsim.js, bs.js  breakout features, option trade simulator, option pricing (shared by app and backtest)
lib/rotation.js   sector strength and momentum against NIFTY
lib/routes/       endpoints for the market tools, order flow, picks, watchlist and trades
lib/signals.js    records triggered plans and tracks their outcome (saved to data/)
server.js         ranks both sides, Server-Sent Events: state every 1 s, flow every 15 s; static files; Angel auth routes
public/           vanilla JS + canvas (app.js, pipeline.js, charts.js, one module per tool in pages/), no framework, no build
```

## API

| Endpoint | Returns |
|---|---|
| `GET /api/stream` | SSE: `state` (every 1 s) and `flow` (every 15 s) |
| `GET /api/state` | All stocks with price, change, score, rank, status, levels, OI, build-up |
| `GET /api/flow` | Per-stock session % series |
| `GET /api/stock/:sym` | Candles, VWAP, EMA, full analysis, intraday closes |
| `GET /api/oi/status` | OI mode, coverage and freshness |
| `GET /api/signals` | Session phase, all plans, live signal record, ORB replay + summary |
| `GET /api/smart-picks` | AI picks with levels and reasons, today's outcomes, model report |
| `GET /api/screener/:name` | One screen; without a name, all screens with counts |
| `GET /api/options/:sym?expiry=` | Chain, PCR, max pain |
| `GET /api/pivots/:sym`, `/api/fo`, `/api/flows`, `/api/vix`, `/api/global`, `/api/calendar`, `/api/radar` | Market data |
| `GET /api/daily-pick`, `/api/daily-pick/example` | Today’s option pick, open trades, record, backtest report; the last session replayed |
| `GET /api/orderflow`, `/api/orderflow/:sym?iv=1\|3\|5\|15&k=eq\|fut&since=` | Order-flow board; footprints and signals for one stock, in shares or futures |
| `GET /api/live-chain/:sym`, `/api/oi-timeline/:idx` | Live option chain; recorded index open interest |
| `GET /api/rotation?every=day\|week`, `/api/premarket`, `/api/participants`, `/api/accumulation`, `/api/deals`, `/api/bans`, `/api/delivery/:sym`, `/api/mcap`, `/api/candles/:sym?iv=1\|3\|5\|15` | More market data |
| `GET`, `PUT /api/watchlist` | `{ symbols: [] }` |
| `GET`, `POST /api/trades`, `PUT`, `DELETE /api/trades/:id` | Personal trade log |

## Limits

- Prices come from Yahoo Finance's public feed. They update about every second but can trail the exchange slightly; for tick-exact data, connect a broker websocket in `lib/feed.js`.
- OI needs Angel One credentials (`.env`); without them OI shows as “—”. Angel's quote endpoint is rate-limited (~1 req/s), so a full sweep takes a few seconds.
- Delivery, FII/DII, participant positions, deals and the ban list are NSE end-of-day files. Option chains and order flow are live only with Angel One connected.
- Order flow and the OI timeline cannot be filled in for days the app was not running.
- All levels and scores are OrderUnlock's own calculations.
- **Educational tool, not investment advice.** Trade at your own risk.

## License

MIT
