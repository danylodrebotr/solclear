# SolClear — Plain-English Solana Wallet Health, Token Safety & Dollar Pay

> **Long Tail Hackathon (CoinGecko API × Superteam) — Consumer Apps Track**
>
> **Live App:** https://solclear.vercel.app/ 
> **Demo Video (< 3 min):** https://www.youtube.com/watch?v=0xievGRPApY

---

## The Problem
Most Solana apps feel intimidating to everyday users. Beginners see raw mint addresses, confusing decimals (`0.08762 SOL` instead of `$5`), unpriced spam tokens, and zero plain-English warning when a token pool has thin liquidity.

## The Solution
**SolClear** is a consumer-friendly Solana companion designed so someone new to crypto can use it without help:

1. **Wallet Health Check (Plain-English Portfolio Audit)**  
   Paste any Solana address or connect **Phantom / Solflare / Backpack** to see your total USD & EUR value, a transparent **0–100 Health Score**, asset mix (Established vs. Long-Tail), fee-buffer checks, and thin-liquidity warnings — no signature required to inspect.
2. **Token Safety Check ("Should I Trust This Token?")**  
   Search any symbol (`JUP`, `BONK`, `WIF`, `RAY`, `JitoSOL`) or mint address and get a **Safe / Caution / High Risk** verdict answering 4 real-world questions: *Can I easily sell it? Is it actively traded today? Is future token unlock a risk? Is it listed on CoinGecko?* — plus a 7-day onchain price chart.
3. **Send in Dollars (Solana Pay QR + Solana Blink)**  
   Type a dollar amount (`$5`, `$15`, `$50`, or custom), convert live via **CoinGecko**, and pay with a connected wallet, scan an instant SVG **Solana Pay QR code**, or share a spec-compliant **Solana Action / Blink** URL (`/api/actions/pay`).
4. **Beginner Mode Toggle**  
   Enabled by default to display short, friendly explanations next to terms like SOL, liquidity, FDV, and Solana Blinks.

---

## Screenshots

### 1. Wallet Health Check
![SolClear Wallet Health Check](docs/screenshots/wallet-health.png)

### 2. Token Safety Check
![SolClear Token Safety Check](docs/screenshots/token-safety.png)

### 3. Send in Dollars (Solana Pay QR & Blink)
![SolClear Dollar Pay and Solana Blink](docs/screenshots/dollar-pay-blink.png)

---

## How CoinGecko API Is Used
All CoinGecko & GeckoTerminal requests flow through a server-side proxy ([`api/coingecko.js`](api/coingecko.js)) with **60-second in-memory caching**, graceful `429` handling, and **zero API keys exposed in the browser**:

- **`/simple/price`** — Live `SOL/USD` and `SOL/EUR` rates, 24h change, volume, and market cap for the live pulse bar, portfolio totals, and Dollar-to-SOL payment conversion.
- **`/coins/solana/market_chart`** — 7-day historical SOL price chart.
- **`/coins/markets?category=solana-ecosystem`** — Top established Solana ecosystem tokens for one-click inspection.
- **`/onchain/networks/solana/tokens/multi/{addresses}`** *(with GeckoTerminal Onchain v2 fallback)* — Batch live pricing, FDV, market cap, 24h volume, and pool liquidity for SPL & Token-2022 holdings inside any wallet.
- **`/networks/solana/tokens/{mint}`**, **`/tokens/{mint}/pools`**, **`/search/pools`**, **`/search`**, and **`/pools/{pool}/ohlcv/hour`** — Token safety diagnostics (liquidity depth, 24h buys vs. sells, FDV vs. market cap, DEX source, and 7-day onchain candles).

---

## How Solana Is Used
- **Live Onchain Wallet Parsing ([`api/solana-rpc.js`](api/solana-rpc.js)):** Read-only JSON-RPC proxy supporting **Mainnet & Devnet** (`getBalance`, `getTokenAccountsByOwner` for both **SPL Token** and **Token-2022** programs, and `getLatestBlockhash`).
- **Browser Wallet Integration ([`public/solana-tx.js`](public/solana-tx.js)):** Supports **Phantom**, **Solflare**, and **Backpack** to inspect your own wallet or send live SOL transfers.
- **Solana Pay QR Generator ([`public/qr.js`](public/qr.js)):** Zero-dependency SVG QR generator producing scannable `solana:<address>?amount=<sol>&label=SolClear` payment codes.
- **Solana Actions / Blinks ([`api/actions/pay.js`](api/actions/pay.js) & [`public/actions.json`](public/actions.json)):** Spec-compliant `GET` Action metadata and `POST` unsigned `SystemProgram.transfer` transaction builder ([`api/_lib/solana-transfer.js`](api/_lib/solana-transfer.js)) converting USD amounts into exact lamports using live CoinGecko pricing.

---

## Setup & Local Run

### 1. Configure Environment (Optional)
SolClear works out of the box with public fallback endpoints, or you can supply a CoinGecko Demo/Pro API key:
```bash
cp .env.example .env
# Optional: set COINGECKO_API_KEY and COINGECKO_API_TIER=demo|pro
```

### 2. Run Locally
With Node.js 18+:
```bash
npm run dev
# Open http://localhost:3000
```
Or with Ruby (zero dependencies, built into macOS):
```bash
ruby server.rb
# Open http://localhost:3456
```

### 3. Deploy to Vercel (1 Click)
Import this repository into [Vercel](https://vercel.com/new) (no build step required — `vercel.json` serves `public/` and deploys `api/*.js` automatically). Optionally add `COINGECKO_API_KEY` in Project Environment Variables.

---

## Tech Stack
- **Frontend:** Vanilla HTML5, CSS3, ES6 JavaScript (`public/`), zero build step, custom pure-JS SVG QR encoder.
- **Backend / Serverless:** Node.js ESM Vercel Functions (`api/`), zero external npm dependencies.
- **Data:** CoinGecko API & GeckoTerminal Onchain API, Solana JSON-RPC (Mainnet & Devnet).

*Data powered by [CoinGecko](https://www.coingecko.com/) & [GeckoTerminal](https://www.geckoterminal.com/). Informational tool only — not financial advice.*
