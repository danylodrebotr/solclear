#!/usr/bin/env ruby
# Zero-dependency local dev server for SolClear (Ruby 2.6+)
# Mirrors Vercel serverless routes (/api/coingecko, /api/solana-rpc, /api/actions/pay)

require 'webrick'
require 'json'
require 'net/http'
require 'uri'
require 'cgi'
require 'base64'

ROOT_DIR = File.expand_path(__dir__)
PUBLIC_DIR = File.join(ROOT_DIR, 'public')
PORT = (ENV['PORT'] || 3456).to_i

# Load optional .env
env_file = File.join(ROOT_DIR, '.env')
if File.exist?(env_file)
  File.readlines(env_file).each do |line|
    s = line.strip
    next if s.empty? || s.start_with?('#')
    k, v = s.split('=', 2)
    ENV[k.strip] ||= v.to_s.strip if k
  end
end

CACHE = {}
CACHE_MUTEX = Mutex.new
TTL_SECONDS = 60

def cache_get(key)
  CACHE_MUTEX.synchronize do
    entry = CACHE[key]
    return nil unless entry
    if Time.now.to_f - entry[:ts] > TTL_SECONDS
      CACHE.delete(key)
      return nil
    end
    entry[:data]
  end
end

def cache_set(key, data)
  CACHE_MUTEX.synchronize do
    CACHE.shift if CACHE.size > 200
    CACHE[key] = { ts: Time.now.to_f, data: data }
    data
  end
end

BASE58_ALPHABET = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz'.freeze
BASE58_INDEX = BASE58_ALPHABET.each_char.with_index.to_h.freeze

def decode_base58(input, expected_len = nil)
  raise 'Empty base58' if input.nil? || input.empty?
  num = 0
  input.each_char do |ch|
    val = BASE58_INDEX[ch]
    raise "Invalid base58 char: #{ch}" if val.nil?
    num = num * 58 + val
  end
  bytes = []
  while num > 0
    bytes.unshift(num & 0xff)
    num >>= 8
  end
  leading_zeros = input.chars.take_while { |c| c == '1' }.length
  bytes = Array.new(leading_zeros, 0) + bytes
  if expected_len
    if bytes.length < expected_len
      bytes = Array.new(expected_len - bytes.length, 0) + bytes
    elsif bytes.length > expected_len
      raise "Expected #{expected_len} bytes, got #{bytes.length}"
    end
  end
  bytes
end

def valid_solana_address?(addr)
  return false unless addr.is_a?(String) && addr.match?(/\A[1-9A-HJ-NP-Za-km-z]{32,44}\z/)
  decode_base58(addr, 32).length == 32
rescue StandardError
  false
end

def build_unsigned_transfer_tx_b64(from_pubkey, to_pubkey, lamports, recent_blockhash)
  from_bytes = decode_base58(from_pubkey, 32)
  to_bytes = decode_base58(to_pubkey, 32)
  bh_bytes = decode_base58(recent_blockhash, 32)
  sys_bytes = Array.new(32, 0)
  ix_data = [2, 0, 0, 0] + [lamports].pack('Q<').bytes

  bytes = [1] + Array.new(64, 0) + [1, 0, 1, 3] + from_bytes + to_bytes + sys_bytes + bh_bytes + [1, 2, 2, 0, 1, 12] + ix_data
  Base64.strict_encode64(bytes.pack('C*'))
end

def http_get_json(url, headers = {})
  uri = URI.parse(url)
  http = Net::HTTP.new(uri.host, uri.port)
  http.use_ssl = (uri.scheme == 'https')
  http.open_timeout = 8
  http.read_timeout = 12
  req = Net::HTTP::Get.new(uri.request_uri)
  headers.each { |k, v| req[k] = v }
  res = http.request(req)
  code = res.code.to_i
  raise({ status: 429, message: 'CoinGecko rate limit reached. Retry shortly.' }.to_json) if code == 429
  raise({ status: code, message: "Upstream HTTP #{code}" }.to_json) unless code.between?(200, 299)
  JSON.parse(res.body)
end

def http_post_json(url, payload)
  uri = URI.parse(url)
  http = Net::HTTP.new(uri.host, uri.port)
  http.use_ssl = (uri.scheme == 'https')
  http.open_timeout = 8
  http.read_timeout = 12
  req = Net::HTTP::Post.new(uri.request_uri)
  req['Content-Type'] = 'application/json'
  req.body = payload.to_json
  res = http.request(req)
  raise "HTTP #{res.code}" unless res.code.to_i.between?(200, 299)
  JSON.parse(res.body)
end

def cg_config
  key = ENV['COINGECKO_API_KEY'].to_s.strip
  tier = ENV['COINGECKO_API_TIER'].to_s.strip.downcase
  if !key.empty? && tier == 'pro'
    { base: 'https://pro-api.coingecko.com/api/v3', headers: { 'x-cg-pro-api-key' => key, 'Accept' => 'application/json' }, has_key: true }
  elsif !key.empty?
    { base: 'https://api.coingecko.com/api/v3', headers: { 'x-cg-demo-api-key' => key, 'Accept' => 'application/json' }, has_key: true }
  else
    { base: 'https://api.coingecko.com/api/v3', headers: { 'Accept' => 'application/json' }, has_key: false }
  end
end

def cg_fetch(path)
  cfg = cg_config
  http_get_json("#{cfg[:base]}#{path}", cfg[:headers])
end

def gt_fetch(path)
  http_get_json("https://api.geckoterminal.com/api/v2#{path}", { 'Accept' => 'application/json;version=20230302' })
end

def sol_overview
  cached = cache_get('sol-overview')
  return cached if cached

  price_data = cg_fetch('/simple/price?ids=solana&vs_currencies=usd,eur&include_24hr_change=true&include_24hr_vol=true&include_market_cap=true')
  chart_data = begin
    cg_fetch('/coins/solana/market_chart?vs_currency=usd&days=7')
  rescue StandardError
    { 'prices' => [] }
  end
  markets = begin
    cg_fetch('/coins/markets?vs_currency=usd&category=solana-ecosystem&order=market_cap_desc&per_page=10&page=1&sparkline=true&price_change_percentage=24h,7d')
  rescue StandardError
    []
  end

  sol = price_data['solana'] || {}
  prices = chart_data['prices'] || []
  sparkline = []
  prices.each_with_index do |pt, idx|
    sparkline << { t: pt[0], p: pt[1] } if idx % 4 == 0 || idx == prices.length - 1
  end

  eco = markets.is_a?(Array) ? markets.map do |c|
    {
      id: c['id'],
      symbol: c['symbol'].to_s.upcase,
      name: c['name'],
      image: c['image'],
      price: c['current_price'],
      change24h: c['price_change_percentage_24h'],
      marketCap: c['market_cap'],
      volume24h: c['total_volume']
    }
  end : []

  cache_set('sol-overview', {
    source: 'CoinGecko API',
    updatedAt: Time.now.utc.iso8601,
    sol: {
      usd: sol['usd'].to_f,
      eur: sol['eur'].to_f,
      usd_24h_change: sol['usd_24h_change'].to_f,
      usd_24h_vol: sol['usd_24h_vol'].to_f,
      usd_market_cap: sol['usd_market_cap'].to_f
    },
    sparkline7d: sparkline,
    ecosystemTop: eco
  })
end

def tokens_multi(addresses_param)
  list = addresses_param.to_s.split(',').map(&:strip).select { |s| valid_solana_address?(s) }.uniq.first(30)
  return { source: 'CoinGecko / GeckoTerminal Onchain API', tokens: {} } if list.empty?

  key = "tokens-multi:#{list.sort.join(',')}"
  cached = cache_get(key)
  return cached if cached

  raw = nil
  if cg_config[:has_key]
    raw = begin
      cg_fetch("/onchain/networks/solana/tokens/multi/#{list.join(',')}?include=top_pools")
    rescue StandardError
      nil
    end
  end
  raw ||= gt_fetch("/networks/solana/tokens/multi/#{list.join(',')}?include=top_pools")

  included_pools = {}
  (raw['included'] || []).each do |item|
    included_pools[item['id']] = item['attributes'] || {} if item['type'] == 'pool'
  end

  tokens = {}
  (raw['data'] || []).each do |item|
    attr = item['attributes'] || {}
    addr = attr['address'] || item['id'].to_s.sub('solana_', '')
    top_pool_ref = item.dig('relationships', 'top_pools', 'data', 0, 'id')
    pool_attr = top_pool_ref ? included_pools[top_pool_ref] : nil

    img = attr['image_url']
    img = nil if img.nil? || img == 'missing.png'

    tokens[addr] = {
      address: addr,
      name: attr['name'] || 'Unknown Token',
      symbol: (attr['symbol'] || 'TOKEN').to_s.upcase,
      image: img,
      decimals: attr['decimals'] || 6,
      priceUsd: attr['price_usd'] ? attr['price_usd'].to_f : (pool_attr && pool_attr['base_token_price_usd'] ? pool_attr['base_token_price_usd'].to_f : 0.0),
      fdvUsd: attr['fdv_usd'] ? attr['fdv_usd'].to_f : nil,
      marketCapUsd: attr['market_cap_usd'] ? attr['market_cap_usd'].to_f : nil,
      volume24hUsd: attr.dig('volume_usd', 'h24') ? attr.dig('volume_usd', 'h24').to_f : (pool_attr ? pool_attr.dig('volume_usd', 'h24').to_f : 0.0),
      liquidityUsd: attr['total_reserve_in_usd'] ? attr['total_reserve_in_usd'].to_f : (pool_attr ? pool_attr['reserve_in_usd'].to_f : 0.0),
      change24h: pool_attr && pool_attr.dig('price_change_percentage', 'h24') ? pool_attr.dig('price_change_percentage', 'h24').to_f : nil,
      coingeckoCoinId: attr['coingecko_coin_id']
    }
  end

  cache_set(key, { source: 'CoinGecko / GeckoTerminal Onchain API', tokens: tokens })
end

def token_safety_check(raw_query)
  query = raw_query.to_s.strip
  raise({ status: 400, message: 'Please enter a token name, ticker, or Solana mint address.' }.to_json) if query.empty?

  key = "token-check:#{query.downcase}"
  cached = cache_get(key)
  return cached if cached

  mint = valid_solana_address?(query) ? query : nil
  cg_coin = nil

  unless mint
    gt_search = begin
      gt_fetch("/search/pools?query=#{CGI.escape(query)}&network=solana")
    rescue StandardError
      { 'data' => [] }
    end
    cg_search = begin
      cg_fetch("/search?query=#{CGI.escape(query)}")
    rescue StandardError
      { 'coins' => [] }
    end
    cg_coin = (cg_search['coins'] || [])[0]

    q_lower = query.downcase
    best_score = -1.0
    (gt_search['data'] || []).each do |p|
      attr = p['attributes'] || {}
      base_addr = p.dig('relationships', 'base_token', 'data', 'id').to_s.sub('solana_', '')
      next unless valid_solana_address?(base_addr)
      reserve = attr['reserve_in_usd'].to_f
      base_sym = attr['name'].to_s.downcase.split('/').first.to_s.strip
      score = (base_sym == q_lower ? 1e12 : 0.0) + reserve
      if score > best_score
        best_score = score
        mint = base_addr
      end
    end

    if mint.nil? && cg_coin && cg_coin['id']
      begin
        detail = cg_fetch("/coins/#{CGI.escape(cg_coin['id'])}?localization=false&tickers=false&market_data=false&community_data=false&developer_data=false")
        sol_plat = detail.dig('platforms', 'solana')
        mint = sol_plat if valid_solana_address?(sol_plat)
      rescue StandardError
        # ignore
      end
    end
  end

  raise({ status: 404, message: "No Solana token found matching \"#{query}\"." }.to_json) unless mint

  token_resp = gt_fetch("/networks/solana/tokens/#{mint}?include=top_pools")
  pools_resp = begin
    gt_fetch("/networks/solana/tokens/#{mint}/pools?page=1")
  rescue StandardError
    { 'data' => [] }
  end

  attr = token_resp.dig('data', 'attributes') || {}
  top_pool = (pools_resp['data'] || [])[0] || (token_resp['included'] || []).find { |i| i['type'] == 'pool' }
  pool_attr = top_pool ? (top_pool['attributes'] || {}) : {}
  pool_addr = pool_attr['address'] || (top_pool ? top_pool['id'].to_s.sub('solana_', '') : nil)

  candles = []
  if pool_addr
    begin
      ohlcv = gt_fetch("/networks/solana/pools/#{pool_addr}/ohlcv/hour?aggregate=4&limit=42")
      list = ohlcv.dig('data', 'attributes', 'ohlcv_list') || []
      candles = list.reverse.map { |t, o, h, l, c, v| { t: t * 1000, open: o, high: h, low: l, close: c, volume: v } }
    rescue StandardError
      candles = []
    end
  end

  img = attr['image_url']
  img = (cg_coin && cg_coin['large']) if img.nil? || img == 'missing.png'
  cg_id = attr['coingecko_coin_id'] || (cg_coin && cg_coin['id'])

  cache_set(key, {
    source: 'CoinGecko / GeckoTerminal Onchain API',
    mint: mint,
    name: attr['name'] || (cg_coin && cg_coin['name']) || 'Unknown Token',
    symbol: (attr['symbol'] || (cg_coin && cg_coin['symbol']) || 'TOKEN').to_s.upcase,
    image: img,
    coingeckoCoinId: cg_id,
    coingeckoUrl: cg_id ? "https://www.coingecko.com/en/coins/#{cg_id}" : "https://www.geckoterminal.com/solana/tokens/#{mint}",
    geckoterminalUrl: "https://www.geckoterminal.com/solana/tokens/#{mint}",
    jupiterUrl: "https://jup.ag/swap/SOL-#{mint}",
    metrics: {
      priceUsd: (attr['price_usd'] || pool_attr['base_token_price_usd']).to_f,
      change24h: pool_attr.dig('price_change_percentage', 'h24') ? pool_attr.dig('price_change_percentage', 'h24').to_f : nil,
      liquidityUsd: (attr['total_reserve_in_usd'] || pool_attr['reserve_in_usd']).to_f,
      volume24hUsd: (attr.dig('volume_usd', 'h24') || pool_attr.dig('volume_usd', 'h24')).to_f,
      fdvUsd: attr['fdv_usd'] ? attr['fdv_usd'].to_f : (pool_attr['fdv_usd'] ? pool_attr['fdv_usd'].to_f : nil),
      marketCapUsd: attr['market_cap_usd'] ? attr['market_cap_usd'].to_f : (pool_attr['market_cap_usd'] ? pool_attr['market_cap_usd'].to_f : nil),
      buys24h: pool_attr.dig('transactions', 'h24', 'buys').to_i,
      sells24h: pool_attr.dig('transactions', 'h24', 'sells').to_i,
      poolAddress: pool_addr,
      poolCreatedAt: pool_attr['pool_created_at'],
      dexName: top_pool ? top_pool.dig('relationships', 'dex', 'data', 'id') : 'Solana DEX'
    },
    candles: candles
  })
end

ALLOWED_RPC = %w[getBalance getTokenAccountsByOwner getLatestBlockhash].freeze
SPL_TOKEN = 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA'.freeze
TOKEN_2022 = 'TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb'.freeze

def rpc_call(method, params, network = 'mainnet')
  raise({ status: 403, message: 'RPC method not permitted' }.to_json) unless ALLOWED_RPC.include?(method)
  urls = network == 'devnet' ? ['https://api.devnet.solana.com'] : [ENV['SOLANA_RPC_URL'], 'https://api.mainnet-beta.solana.com', 'https://solana-rpc.publicnode.com'].compact.reject(&:empty?)
  last_err = nil
  urls.each do |u|
    begin
      res = http_post_json(u, { jsonrpc: '2.0', id: 1, method: method, params: params })
      if res['error']
        last_err = res['error']['message']
        next
      end
      return res['result']
    rescue StandardError => e
      last_err = e.message
    end
  end
  raise({ status: 502, message: last_err || 'Solana RPC failed' }.to_json)
end

def wallet_snapshot(address, network = 'mainnet')
  raise({ status: 400, message: 'Invalid Solana wallet address.' }.to_json) unless valid_solana_address?(address)

  bal_res = rpc_call('getBalance', [address, { commitment: 'confirmed' }], network)
  spl_res = rpc_call('getTokenAccountsByOwner', [address, { programId: SPL_TOKEN }, { encoding: 'jsonParsed', commitment: 'confirmed' }], network)
  t22_res = begin
    rpc_call('getTokenAccountsByOwner', [address, { programId: TOKEN_2022 }, { encoding: 'jsonParsed', commitment: 'confirmed' }], network)
  rescue StandardError
    { 'value' => [] }
  end

  merged = {}
  [[spl_res['value'], 'spl-token'], [t22_res['value'], 'token-2022']].each do |items, prog|
    (items || []).each do |acc|
      info = acc.dig('account', 'data', 'parsed', 'info')
      next unless info
      mint = info['mint']
      ta = info['tokenAmount'] || {}
      amt = (ta['uiAmountString'] || ta['uiAmount']).to_f
      next if mint.nil? || amt <= 0
      if merged[mint]
        merged[mint][:amount] += amt
      else
        merged[mint] = { mint: mint, amount: amt, decimals: ta['decimals'].to_i, program: prog }
      end
    end
  end

  sorted_tokens = merged.values.sort_by { |t| [t[:decimals] >= 2 ? 0 : 1, -t[:amount]] }

  {
    address: address,
    network: network == 'devnet' ? 'devnet' : 'mainnet',
    solBalance: (bal_res['value'].to_f / 1e9),
    tokens: sorted_tokens
  }
end

def send_json(res, status, obj)
  res.status = status
  res['Content-Type'] = 'application/json; charset=utf-8'
  res['Access-Control-Allow-Origin'] = '*'
  res.body = obj.to_json
end

def handle_error(res, err)
  parsed = begin
    JSON.parse(err.message)
  rescue StandardError
    nil
  end
  if parsed && parsed['message']
    send_json(res, parsed['status'] || 500, { error: parsed['message'] })
  else
    send_json(res, 500, { error: err.message })
  end
end

def url_params(req)
  URI.decode_www_form(req.query_string.to_s).to_h
end

server = WEBrick::HTTPServer.new(Port: PORT, BindAddress: '127.0.0.1', AccessLog: [], Logger: WEBrick::Log.new($stderr, WEBrick::Log::WARN))

server.mount_proc '/api/coingecko' do |req, res|
  begin
    q = url_params(req)
    case q['action']
    when 'sol-overview'
      send_json(res, 200, sol_overview)
    when 'tokens-multi'
      send_json(res, 200, tokens_multi(q['addresses']))
    when 'token-check'
      send_json(res, 200, token_safety_check(q['query']))
    else
      send_json(res, 400, { error: 'Unsupported action' })
    end
  rescue StandardError => e
    handle_error(res, e)
  end
end

server.mount_proc '/api/solana-rpc' do |req, res|
  begin
    if req.request_method == 'GET'
      q = url_params(req)
      send_json(res, 200, wallet_snapshot(q['address'], q['network'] || 'mainnet'))
    elsif req.request_method == 'POST'
      body = JSON.parse(req.body.to_s)
      send_json(res, 200, { result: rpc_call(body['method'], body['params'] || [], body['network'] || 'mainnet') })
    else
      send_json(res, 405, { error: 'Method not allowed' })
    end
  rescue StandardError => e
    handle_error(res, e)
  end
end

server.mount_proc '/api/actions/pay' do |req, res|
  res['Access-Control-Allow-Origin'] = '*'
  res['Access-Control-Allow-Methods'] = 'GET,POST,PUT,OPTIONS'
  res['Access-Control-Allow-Headers'] = 'Content-Type, Authorization, Content-Encoding, Accept-Encoding, X-Accept-Action-Version, X-Accept-Blockchain-Ids'
  res['X-Action-Version'] = '2.1.3'
  res['X-Blockchain-Ids'] = 'solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp'

  if req.request_method == 'OPTIONS'
    res.status = 200
    next
  end

  begin
    q = url_params(req)
    to = valid_solana_address?(q['to']) ? q['to'] : '86xCnPeV69n6t3DnyGvkKobf9FdN2H9oiVDdaMpo2MMY'
    label = (q['label'] || 'SolClear Payment').to_s[0, 60]
    network = q['network'] == 'devnet' ? 'devnet' : 'mainnet'
    origin = "http://#{req['Host'] || "localhost:#{PORT}"}"
    sol_usd = sol_overview.dig(:sol, :usd).to_f
    raise({ status: 503, message: 'SOL price unavailable' }.to_json) if sol_usd <= 0

    if req.request_method == 'GET'
      short_to = "#{to[0, 4]}...#{to[-4, 4]}"
      usd_to_sol = ->(u) { format('%.4f', u / sol_usd) }
      send_json(res, 200, {
        type: 'action',
        icon: "#{origin}/icon.svg",
        title: "#{label} (#{short_to})",
        description: "Pay in Dollars, settle in SOL. Live CoinGecko rate: 1 SOL = $#{format('%.2f', sol_usd)} USD. $5 = #{usd_to_sol.call(5)} SOL · $15 = #{usd_to_sol.call(15)} SOL · $50 = #{usd_to_sol.call(50)} SOL.",
        label: 'Pay in USD',
        links: {
          actions: [
            { label: "$5 (#{usd_to_sol.call(5)} SOL)", href: "#{origin}/api/actions/pay?to=#{to}&usd=5&label=#{CGI.escape(label)}&network=#{network}" },
            { label: "$15 (#{usd_to_sol.call(15)} SOL)", href: "#{origin}/api/actions/pay?to=#{to}&usd=15&label=#{CGI.escape(label)}&network=#{network}" },
            { label: "$50 (#{usd_to_sol.call(50)} SOL)", href: "#{origin}/api/actions/pay?to=#{to}&usd=50&label=#{CGI.escape(label)}&network=#{network}" },
            {
              label: 'Send Custom USD',
              href: "#{origin}/api/actions/pay?to=#{to}&usd={usd}&label=#{CGI.escape(label)}&network=#{network}",
              parameters: [{ name: 'usd', label: 'Enter amount in USD (e.g. 25)', required: true }]
            }
          ]
        }
      })
    elsif req.request_method == 'POST'
      body = JSON.parse(req.body.to_s)
      account = body['account']
      usd_amt = q['usd'].to_f
      raise({ status: 400, message: 'Invalid sender account' }.to_json) unless valid_solana_address?(account)
      raise({ status: 400, message: 'Invalid USD amount' }.to_json) unless usd_amt > 0 && usd_amt <= 100_000

      sol_amt = usd_amt / sol_usd
      lamports = [(sol_amt * 1e9).round, 1].max
      bh_res = rpc_call('getLatestBlockhash', [{ commitment: 'confirmed' }], network)
      bh = bh_res.dig('value', 'blockhash')
      raise({ status: 502, message: 'Missing blockhash' }.to_json) unless bh

      tx = build_unsigned_transfer_tx_b64(account, to, lamports, bh)
      send_json(res, 200, {
        type: 'transaction',
        transaction: tx,
        message: "Sending $#{format('%.2f', usd_amt)} (#{format('%.5f', sol_amt)} SOL) · Live CoinGecko rate $#{format('%.2f', sol_usd)}/SOL"
      })
    end
  rescue StandardError => e
    handle_error(res, e)
  end
end

server.mount('/', WEBrick::HTTPServlet::FileHandler, PUBLIC_DIR)

trap('INT') { server.shutdown }
trap('TERM') { server.shutdown }
puts "SolClear local preview running at http://localhost:#{PORT}"
server.start
