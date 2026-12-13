/**
 * Browser Solana Wallet Connector & Transaction Helper.
 * Supports Phantom, Solflare, and Backpack standard providers.
 */
(function (global) {
  function detectProvider(preferred = 'auto') {
    const phantom = global.phantom?.solana?.isPhantom ? global.phantom.solana : null;
    const solflare = global.solflare?.isSolflare ? global.solflare : null;
    const backpack = global.backpack?.solana || (global.solana?.isBackpack ? global.solana : null);
    const generic = global.solana || null;

    if (preferred === 'phantom' && phantom) return { name: 'Phantom', provider: phantom };
    if (preferred === 'solflare' && solflare) return { name: 'Solflare', provider: solflare };
    if (preferred === 'backpack' && backpack) return { name: 'Backpack', provider: backpack };

    if (phantom) return { name: 'Phantom', provider: phantom };
    if (solflare) return { name: 'Solflare', provider: solflare };
    if (backpack) return { name: 'Backpack', provider: backpack };
    if (generic) return { name: 'Solana Wallet', provider: generic };
    return null;
  }

  let web3Promise = null;
  function loadWeb3() {
    if (global.solanaWeb3) return Promise.resolve(global.solanaWeb3);
    if (!web3Promise) {
      web3Promise = new Promise((resolve, reject) => {
        const script = document.createElement('script');
        script.src = 'https://cdn.jsdelivr.net/npm/@solana/web3.js@1.95.8/lib/index.iife.min.js';
        script.async = true;
        script.onload = () => {
          if (global.solanaWeb3) resolve(global.solanaWeb3);
          else reject(new Error('Solana Web3 library failed to initialize.'));
        };
        script.onerror = () => reject(new Error('Could not load @solana/web3.js from CDN. Check internet connection.'));
        document.head.appendChild(script);
      });
    }
    return web3Promise;
  }

  async function sendSolPayment({ provider, fromAddress, toAddress, solAmount, network = 'mainnet' }) {
    const web3 = await loadWeb3();
    const fromPubkey = new web3.PublicKey(fromAddress);
    const toPubkey = new web3.PublicKey(toAddress);
    const lamports = Math.max(1, Math.round(Number(solAmount) * web3.LAMPORTS_PER_SOL));

    // Fetch latest blockhash through our backend proxy to avoid browser CORS / rate limits
    const bhResp = await fetch('/api/solana-rpc', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        method: 'getLatestBlockhash',
        params: [{ commitment: 'confirmed' }],
        network
      })
    });
    const bhJson = await bhResp.json();
    if (!bhResp.ok || !bhJson?.result?.value?.blockhash) {
      throw new Error(bhJson?.error || 'Could not fetch recent blockhash from Solana RPC.');
    }

    const tx = new web3.Transaction({
      feePayer: fromPubkey,
      recentBlockhash: bhJson.result.value.blockhash
    }).add(
      web3.SystemProgram.transfer({
        fromPubkey,
        toPubkey,
        lamports
      })
    );

    if (typeof provider.signAndSendTransaction === 'function') {
      const res = await provider.signAndSendTransaction(tx);
      return typeof res === 'string' ? res : res?.signature;
    }

    if (typeof provider.signTransaction === 'function') {
      const signed = await provider.signTransaction(tx);
      const raw = signed.serialize();
      const b64 = btoa(String.fromCharCode(...raw));
      const rpcUrl = network === 'devnet' ? 'https://api.devnet.solana.com' : 'https://solana-rpc.publicnode.com';
      const sendRes = await fetch(rpcUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'sendTransaction', params: [b64, { encoding: 'base64' }] })
      });
      const sendJson = await sendRes.json();
      if (sendJson.error) throw new Error(sendJson.error.message || 'Transaction broadcast failed');
      return sendJson.result;
    }

    throw new Error('Connected wallet does not support transaction signing.');
  }

  global.SolClearWallet = {
    detectProvider,
    sendSolPayment
  };
})(window);
