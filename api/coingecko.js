/**
 * CoinGecko + GeckoTerminal Solana API proxy with 60s in-memory caching.
 * Keeps optional API keys strictly server-side and falls back gracefully to
 * public keyless endpoints so the app works out-of-the-box.
 */

const CACHE = new Map();
const TTL_MS = 60 * 1000;

function getCache(key) {
  const entry = CACHE.get(key);
  if (!entry) return null;
  if (Date.now() - entry.ts > TTL_MS) {
    CACHE.delete(key);
    return null;
  }
  return entry.data;
}

function setCache(key, data) {
  if (CACHE.size > 250) {
    const firstKey = CACHE.keys().next().value;
    CACHE.delete(firstKey);
  }
  CACHE.set(key, { ts: Date.now(), data });
  return data;
}

function getCoinGeckoConfig() {
  const apiKey = (process.env.COINGECKO_API_KEY || '').trim();
  const tier = (process.env.COINGECKO_API_TIER || 'demo').trim().toLowerCase();
  if (apiKey && tier === 'pro') {
    return {
      baseUrl: 'https://pro-api.coingecko.com/api/v3',
      headers: { 'x-cg-pro-api-key': apiKey, Accept: 'application/json' },
      hasKey: true,
      tier: 'pro'
    };
  }
  if (apiKey) {
    return {
      baseUrl: 'https://api.coingecko.com/api/v3',
      headers: { 'x-cg-demo-api-key': apiKey, Accept: 'application/json' },
      hasKey: true,
      tier: 'demo'
    };
  }
  return {
    baseUrl: 'https://api.coingecko.com/api/v3',
    headers: { Accept: 'application/json' },
    hasKey: false,
    tier: 'public'
  };
}

async function fetchJson(url, headers = { Accept: 'application/json' }) {
  const res = await fetch(url, { headers });
  if (res.status === 429) {
    const err = new Error('CoinGecko rate limit reached. Please wait a few seconds and retry.');
    err.status = 429;
    throw err;
  }
  if (!res.ok) {
    const text = await res.text().catch(() => '');
    const err = new Error(`Upstream API error (${res.status}): ${text.slice(0, 140)}`);
    err.status = res.status;
    throw err;
  }
  return res.json();
}

async function cgFetch(path) {
  const cfg = getCoinGeckoConfig();
  return fetchJson(`${cfg.baseUrl}${path}`, cfg.headers);
}

async function gtFetch(path) {
  return fetchJson(`https://api.geckoterminal.com/api/v2${path}`, {
    Accept: 'application/json;version=20230302'
  });
}

function isSolanaMintLike(str) {
  return typeof str === 'string' && /^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(str.trim());
}

export async function getSolOverview() {
  const cacheKey = 'sol-overview';
  const cached = getCache(cacheKey);
  if (cached) return cached;

  const [priceData, chartData, marketCoins] = await Promise.all([
    cgFetch('/simple/price?ids=solana&vs_currencies=usd,eur&include_24hr_change=true&include_24hr_vol=true&include_market_cap=true'),
    cgFetch('/coins/solana/market_chart?vs_currency=usd&days=7').catch(() => ({ prices: [] })),
    cgFetch('/coins/markets?vs_currency=usd&category=solana-ecosystem&order=market_cap_desc&per_page=10&page=1&sparkline=true&price_change_percentage=24h,7d').catch(() => [])
  ]);

  const sol = priceData?.solana || {};
  const payload = {
    source: 'CoinGecko API',
    updatedAt: new Date().toISOString(),
    sol: {
      usd: Number(sol.usd || 0),
      eur: Number(sol.eur || 0),
      usd_24h_change: Number(sol.usd_24h_change || 0),
      usd_24h_vol: Number(sol.usd_24h_vol || 0),
      usd_market_cap: Number(sol.usd_market_cap || 0)
    },
    sparkline7d: Array.isArray(chartData?.prices)
      ? chartData.prices.filter((_, i) => i % 4 === 0 || i === chartData.prices.length - 1).map(([t, p]) => ({ t, p }))
      : [],
    ecosystemTop: Array.isArray(marketCoins)
      ? marketCoins.map((c) => ({
          id: c.id,
          symbol: (c.symbol || '').toUpperCase(),
          name: c.name,
          image: c.image,
          price: c.current_price,
          change24h: c.price_change_percentage_24h,
          marketCap: c.market_cap,
          volume24h: c.total_volume
        }))
      : []
  };

  return setCache(cacheKey, payload);
}

export async function getTokensMulti(addressesParam) {
  const rawList = String(addressesParam || '')
    .split(',')
    .map((s) => s.trim())
    .filter((s) => isSolanaMintLike(s));

  const unique = [...new Set(rawList)].slice(0, 30);
  if (unique.length === 0) {
    return { source: 'CoinGecko Onchain / GeckoTerminal', tokens: {} };
  }

  const cacheKey = `tokens-multi:${unique.sort().join(',')}`;
  const cached = getCache(cacheKey);
  if (cached) return cached;

  const cfg = getCoinGeckoConfig();
  let rawResp = null;

  if (cfg.hasKey) {
    try {
      rawResp = await cgFetch(`/onchain/networks/solana/tokens/multi/${unique.join(',')}?include=top_pools`);
    } catch {
      rawResp = null;
    }
  }
  if (!rawResp) {
    rawResp = await gtFetch(`/networks/solana/tokens/multi/${unique.join(',')}?include=top_pools`);
  }

  const includedPools = new Map();
  for (const item of rawResp?.included || []) {
    if (item.type === 'pool') {
      includedPools.set(item.id, item.attributes || {});
    }
  }

  const tokens = {};
  for (const item of rawResp?.data || []) {
    const attr = item.attributes || {};
    const addr = attr.address || item.id?.replace('solana_', '') || '';
    const topPoolRef = item.relationships?.top_pools?.data?.[0]?.id;
    const poolAttr = topPoolRef ? includedPools.get(topPoolRef) : null;

    tokens[addr] = {
      address: addr,
      name: attr.name || 'Unknown Token',
      symbol: (attr.symbol || 'TOKEN').toUpperCase(),
      image: attr.image_url && attr.image_url !== 'missing.png' ? attr.image_url : null,
      decimals: attr.decimals ?? 6,
      priceUsd: attr.price_usd ? Number(attr.price_usd) : (poolAttr?.base_token_price_usd ? Number(poolAttr.base_token_price_usd) : 0),
      fdvUsd: attr.fdv_usd ? Number(attr.fdv_usd) : null,
      marketCapUsd: attr.market_cap_usd ? Number(attr.market_cap_usd) : null,
      volume24hUsd: attr.volume_usd?.h24 ? Number(attr.volume_usd.h24) : (poolAttr?.volume_usd?.h24 ? Number(poolAttr.volume_usd.h24) : 0),
      liquidityUsd: attr.total_reserve_in_usd ? Number(attr.total_reserve_in_usd) : (poolAttr?.reserve_in_usd ? Number(poolAttr.reserve_in_usd) : 0),
      change24h: poolAttr?.price_change_percentage?.h24 ? Number(poolAttr.price_change_percentage.h24) : null,
      coingeckoCoinId: attr.coingecko_coin_id || null
    };
  }

  return setCache(cacheKey, {
    source: cfg.hasKey ? 'CoinGecko Onchain API' : 'CoinGecko / GeckoTerminal Onchain API',
    tokens
  });
}

export async function getTokenSafetyCheck(rawQuery) {
  const query = String(rawQuery || '').trim();
  if (!query) {
    const err = new Error('Please enter a token name, ticker (e.g., JUP, BONK), or Solana mint address.');
    err.status = 400;
    throw err;
  }

  const cacheKey = `token-check:${query.toLowerCase()}`;
  const cached = getCache(cacheKey);
  if (cached) return cached;

  let mint = isSolanaMintLike(query) ? query : null;
  let cgSearchCoin = null;

  if (!mint) {
    const [gtSearch, cgSearch] = await Promise.all([
      gtFetch(`/search/pools?query=${encodeURIComponent(query)}&network=solana`).catch(() => ({ data: [] })),
      cgFetch(`/search?query=${encodeURIComponent(query)}`).catch(() => ({ coins: [] }))
    ]);

    cgSearchCoin = (cgSearch?.coins || [])[0] || null;

    // Pick the best matching Solana pool where base or quote token matches query
    const qLower = query.toLowerCase();
    const pools = Array.isArray(gtSearch?.data) ? gtSearch.data : [];
    let bestMint = null;
    let bestScore = -1;

    for (const p of pools) {
      const attr = p.attributes || {};
      const poolName = String(attr.name || '').toLowerCase();
      const baseId = p.relationships?.base_token?.data?.id || '';
      const baseAddr = baseId.replace('solana_', '');
      const reserve = Number(attr.reserve_in_usd || 0);
      const baseSymbol = poolName.split('/')[0]?.trim();
      const exactBonus = baseSymbol === qLower ? 1e12 : 0;
      const score = exactBonus + reserve;
      if (isSolanaMintLike(baseAddr) && score > bestScore) {
        bestScore = score;
        bestMint = baseAddr;
      }
    }

    if (!bestMint && cgSearchCoin?.id) {
      try {
        const coinDetail = await cgFetch(`/coins/${encodeURIComponent(cgSearchCoin.id)}?localization=false&tickers=false&market_data=false&community_data=false&developer_data=false`);
        const solPlatform = coinDetail?.platforms?.solana;
        if (isSolanaMintLike(solPlatform)) bestMint = solPlatform;
      } catch {
        // ignore fallback lookup error
      }
    }

    mint = bestMint;
  }

  if (!mint) {
    const err = new Error(`No Solana token found matching "${query}". Try a ticker like JUP, BONK, WIF or paste a Solana mint address.`);
    err.status = 404;
    throw err;
  }

  const [tokenResp, poolsResp] = await Promise.all([
    gtFetch(`/networks/solana/tokens/${mint}?include=top_pools`),
    gtFetch(`/networks/solana/tokens/${mint}/pools?page=1`).catch(() => ({ data: [] }))
  ]);

  const tokenData = tokenResp?.data;
  const attr = tokenData?.attributes || {};
  const topPool = (poolsResp?.data || [])[0] || (tokenResp?.included || []).find((i) => i.type === 'pool') || null;
  const poolAttr = topPool?.attributes || {};
  const poolAddress = poolAttr.address || topPool?.id?.replace('solana_', '') || null;

  // Fetch 7-day daily or hourly OHLCV candles for visual trend chart
  let candles = [];
  if (poolAddress) {
    try {
      const ohlcv = await gtFetch(`/networks/solana/pools/${poolAddress}/ohlcv/hour?aggregate=4&limit=42`);
      const list = ohlcv?.data?.attributes?.ohlcv_list || [];
      candles = list
        .slice()
        .reverse()
        .map(([t, o, h, l, c, v]) => ({ t: t * 1000, open: o, high: h, low: l, close: c, volume: v }));
    } catch {
      candles = [];
    }
  }

  const priceUsd = Number(attr.price_usd || poolAttr.base_token_price_usd || 0);
  const liquidityUsd = Number(attr.total_reserve_in_usd || poolAttr.reserve_in_usd || 0);
  const volume24hUsd = Number(attr.volume_usd?.h24 || poolAttr.volume_usd?.h24 || 0);
  const fdvUsd = attr.fdv_usd ? Number(attr.fdv_usd) : (poolAttr.fdv_usd ? Number(poolAttr.fdv_usd) : null);
  const marketCapUsd = attr.market_cap_usd ? Number(attr.market_cap_usd) : (poolAttr.market_cap_usd ? Number(poolAttr.market_cap_usd) : null);
  const change24h = poolAttr.price_change_percentage?.h24 ? Number(poolAttr.price_change_percentage.h24) : null;
  const tx24h = poolAttr.transactions?.h24 || {};
  const buys24h = Number(tx24h.buys || 0);
  const sells24h = Number(tx24h.sells || 0);
  const poolCreatedAt = poolAttr.pool_created_at || null;
  const dexName = topPool?.relationships?.dex?.data?.id || 'Solana DEX';
  const cgCoinId = attr.coingecko_coin_id || cgSearchCoin?.id || null;

  const payload = {
    source: 'CoinGecko / GeckoTerminal Onchain API',
    mint,
    name: attr.name || cgSearchCoin?.name || 'Unknown Token',
    symbol: (attr.symbol || cgSearchCoin?.symbol || 'TOKEN').toUpperCase(),
    image: attr.image_url && attr.image_url !== 'missing.png' ? attr.image_url : (cgSearchCoin?.large || null),
    coingeckoCoinId: cgCoinId,
    coingeckoUrl: cgCoinId ? `https://www.coingecko.com/en/coins/${cgCoinId}` : `https://www.geckoterminal.com/solana/tokens/${mint}`,
    geckoterminalUrl: `https://www.geckoterminal.com/solana/tokens/${mint}`,
    jupiterUrl: `https://jup.ag/swap/SOL-${mint}`,
    metrics: {
      priceUsd,
      change24h,
      liquidityUsd,
      volume24hUsd,
      fdvUsd,
      marketCapUsd,
      buys24h,
      sells24h,
      poolAddress,
      poolCreatedAt,
      dexName
    },
    candles
  };

  return setCache(cacheKey, payload);
}

export default async function handler(req, res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Cache-Control', 's-maxage=30, stale-while-revalidate=60');

  if (req.method === 'OPTIONS') {
    return res.status(200).end();
  }

  try {
    const { action, addresses, query } = req.query || {};
    if (action === 'sol-overview') {
      const data = await getSolOverview();
      return res.status(200).json(data);
    }
    if (action === 'tokens-multi') {
      const data = await getTokensMulti(addresses);
      return res.status(200).json(data);
    }
    if (action === 'token-check') {
      const data = await getTokenSafetyCheck(query);
      return res.status(200).json(data);
    }
    return res.status(400).json({ error: 'Unsupported action. Use sol-overview, tokens-multi, or token-check.' });
  } catch (err) {
    const status = err.status || 500;
    return res.status(status).json({ error: err.message || 'CoinGecko proxy error' });
  }
}
