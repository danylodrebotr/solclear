import { getSolOverview } from '../coingecko.js';
import { rpcCall } from '../solana-rpc.js';
import { buildUnsignedTransferTxBase64, isValidSolanaAddress } from '../_lib/solana-transfer.js';

const DEFAULT_DEMO_RECIPIENT = '86xCnPeV69n6t3DnyGvkKobf9FdN2H9oiVDdaMpo2MMY';

function applyActionHeaders(res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET,POST,PUT,OPTIONS');
  res.setHeader(
    'Access-Control-Allow-Headers',
    'Content-Type, Authorization, Content-Encoding, Accept-Encoding, X-Accept-Action-Version, X-Accept-Blockchain-Ids'
  );
  res.setHeader('X-Action-Version', '2.1.3');
  res.setHeader('X-Blockchain-Ids', 'solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp');
}

function getBaseOrigin(req) {
  const proto = req.headers['x-forwarded-proto'] || 'https';
  const host = req.headers['x-forwarded-host'] || req.headers.host || 'solclear.vercel.app';
  return `${proto}://${host}`;
}

export default async function handler(req, res) {
  applyActionHeaders(res);

  if (req.method === 'OPTIONS') {
    return res.status(200).end();
  }

  try {
    const query = req.query || {};
    const to = isValidSolanaAddress(query.to) ? query.to : DEFAULT_DEMO_RECIPIENT;
    const label = String(query.label || 'SolClear Payment').slice(0, 60);
    const network = query.network === 'devnet' ? 'devnet' : 'mainnet';
    const origin = getBaseOrigin(req);

    const overview = await getSolOverview();
    const solUsd = overview?.sol?.usd || 0;
    if (solUsd <= 0) {
      return res.status(503).json({ error: 'Unable to fetch live SOL/USD rate from CoinGecko right now.' });
    }

    if (req.method === 'GET') {
      const shortTo = `${to.slice(0, 4)}...${to.slice(-4)}`;
      const usdToSol = (usd) => (usd / solUsd).toFixed(4);

      return res.status(200).json({
        type: 'action',
        icon: `${origin}/icon.svg`,
        title: `${label} (${shortTo})`,
        description: `Pay in Dollars, settle in SOL. Live CoinGecko rate: 1 SOL = $${solUsd.toFixed(2)} USD. $5 = ${usdToSol(5)} SOL · $15 = ${usdToSol(15)} SOL · $50 = ${usdToSol(50)} SOL.`,
        label: 'Pay in USD',
        links: {
          actions: [
            {
              label: `$5 (${usdToSol(5)} SOL)`,
              href: `${origin}/api/actions/pay?to=${to}&usd=5&label=${encodeURIComponent(label)}&network=${network}`
            },
            {
              label: `$15 (${usdToSol(15)} SOL)`,
              href: `${origin}/api/actions/pay?to=${to}&usd=15&label=${encodeURIComponent(label)}&network=${network}`
            },
            {
              label: `$50 (${usdToSol(50)} SOL)`,
              href: `${origin}/api/actions/pay?to=${to}&usd=50&label=${encodeURIComponent(label)}&network=${network}`
            },
            {
              label: 'Send Custom USD',
              href: `${origin}/api/actions/pay?to=${to}&usd={usd}&label=${encodeURIComponent(label)}&network=${network}`,
              parameters: [
                {
                  name: 'usd',
                  label: 'Enter amount in USD (e.g. 25)',
                  required: true
                }
              ]
            }
          ]
        }
      });
    }

    if (req.method === 'POST') {
      const body = typeof req.body === 'string' ? JSON.parse(req.body) : (req.body || {});
      const account = body?.account;
      const usdAmount = Number(query.usd);

      if (!isValidSolanaAddress(account)) {
        return res.status(400).json({ error: 'Invalid or missing sender "account" public key.' });
      }
      if (!Number.isFinite(usdAmount) || usdAmount <= 0 || usdAmount > 100000) {
        return res.status(400).json({ error: 'Invalid USD amount. Enter a positive number up to 100,000.' });
      }

      const solAmount = usdAmount / solUsd;
      const lamports = Math.max(1, Math.round(solAmount * 1e9));
      const blockhashRes = await rpcCall('getLatestBlockhash', [{ commitment: 'confirmed' }], network);
      const recentBlockhash = blockhashRes?.value?.blockhash;
      if (!recentBlockhash) {
        return res.status(502).json({ error: 'Could not retrieve recent Solana blockhash.' });
      }

      const transaction = buildUnsignedTransferTxBase64({
        fromPubkey: account,
        toPubkey: to,
        lamports,
        recentBlockhash
      });

      return res.status(200).json({
        type: 'transaction',
        transaction,
        message: `Sending $${usdAmount.toFixed(2)} (${solAmount.toFixed(5)} SOL) to ${to.slice(0, 4)}...${to.slice(-4)} · Live CoinGecko rate $${solUsd.toFixed(2)}/SOL`
      });
    }

    return res.status(405).json({ error: 'Method not allowed' });
  } catch (err) {
    return res.status(err.status || 500).json({ error: err.message || 'Solana Action error' });
  }
}
