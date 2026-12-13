(() => {
  const SOL_MINT = 'So11111111111111111111111111111111111111112';
  const STABLES_OR_MAJORS = new Set([
    SOL_MINT,
    'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v', // USDC
    'Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB', // USDT
    'J1toso1uCk3RLmjorhTtrVwY9HJ7X8V9yYac6Y7kGCPn', // JitoSOL
    'mSoLzYCxHdYgdzU16g5QSh3i5K3z3KZK7ytfqcJm7So',  // mSOL
    'bSo13r4TkiE4KumL71LsHTPpL2euBYLFx6h9HP3piy1'   // bSOL
  ]);

  const state = {
    network: 'mainnet',
    solUsd: 0,
    solEur: 0,
    connectedAddress: null,
    provider: null,
    providerName: null,
    walletReqId: 0,
    safetyReqId: 0
  };

  const $ = (id) => document.getElementById(id);

  function fmtUsd(val) {
    const num = Number(val || 0);
    if (num >= 1e9) return `$${(num / 1e9).toFixed(2)}B`;
    if (num >= 1e6) return `$${(num / 1e6).toFixed(2)}M`;
    if (num >= 1e3) return `$${num.toLocaleString('en-US', { maximumFractionDigits: 2 })}`;
    if (num >= 1) return `$${num.toFixed(2)}`;
    if (num >= 0.0001) return `$${num.toFixed(5)}`;
    if (num > 0) return `$${num.toExponential(2)}`;
    return '$0.00';
  }

  function fmtNum(val) {
    const n = Number(val || 0);
    if (n >= 1000) return n.toLocaleString('en-US', { maximumFractionDigits: 2 });
    if (n >= 1) return n.toFixed(3).replace(/\.?0+$/, '');
    return n.toFixed(6).replace(/\.?0+$/, '');
  }

  function escapeHtml(str) {
    return String(str ?? '').replace(/[&<>"']/g, (ch) => ({
      '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
    }[ch]));
  }

  function shortAddr(addr) {
    if (!addr || addr.length < 10) return addr || '';
    return `${addr.slice(0, 5)}...${addr.slice(-4)}`;
  }

  function setStatus(el, msg, type = 'info') {
    if (!msg) {
      el.className = 'status-banner hidden';
      el.textContent = '';
      return;
    }
    el.className = `status-banner ${type}`;
    el.textContent = msg;
  }

  function switchTab(tabName) {
    document.querySelectorAll('.tab-btn').forEach((btn) => {
      const active = btn.dataset.tab === tabName;
      btn.classList.toggle('active', active);
      btn.setAttribute('aria-selected', String(active));
    });
    document.querySelectorAll('.tab-panel').forEach((panel) => {
      panel.classList.toggle('active', panel.id === `tab-${tabName}`);
    });
  }

  function renderSparklineSvg(points, color = '#14f195') {
    if (!Array.isArray(points) || points.length < 2) {
      return '<div class="muted small">Chart data temporarily unavailable.</div>';
    }
    const vals = points.map((p) => Number(p.p ?? p.close ?? 0)).filter((v) => Number.isFinite(v));
    if (vals.length < 2) return '<div class="muted small">Not enough chart points.</div>';

    const min = Math.min(...vals);
    const max = Math.max(...vals);
    const span = max - min || 1;
    const w = 520;
    const h = 150;
    const padX = 10;
    const padY = 16;

    const coords = vals.map((v, i) => {
      const x = padX + (i / (vals.length - 1)) * (w - padX * 2);
      const y = h - padY - ((v - min) / span) * (h - padY * 2);
      return `${x.toFixed(1)},${y.toFixed(1)}`;
    });

    const first = vals[0];
    const last = vals[vals.length - 1];
    const pct = first > 0 ? ((last - first) / first) * 100 : 0;
    const stroke = pct >= 0 ? color : '#f87171';
    const areaPoints = `${padX},${h - padY} ${coords.join(' ')} ${w - padX},${h - padY}`;

    return `
      <svg class="chart-svg" viewBox="0 0 ${w} ${h}" preserveAspectRatio="none" role="img" aria-label="7-day price chart">
        <defs>
          <linearGradient id="areaGrad-${color.replace('#', '')}" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stop-color="${stroke}" stop-opacity="0.28"/>
            <stop offset="100%" stop-color="${stroke}" stop-opacity="0.01"/>
          </linearGradient>
        </defs>
        <polygon points="${areaPoints}" fill="url(#areaGrad-${color.replace('#', '')})" />
        <polyline fill="none" stroke="${stroke}" stroke-width="2.6" stroke-linejoin="round" stroke-linecap="round" points="${coords.join(' ')}" />
      </svg>
      <div class="section-head" style="margin:6px 0 0;">
        <span class="muted small">7d Low: ${fmtUsd(min)} · High: ${fmtUsd(max)}</span>
        <span class="change-pill ${pct >= 0 ? 'up' : 'down'}">${pct >= 0 ? '+' : ''}${pct.toFixed(2)}% (7d)</span>
      </div>
    `;
  }

  async function loadSolOverview() {
    try {
      const res = await fetch('/api/coingecko?action=sol-overview');
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Failed to load SOL price');

      state.solUsd = data.sol.usd;
      state.solEur = data.sol.eur;

      $('solUsdPrice').textContent = fmtUsd(data.sol.usd);
      $('solEurPrice').textContent = data.sol.eur ? `(€${data.sol.eur.toFixed(2)})` : '';
      const ch = Number(data.sol.usd_24h_change || 0);
      const badge = $('solChangeBadge');
      badge.textContent = `${ch >= 0 ? '+' : ''}${ch.toFixed(2)}% (24h)`;
      badge.className = `change-pill ${ch >= 0 ? 'up' : 'down'}`;

      $('solTrendChart').innerHTML = renderSparklineSvg(data.sparkline7d, '#14f195');

      const eco = $('ecosystemList');
      if (Array.isArray(data.ecosystemTop) && data.ecosystemTop.length > 0) {
        eco.innerHTML = data.ecosystemTop.slice(0, 6).map((c) => {
          const c24 = Number(c.change24h || 0);
          return `
            <div class="eco-row" data-symbol="${escapeHtml(c.symbol)}">
              <div class="eco-left">
                <img src="${escapeHtml(c.image)}" alt="${escapeHtml(c.symbol)}" loading="lazy" />
                <div>
                  <div><strong>${escapeHtml(c.name)}</strong> <span class="muted small">${escapeHtml(c.symbol)}</span></div>
                </div>
              </div>
              <div class="eco-right">
                <span>${fmtUsd(c.price)}</span>
                <span class="change-pill ${c24 >= 0 ? 'up' : 'down'}">${c24 >= 0 ? '+' : ''}${c24.toFixed(1)}%</span>
              </div>
            </div>
          `;
        }).join('');

        eco.querySelectorAll('.eco-row').forEach((row) => {
          row.addEventListener('click', () => {
            const sym = row.dataset.symbol;
            switchTab('safety');
            $('safetyInput').value = sym;
            runTokenSafety(sym);
          });
        });
      }

      updatePayConversion();
    } catch (err) {
      $('solUsdPrice').textContent = 'Unavailable';
      $('solTrendChart').innerHTML = `<div class="muted small">${escapeHtml(err.message)}</div>`;
    }
  }

  async function analyzeWallet(address) {
    const clean = String(address || '').trim();
    if (!clean) {
      setStatus($('walletStatus'), 'Please paste a Solana wallet address or click one of the sample wallets.', 'error');
      return;
    }

    const reqId = ++state.walletReqId;
    $('walletInput').value = clean;
    setStatus($('walletStatus'), 'Reading wallet balances from Solana and pricing tokens via CoinGecko...');
    $('walletResults').classList.add('hidden');

    try {
      const rpcRes = await fetch(`/api/solana-rpc?address=${encodeURIComponent(clean)}&network=${state.network}`);
      const rpcData = await rpcRes.json();
      if (reqId !== state.walletReqId) return;
      if (!rpcRes.ok) throw new Error(rpcData.error || 'Could not inspect wallet');

      if (!state.solUsd) await loadSolOverview();
      if (reqId !== state.walletReqId) return;

      const mints = rpcData.tokens.map((t) => t.mint).slice(0, 30);
      let priceMap = {};
      if (mints.length > 0 && state.network === 'mainnet') {
        const cgRes = await fetch(`/api/coingecko?action=tokens-multi&addresses=${encodeURIComponent(mints.join(','))}`);
        if (reqId !== state.walletReqId) return;
        if (cgRes.ok) {
          const cgData = await cgRes.json();
          if (reqId !== state.walletReqId) return;
          priceMap = cgData.tokens || {};
        }
      }

      const holdings = [];
      const solUsdVal = rpcData.solBalance * state.solUsd;
      holdings.push({
        mint: SOL_MINT,
        symbol: 'SOL',
        name: 'Solana',
        image: null,
        amount: rpcData.solBalance,
        priceUsd: state.solUsd,
        usdValue: solUsdVal,
        change24h: null,
        liquidityUsd: 500_000_000,
        category: 'major'
      });

      for (const tok of rpcData.tokens) {
        const meta = priceMap[tok.mint];
        const price = meta?.priceUsd || 0;
        const usdValue = tok.amount * price;
        const liq = meta?.liquidityUsd || 0;
        const isMajor = STABLES_OR_MAJORS.has(tok.mint);
        const category = !meta || price <= 0 ? 'unpriced' : (isMajor || liq >= 1_000_000 ? 'major' : 'longtail');

        holdings.push({
          mint: tok.mint,
          symbol: meta?.symbol || shortAddr(tok.mint),
          name: meta?.name || 'Unverified / Long-Tail Token',
          image: meta?.image || null,
          amount: tok.amount,
          priceUsd: price,
          usdValue,
          change24h: meta?.change24h ?? null,
          liquidityUsd: liq,
          category
        });
      }

      holdings.sort((a, b) => b.usdValue - a.usdValue);

      const totalUsd = holdings.reduce((s, h) => s + h.usdValue, 0);
      const eurRate = state.solUsd > 0 && state.solEur > 0 ? state.solEur / state.solUsd : 0.92;
      const totalEur = totalUsd * eurRate;

      const majorUsd = holdings.filter((h) => h.category === 'major').reduce((s, h) => s + h.usdValue, 0);
      const longtailUsd = holdings.filter((h) => h.category === 'longtail').reduce((s, h) => s + h.usdValue, 0);
      const unpricedCount = holdings.filter((h) => h.category === 'unpriced').length;
      const pricedCount = holdings.length - unpricedCount;
      const thinLiqHoldings = holdings.filter((h) => h.usdValue >= 1 && h.liquidityUsd > 0 && h.liquidityUsd < 50_000);

      // Compute transparent 0-100 Health Score
      let score = 88;
      const insights = [];

      if (totalUsd === 0) {
        score = 50;
        insights.push('This wallet currently holds $0 in priced mainnet assets (or is empty on this network).');
      } else {
        const majorPct = (majorUsd / totalUsd) * 100;
        const topPct = (holdings[0].usdValue / totalUsd) * 100;

        if (majorPct >= 65) {
          insights.push(`Strong foundation: ${majorPct.toFixed(0)}% of your value sits in SOL, stablecoins, or deep-liquidity tokens.`);
        } else if (majorPct >= 30) {
          score -= 10;
          insights.push(`Moderate volatility: ${(100 - majorPct).toFixed(0)}% is in smaller long-tail tokens.`);
        } else {
          score -= 22;
          insights.push(`High volatility alert: ${(100 - majorPct).toFixed(0)}% of your funds are in higher-risk smaller tokens.`);
        }

        if (topPct > 85 && holdings.length > 1) {
          score -= 8;
          insights.push(`Concentrated position: ${holdings[0].symbol} makes up ${topPct.toFixed(0)}% of your wallet.`);
        }

        if (rpcData.solBalance < 0.01) {
          score -= 10;
          insights.push('Low SOL for fees: keep at least 0.02 SOL so transactions never fail.');
        } else {
          insights.push(`Fee buffer healthy: ${rpcData.solBalance.toFixed(3)} SOL is plenty for hundreds of Solana transactions.`);
        }
      }

      if (thinLiqHoldings.length > 0) {
        score -= Math.min(20, thinLiqHoldings.length * 10);
        insights.push(`Warning: ${thinLiqHoldings.length} token(s) (${thinLiqHoldings.map((t) => t.symbol).join(', ')}) have thin liquidity under $50k — selling large amounts may lose value to slippage.`);
      }

      if (unpricedCount > 0) {
        insights.push(`${unpricedCount} unpriced / dust or NFT-like token account(s) detected. Avoid interacting with unknown spam airdrop tokens.`);
      }

      score = Math.max(15, Math.min(98, Math.round(score)));

      // Render Score Ring
      const circumference = 314.16;
      const ring = $('healthRingProgress');
      ring.style.strokeDashoffset = String(circumference * (1 - score / 100));
      ring.style.stroke = score >= 75 ? '#14f195' : score >= 50 ? '#f59e0b' : '#ef4444';
      $('healthScoreNum').textContent = String(score);

      const vBadge = $('healthVerdictBadge');
      if (score >= 75) {
        vBadge.textContent = 'Healthy & Easy to Manage';
        vBadge.className = 'verdict-badge verdict-safe';
      } else if (score >= 50) {
        vBadge.textContent = 'Moderate Risk — Review Warnings';
        vBadge.className = 'verdict-badge verdict-warn';
      } else {
        vBadge.textContent = 'High Risk Exposure';
        vBadge.className = 'verdict-badge verdict-danger';
      }

      $('healthAddressTitle').textContent = `${shortAddr(clean)} (${state.network.toUpperCase()})`;
      $('healthSummaryText').textContent = `Scanned ${holdings.length} active balances live on Solana and cross-checked with CoinGecko.`;
      $('walletTotalUsd').textContent = fmtUsd(totalUsd);
      $('walletTotalEur').textContent = `€${totalEur.toLocaleString('en-US', { maximumFractionDigits: 2 })} EUR`;
      $('walletSolBal').textContent = `${fmtNum(rpcData.solBalance)} SOL`;
      $('walletSolUsd').textContent = `${fmtUsd(solUsdVal)} USD`;
      $('walletAssetCount').textContent = String(holdings.length);
      $('walletPricedCount').textContent = `${pricedCount} priced by CoinGecko`;

      // Portfolio Mix Bar
      const mPct = totalUsd > 0 ? Math.round((majorUsd / totalUsd) * 100) : 100;
      const lPct = totalUsd > 0 ? 100 - mPct : 0;
      $('portfolioMixBar').innerHTML = `
        <div class="mix-seg" style="width:${mPct}%;background:#14f195"></div>
        <div class="mix-seg" style="width:${lPct}%;background:#f59e0b"></div>
      `;
      $('portfolioMixLegend').innerHTML = `
        <span class="legend-item"><span class="legend-dot" style="background:#14f195"></span>Established / Major (${mPct}%)</span>
        <span class="legend-item"><span class="legend-dot" style="background:#f59e0b"></span>Long-Tail / Smaller (${lPct}%)</span>
      `;

      $('healthInsightsList').innerHTML = insights.map((line) => `<li>${escapeHtml(line)}</li>`).join('');

      // Holdings rows
      $('holdingsList').innerHTML = holdings.slice(0, 20).map((h) => {
        const liqBadge = h.mint === SOL_MINT || h.liquidityUsd >= 250_000
          ? '<span class="liq-pill liq-good">Easy to sell</span>'
          : h.liquidityUsd > 0
            ? `<span class="liq-pill liq-thin">Thin pool (${fmtUsd(h.liquidityUsd)})</span>`
            : '<span class="liq-pill liq-none">Unpriced / Dust</span>';

        const avatar = h.image
          ? `<img src="${escapeHtml(h.image)}" class="token-avatar" alt="${escapeHtml(h.symbol)}" loading="lazy" />`
          : `<span class="token-avatar-fallback">${escapeHtml(h.symbol.slice(0, 3))}</span>`;

        return `
          <div class="holding-row">
            <div class="holding-left">
              ${avatar}
              <div style="min-width:0">
                <div class="holding-title">${escapeHtml(h.name)} <span class="muted small">(${escapeHtml(h.symbol)})</span></div>
                <div class="holding-sub">${fmtNum(h.amount)} ${escapeHtml(h.symbol)}</div>
              </div>
            </div>
            <div class="holding-val">
              <div>${h.usdValue > 0 ? fmtUsd(h.usdValue) : '--'}</div>
              <div class="holding-sub">${h.priceUsd > 0 ? `${fmtUsd(h.priceUsd)} each` : 'No market price'}</div>
            </div>
            <div>${liqBadge}</div>
            <div>
              ${h.mint === SOL_MINT ? '<span class="muted small">Native</span>' : `<button type="button" class="chip-btn inspect-btn" data-mint="${escapeHtml(h.mint)}">Inspect Safety →</button>`}
            </div>
          </div>
        `;
      }).join('');

      document.querySelectorAll('.inspect-btn').forEach((btn) => {
        btn.addEventListener('click', () => {
          const mint = btn.dataset.mint;
          switchTab('safety');
          $('safetyInput').value = mint;
          runTokenSafety(mint);
        });
      });

      if (rpcData.partialWarning) {
        setStatus($('walletStatus'), rpcData.partialWarning, 'info');
      } else {
        setStatus($('walletStatus'), '');
      }
      $('walletResults').classList.remove('hidden');
    } catch (err) {
      if (reqId !== state.walletReqId) return;
      setStatus($('walletStatus'), err.message || 'Failed to inspect wallet.', 'error');
    }
  }

  async function runTokenSafety(rawQuery) {
    const query = String(rawQuery || '').trim();
    if (!query) {
      setStatus($('safetyStatus'), 'Enter a token symbol (like JUP or BONK) or a Solana mint address.', 'error');
      return;
    }

    const reqId = ++state.safetyReqId;
    $('safetyInput').value = query;
    setStatus($('safetyStatus'), 'Fetching live onchain liquidity, trading volume & CoinGecko metrics...');
    $('safetyResults').classList.add('hidden');

    try {
      const res = await fetch(`/api/coingecko?action=token-check&query=${encodeURIComponent(query)}`);
      const data = await res.json();
      if (reqId !== state.safetyReqId) return;
      if (!res.ok) throw new Error(data.error || 'Token check failed');

      const m = data.metrics || {};
      const liq = Number(m.liquidityUsd || 0);
      const vol = Number(m.volume24hUsd || 0);
      const fdv = m.fdvUsd ? Number(m.fdvUsd) : null;
      const mcap = m.marketCapUsd ? Number(m.marketCapUsd) : null;
      const ch24 = m.change24h;
      const buys = Number(m.buys24h || 0);
      const sells = Number(m.sells24h || 0);

      // Compute plain-English safety score
      let score = 40;
      if (liq >= 1_000_000) score += 30;
      else if (liq >= 100_000) score += 20;
      else if (liq >= 20_000) score += 8;

      if (vol >= 500_000) score += 20;
      else if (vol >= 50_000) score += 12;
      else if (vol >= 5_000) score += 5;

      if (data.coingeckoCoinId) score += 10;
      if (fdv && mcap && mcap / fdv < 0.25) score -= 10;

      const finalScore = Math.max(10, Math.min(99, score));
      const badge = $('safetyLightBadge');
      if (finalScore >= 75) {
        badge.textContent = `Safe · ${finalScore}/100`;
        badge.className = 'traffic-badge verdict-safe';
      } else if (finalScore >= 50) {
        badge.textContent = `Use Caution · ${finalScore}/100`;
        badge.className = 'traffic-badge verdict-warn';
      } else {
        badge.textContent = `High Risk · ${finalScore}/100`;
        badge.className = 'traffic-badge verdict-danger';
      }

      const img = $('safetyTokenImg');
      if (data.image) {
        img.src = data.image;
        img.classList.remove('hidden');
      } else {
        img.classList.add('hidden');
      }

      $('safetyTokenName').textContent = data.name;
      $('safetyTokenSymbol').textContent = data.symbol;
      $('safetyTokenMint').textContent = `Mint: ${data.mint}`;
      $('safetyTokenPrice').textContent = fmtUsd(m.priceUsd);

      const chEl = $('safetyTokenChange');
      if (ch24 !== null && ch24 !== undefined) {
        chEl.textContent = `${ch24 >= 0 ? '+' : ''}${Number(ch24).toFixed(2)}% (24h)`;
        chEl.className = `change-pill ${ch24 >= 0 ? 'up' : 'down'}`;
      } else {
        chEl.textContent = '24h --';
        chEl.className = 'change-pill neutral';
      }

      const fdvRatio = fdv && mcap ? Math.round((mcap / fdv) * 100) : null;
      const checks = [
        {
          q: 'Can I easily sell it?',
          tag: liq >= 250_000 ? 'Deep Pool' : liq >= 30_000 ? 'Medium Pool' : 'Thin Pool',
          cls: liq >= 250_000 ? 'verdict-safe' : liq >= 30_000 ? 'verdict-warn' : 'verdict-danger',
          val: fmtUsd(liq),
          desc: liq >= 250_000
            ? 'Healthy liquidity pool. Normal consumer swaps should execute without big price impact.'
            : 'Lower liquidity. Large swaps may suffer high slippage (worse price than quoted).'
        },
        {
          q: 'Is it actively traded today?',
          tag: vol >= 100_000 ? 'Active' : 'Quiet',
          cls: vol >= 100_000 ? 'verdict-safe' : 'verdict-warn',
          val: `${fmtUsd(vol)} (24h)`,
          desc: `${buys.toLocaleString()} buys vs ${sells.toLocaleString()} sells recorded in the top pool over 24 hours.`
        },
        {
          q: 'Is future token unlock a risk?',
          tag: fdvRatio === null ? 'Check FDV' : fdvRatio >= 50 ? 'Low Dilution' : 'Unlock Watch',
          cls: fdvRatio === null ? 'verdict-warn' : fdvRatio >= 50 ? 'verdict-safe' : 'verdict-warn',
          val: fdv ? `FDV ${fmtUsd(fdv)}` : 'Not reported',
          desc: fdvRatio !== null
            ? `${fdvRatio}% of total supply value is already circulating (${fmtUsd(mcap)} market cap vs ${fmtUsd(fdv)} FDV).`
            : 'FDV estimates total value if all tokens were unlocked today.'
        },
        {
          q: 'Listing & verification status',
          tag: data.coingeckoCoinId ? 'Listed on CoinGecko' : 'DEX-Only Token',
          cls: data.coingeckoCoinId ? 'verdict-safe' : 'verdict-warn',
          val: m.dexName ? `Top DEX: ${m.dexName}` : 'Solana Onchain',
          desc: data.coingeckoCoinId
            ? 'Verified CoinGecko catalog listing with established market history.'
            : 'Not yet in main CoinGecko catalog — tracked live via GeckoTerminal onchain pools.'
        }
      ];

      $('safetyChecksGrid').innerHTML = checks.map((c) => `
        <div class="check-card">
          <div class="check-top">
            <span class="check-q">${escapeHtml(c.q)}</span>
            <span class="verdict-badge ${c.cls}" style="margin:0">${escapeHtml(c.tag)}</span>
          </div>
          <div class="check-val">${escapeHtml(c.val)}</div>
          <div class="check-desc">${escapeHtml(c.desc)}</div>
        </div>
      `).join('');

      $('safetyDexTag').textContent = `${m.dexName || 'Solana'} · CoinGecko Onchain`;
      $('safetyChartBox').innerHTML = renderSparklineSvg(data.candles, '#2dd4bf');

      $('safetyExternalLinks').innerHTML = `
        <a href="${escapeHtml(data.coingeckoUrl)}" target="_blank" rel="noopener noreferrer" class="chip-btn">View on CoinGecko ↗</a>
        <a href="${escapeHtml(data.geckoterminalUrl)}" target="_blank" rel="noopener noreferrer" class="chip-btn">View Pools on GeckoTerminal ↗</a>
        <a href="${escapeHtml(data.jupiterUrl)}" target="_blank" rel="noopener noreferrer" class="chip-btn">Swap Safely on Jupiter ↗</a>
      `;

      setStatus($('safetyStatus'), '');
      $('safetyResults').classList.remove('hidden');
    } catch (err) {
      if (reqId !== state.safetyReqId) return;
      setStatus($('safetyStatus'), err.message || 'Could not scan token.', 'error');
    }
  }

  function updatePayConversion() {
    const recipient = $('payRecipient').value.trim() || '86xCnPeV69n6t3DnyGvkKobf9FdN2H9oiVDdaMpo2MMY';
    const usd = Math.max(0.01, Number($('payUsd').value || 0));
    const memo = $('payMemo').value.trim() || 'SolClear Payment';
    const solUsd = state.solUsd > 0 ? state.solUsd : 150;
    const solAmt = usd / solUsd;

    $('paySolEquivalent').textContent = `${solAmt.toFixed(5)} SOL`;
    $('payRateLabel').textContent = state.solUsd > 0
      ? `Live CoinGecko: 1 SOL = $${state.solUsd.toFixed(2)}`
      : 'Fetching live CoinGecko rate...';

    const solanaPayUri = `solana:${recipient}?amount=${solAmt.toFixed(6)}&label=SolClear&message=${encodeURIComponent(memo)}`;
    try {
      $('qrCodeBox').innerHTML = window.SolClearQR.toSvg(solanaPayUri, 210);
    } catch {
      $('qrCodeBox').innerHTML = '<div class="muted small">Enter a shorter memo or valid address.</div>';
    }

    const blinkUrl = `${window.location.origin}/api/actions/pay?to=${encodeURIComponent(recipient)}&label=${encodeURIComponent(memo)}&network=${state.network}`;
    $('blinkUrlInput').value = blinkUrl;
  }

  async function connectWallet() {
    const detected = window.SolClearWallet.detectProvider();
    if (!detected) {
      setStatus(
        $('walletStatus'),
        'No Solana wallet extension found in this browser. Install Phantom or Solflare—or paste any address above to test right away!',
        'error'
      );
      return;
    }

    try {
      const resp = await detected.provider.connect();
      const pubkey = resp?.publicKey?.toString?.() || detected.provider.publicKey?.toString?.();
      if (!pubkey) throw new Error('Wallet connection cancelled.');

      state.provider = detected.provider;
      state.providerName = detected.name;
      state.connectedAddress = pubkey;

      $('connectWalletBtn').textContent = `${detected.name}: ${shortAddr(pubkey)}`;
      $('useConnectedBtn').classList.remove('hidden');
      $('payUseMineBtn').classList.remove('hidden');
      analyzeWallet(pubkey);
    } catch (err) {
      setStatus($('walletStatus'), err.message || 'Could not connect wallet.', 'error');
    }
  }

  function bindEvents() {
    // Tabs
    document.querySelectorAll('.tab-btn').forEach((btn) => {
      btn.addEventListener('click', () => switchTab(btn.dataset.tab));
    });

    // Beginner mode toggle
    $('beginnerToggle').addEventListener('change', (e) => {
      document.body.classList.toggle('hide-beginner', !e.target.checked);
    });

    // Network toggle
    document.querySelectorAll('.net-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        state.network = btn.dataset.net;
        document.querySelectorAll('.net-btn').forEach((b) => b.classList.toggle('active', b === btn));
        updatePayConversion();
        if ($('walletInput').value.trim()) {
          analyzeWallet($('walletInput').value.trim());
        }
      });
    });

    // Wallet connect & Health form
    $('connectWalletBtn').addEventListener('click', connectWallet);
    $('walletForm').addEventListener('submit', (e) => {
      e.preventDefault();
      analyzeWallet($('walletInput').value);
    });
    $('useConnectedBtn').addEventListener('click', () => {
      if (state.connectedAddress) analyzeWallet(state.connectedAddress);
    });
    document.querySelectorAll('.sample-wallet-btn').forEach((btn) => {
      btn.addEventListener('click', () => analyzeWallet(btn.dataset.address));
    });

    // Safety form
    $('safetyForm').addEventListener('submit', (e) => {
      e.preventDefault();
      runTokenSafety($('safetyInput').value);
    });
    document.querySelectorAll('.sample-token-btn').forEach((btn) => {
      btn.addEventListener('click', () => runTokenSafety(btn.dataset.query));
    });

    // Pay form
    ['payRecipient', 'payUsd', 'payMemo'].forEach((id) => {
      $(id).addEventListener('input', updatePayConversion);
    });
    document.querySelectorAll('.usd-chip').forEach((btn) => {
      btn.addEventListener('click', () => {
        document.querySelectorAll('.usd-chip').forEach((b) => b.classList.remove('active'));
        btn.classList.add('active');
        $('payUsd').value = btn.dataset.usd;
        updatePayConversion();
      });
    });
    $('payUseMineBtn').addEventListener('click', () => {
      if (state.connectedAddress) {
        $('payRecipient').value = state.connectedAddress;
        updatePayConversion();
      }
    });

    $('copyBlinkBtn').addEventListener('click', async () => {
      try {
        await navigator.clipboard.writeText($('blinkUrlInput').value);
        $('copyBlinkBtn').textContent = 'Copied!';
        setTimeout(() => { $('copyBlinkBtn').textContent = 'Copy'; }, 1500);
      } catch {
        $('blinkUrlInput').select();
      }
    });

    $('testBlinkBtn').addEventListener('click', async () => {
      const box = $('blinkJsonPreview');
      box.classList.remove('hidden');
      box.textContent = 'Fetching live Solana Action JSON...';
      try {
        const res = await fetch($('blinkUrlInput').value);
        const json = await res.json();
        box.textContent = JSON.stringify(json, null, 2);
      } catch (err) {
        box.textContent = `Error: ${err.message}`;
      }
    });

    $('payNowBtn').addEventListener('click', async () => {
      const statusEl = $('payTxStatus');
      if (!state.provider || !state.connectedAddress) {
        await connectWallet();
        if (!state.provider) {
          setStatus(statusEl, 'Connect Phantom, Solflare, or Backpack first — or scan the QR code with your phone wallet!', 'error');
          return;
        }
      }

      const toAddress = $('payRecipient').value.trim();
      const usd = Number($('payUsd').value || 0);
      const solUsd = state.solUsd > 0 ? state.solUsd : 0;
      if (!solUsd || usd <= 0) {
        setStatus(statusEl, 'Enter a valid USD amount.', 'error');
        return;
      }

      const solAmount = usd / solUsd;
      setStatus(statusEl, `Preparing ${solAmount.toFixed(5)} SOL ($${usd.toFixed(2)}) transfer on ${state.network}...`);

      try {
        const sig = await window.SolClearWallet.sendSolPayment({
          provider: state.provider,
          fromAddress: state.connectedAddress,
          toAddress,
          solAmount,
          network: state.network
        });
        const explorerCluster = state.network === 'devnet' ? '?cluster=devnet' : '';
        statusEl.className = 'status-banner success';
        statusEl.innerHTML = `Payment sent! Signature: <a href="https://explorer.solana.com/tx/${encodeURIComponent(sig)}${explorerCluster}" target="_blank" rel="noopener noreferrer">${escapeHtml(shortAddr(sig))} ↗</a>`;
      } catch (err) {
        setStatus(statusEl, err.message || 'Transaction cancelled or failed.', 'error');
      }
    });
  }

  async function init() {
    bindEvents();
    await loadSolOverview();
    updatePayConversion();
    // Auto-populate with a clean active ecosystem wallet + JUP safety check so first impression is instant
    analyzeWallet('vines1vzrYbzLMRdu58ou5XTby4qAqVRLmqo36NKPTg');
    runTokenSafety('JUP');
  }

  init();
})();
