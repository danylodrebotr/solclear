import { isValidSolanaAddress } from './_lib/solana-transfer.js';

const SPL_TOKEN_PROGRAM = 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA';
const TOKEN_2022_PROGRAM = 'TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb';
const ALLOWED_RPC_METHODS = new Set(['getBalance', 'getTokenAccountsByOwner', 'getLatestBlockhash']);

function getRpcUrls(network = 'mainnet') {
  if (network === 'devnet') {
    return ['https://api.devnet.solana.com'];
  }
  const custom = (process.env.SOLANA_RPC_URL || '').trim();
  return [
    ...(custom ? [custom] : []),
    'https://api.mainnet-beta.solana.com',
    'https://solana-rpc.publicnode.com'
  ];
}

export async function rpcCall(method, params, network = 'mainnet') {
  if (!ALLOWED_RPC_METHODS.has(method)) {
    const err = new Error(`RPC method "${method}" is not permitted.`);
    err.status = 403;
    throw err;
  }

  const urls = getRpcUrls(network);
  let lastErr = null;

  for (const url of urls) {
    try {
      const res = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params })
      });
      if (!res.ok) {
        lastErr = new Error(`RPC HTTP ${res.status}`);
        continue;
      }
      const json = await res.json();
      if (json.error) {
        lastErr = new Error(json.error.message || 'Solana RPC error');
        continue;
      }
      return json.result;
    } catch (e) {
      lastErr = e;
    }
  }

  throw lastErr || new Error('All Solana RPC endpoints failed');
}

export async function getWalletSnapshot(address, network = 'mainnet') {
  if (!isValidSolanaAddress(address)) {
    const err = new Error('Invalid Solana wallet address. Please double-check and paste a valid Base58 address.');
    err.status = 400;
    throw err;
  }

  const [balRes, splRes, t22Res] = await Promise.all([
    rpcCall('getBalance', [address, { commitment: 'confirmed' }], network),
    rpcCall(
      'getTokenAccountsByOwner',
      [address, { programId: SPL_TOKEN_PROGRAM }, { encoding: 'jsonParsed', commitment: 'confirmed' }],
      network
    ),
    rpcCall(
      'getTokenAccountsByOwner',
      [address, { programId: TOKEN_2022_PROGRAM }, { encoding: 'jsonParsed', commitment: 'confirmed' }],
      network
    ).catch(() => ({ value: [] }))
  ]);

  const solBalance = Number(balRes?.value || 0) / 1e9;
  const merged = new Map();

  const ingest = (items, program) => {
    for (const acc of items || []) {
      const info = acc?.account?.data?.parsed?.info;
      const mint = info?.mint;
      const tokenAmount = info?.tokenAmount;
      const uiAmount = Number(tokenAmount?.uiAmountString ?? tokenAmount?.uiAmount ?? 0);
      const decimals = Number(tokenAmount?.decimals ?? 0);
      if (!mint || uiAmount <= 0) continue;

      const prev = merged.get(mint);
      if (prev) {
        prev.amount += uiAmount;
      } else {
        merged.set(mint, { mint, amount: uiAmount, decimals, program });
      }
    }
  };

  ingest(splRes?.value, 'spl-token');
  ingest(t22Res?.value, 'token-2022');

  // Prioritize fungible tokens (decimals >= 2) and larger balances first so popular assets get priced first
  const tokens = [...merged.values()].sort((a, b) => {
    const aFungible = a.decimals >= 2 ? 1 : 0;
    const bFungible = b.decimals >= 2 ? 1 : 0;
    if (aFungible !== bFungible) return bFungible - aFungible;
    return b.amount - a.amount;
  });

  return {
    address,
    network: network === 'devnet' ? 'devnet' : 'mainnet',
    solBalance,
    tokens
  };
}

export default async function handler(req, res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET,POST,OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');

  if (req.method === 'OPTIONS') {
    return res.status(200).end();
  }

  try {
    if (req.method === 'GET') {
      const { address, network = 'mainnet' } = req.query || {};
      const data = await getWalletSnapshot(address, network);
      return res.status(200).json(data);
    }

    if (req.method === 'POST') {
      const body = typeof req.body === 'string' ? JSON.parse(req.body) : (req.body || {});
      const { method, params = [], network = 'mainnet' } = body;
      const result = await rpcCall(method, params, network);
      return res.status(200).json({ result });
    }

    return res.status(405).json({ error: 'Method not allowed' });
  } catch (err) {
    return res.status(err.status || 500).json({ error: err.message || 'Solana RPC proxy error' });
  }
}
