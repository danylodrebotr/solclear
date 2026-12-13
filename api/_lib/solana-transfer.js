/**
 * Pure-JS Solana legacy SystemProgram.transfer serializer.
 * Zero external dependencies — works in Vercel Serverless Functions & Node ESM.
 */

const BASE58_ALPHABET = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';
const BASE58_MAP = new Map(BASE58_ALPHABET.split('').map((ch, idx) => [ch, idx]));

export function isValidSolanaAddress(value) {
  if (typeof value !== 'string' || value.length < 32 || value.length > 44) return false;
  for (const ch of value) {
    if (!BASE58_MAP.has(ch)) return false;
  }
  try {
    return decodeBase58(value, 32).length === 32;
  } catch {
    return false;
  }
}

export function decodeBase58(input, expectedLength = null) {
  if (typeof input !== 'string' || input.length === 0) {
    throw new Error('Empty base58 string');
  }
  const bytes = [0];
  for (const ch of input) {
    const val = BASE58_MAP.get(ch);
    if (val === undefined) throw new Error(`Invalid base58 character: ${ch}`);
    let carry = val;
    for (let i = 0; i < bytes.length; i++) {
      const prod = bytes[i] * 58 + carry;
      bytes[i] = prod & 0xff;
      carry = prod >> 8;
    }
    while (carry > 0) {
      bytes.push(carry & 0xff);
      carry >>= 8;
    }
  }
  for (const ch of input) {
    if (ch === '1') bytes.push(0);
    else break;
  }
  const out = Uint8Array.from(bytes.reverse());
  if (expectedLength !== null && out.length !== expectedLength) {
    if (out.length < expectedLength) {
      const padded = new Uint8Array(expectedLength);
      padded.set(out, expectedLength - out.length);
      return padded;
    }
    throw new Error(`Expected ${expectedLength} bytes, got ${out.length}`);
  }
  return out;
}

/**
 * Builds an unsigned legacy Solana transaction for SystemProgram.transfer
 * and returns its Base64 encoding for Solana Actions / Blinks.
 */
export function buildUnsignedTransferTxBase64({ fromPubkey, toPubkey, lamports, recentBlockhash }) {
  const fromBytes = decodeBase58(fromPubkey, 32);
  const toBytes = decodeBase58(toPubkey, 32);
  const blockhashBytes = decodeBase58(recentBlockhash, 32);
  const systemProgramBytes = new Uint8Array(32); // 11111111111111111111111111111111

  const lamportsBig = BigInt(lamports);
  if (lamportsBig <= 0n) {
    throw new Error('Lamports must be positive');
  }

  // Instruction data: u32 LE instruction index (2 = Transfer) + u64 LE lamports
  const ixData = new Uint8Array(12);
  ixData[0] = 2;
  let temp = lamportsBig;
  for (let i = 0; i < 8; i++) {
    ixData[4 + i] = Number(temp & 0xffn);
    temp >>= 8n;
  }

  // Exact byte layout for 1-signer, 1-instruction SystemProgram.transfer:
  // [1] sig count
  // [64] empty signature placeholder
  // [3] header: [1, 0, 1]
  // [1] account keys count = 3
  // [96] from (32) + to (32) + systemProgram (32)
  // [32] recentBlockhash
  // [1] instructions count = 1
  // [1] programIdIndex = 2
  // [1] accounts len = 2
  // [2] accounts = [0, 1]
  // [1] data len = 12
  // [12] ixData
  const totalLen = 1 + 64 + 3 + 1 + 96 + 32 + 1 + 1 + 1 + 2 + 1 + 12;
  const tx = new Uint8Array(totalLen);
  let offset = 0;

  tx[offset++] = 1; // signature count
  offset += 64; // 64 zero bytes placeholder

  // Message header
  tx[offset++] = 1; // numRequiredSignatures
  tx[offset++] = 0; // numReadonlySignedAccounts
  tx[offset++] = 1; // numReadonlyUnsignedAccounts

  // Account keys
  tx[offset++] = 3;
  tx.set(fromBytes, offset); offset += 32;
  tx.set(toBytes, offset); offset += 32;
  tx.set(systemProgramBytes, offset); offset += 32;

  // Blockhash
  tx.set(blockhashBytes, offset); offset += 32;

  // Instructions
  tx[offset++] = 1; // 1 instruction
  tx[offset++] = 2; // programIdIndex (SystemProgram)
  tx[offset++] = 2; // account indices count
  tx[offset++] = 0; // from
  tx[offset++] = 1; // to
  tx[offset++] = 12; // instruction data length
  tx.set(ixData, offset);

  return Buffer.from(tx).toString('base64');
}
