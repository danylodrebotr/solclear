/**
 * Self-contained pure-JS QR Code SVG generator (Byte mode, ECC Level L, Versions 1-10).
 * Generates crisp inline SVG QR codes for Solana Pay URIs with zero external requests.
 */
(function (global) {
  const EXP = new Uint8Array(512);
  const LOG = new Uint8Array(256);
  let x = 1;
  for (let i = 0; i < 255; i++) {
    EXP[i] = x;
    LOG[x] = i;
    x <<= 1;
    if (x & 0x100) x ^= 0x11d;
  }
  for (let i = 255; i < 512; i++) EXP[i] = EXP[i - 255];

  function gfMul(a, b) {
    if (a === 0 || b === 0) return 0;
    return EXP[LOG[a] + LOG[b]];
  }

  function rsGenerator(ecCount) {
    let poly = [1];
    for (let i = 0; i < ecCount; i++) {
      const next = new Array(poly.length + 1).fill(0);
      const factor = EXP[i];
      for (let j = 0; j < poly.length; j++) {
        next[j] ^= poly[j];
        next[j + 1] ^= gfMul(poly[j], factor);
      }
      poly = next;
    }
    return poly;
  }

  function rsCompute(data, ecCount) {
    const gen = rsGenerator(ecCount);
    const res = new Uint8Array(data.length + ecCount);
    res.set(data);
    for (let i = 0; i < data.length; i++) {
      const coef = res[i];
      if (coef !== 0) {
        for (let j = 0; j < gen.length; j++) {
          res[i + j] ^= gfMul(gen[j], coef);
        }
      }
    }
    return res.slice(data.length);
  }

  // Version specs for ECC Level L (Byte mode): [totalDataBytes, ecBytesPerBlock, blocksG1, dataPerBlockG1, blocksG2, dataPerBlockG2, alignCoords]
  const SPECS = {
    1:  [19,  7,  1, 19, 0, 0, []],
    2:  [34,  10, 1, 34, 0, 0, [6, 18]],
    3:  [55,  15, 1, 55, 0, 0, [6, 22]],
    4:  [80,  20, 1, 80, 0, 0, [6, 26]],
    5:  [108, 26, 1, 108, 0, 0, [6, 30]],
    6:  [136, 18, 2, 68, 0, 0, [6, 34]],
    7:  [156, 20, 2, 78, 0, 0, [6, 22, 38]],
    8:  [194, 24, 2, 97, 0, 0, [6, 24, 42]],
    9:  [232, 30, 2, 116, 0, 0, [6, 26, 46]],
    10: [274, 18, 2, 68, 2, 69, [6, 28, 50]]
  };

  function encodeData(text) {
    const raw = new TextEncoder().encode(text);
    let version = 1;
    while (version <= 10) {
      const cap = SPECS[version][0];
      const headerBytes = version < 10 ? 2 : 3; // 4-bit mode + 8/16-bit len + 4-bit terminator ~= 2 bytes
      if (raw.length + headerBytes <= cap) break;
      version++;
    }
    if (version > 10) throw new Error('QR payload too long');

    const [totalDataBytes, ecPerBlock, b1, d1, b2, d2] = SPECS[version];
    const bits = [];
    const pushBits = (val, len) => {
      for (let i = len - 1; i >= 0; i--) bits.push((val >> i) & 1);
    };

    pushBits(0b0100, 4); // Byte mode
    pushBits(raw.length, version < 10 ? 8 : 16);
    for (const b of raw) pushBits(b, 8);
    const maxBits = totalDataBytes * 8;
    const termLen = Math.min(4, maxBits - bits.length);
    pushBits(0, termLen);
    while (bits.length % 8 !== 0) bits.push(0);

    const dataBytes = [];
    for (let i = 0; i < bits.length; i += 8) {
      let byte = 0;
      for (let j = 0; j < 8; j++) byte = (byte << 1) | bits[i + j];
      dataBytes.push(byte);
    }
    const pads = [0xec, 0x11];
    let pi = 0;
    while (dataBytes.length < totalDataBytes) {
      dataBytes.push(pads[pi++ % 2]);
    }

    const blocks = [];
    const ecBlocks = [];
    let off = 0;
    for (let i = 0; i < b1; i++) {
      const blk = dataBytes.slice(off, off + d1);
      off += d1;
      blocks.push(blk);
      ecBlocks.push(rsCompute(blk, ecPerBlock));
    }
    for (let i = 0; i < b2; i++) {
      const blk = dataBytes.slice(off, off + d2);
      off += d2;
      blocks.push(blk);
      ecBlocks.push(rsCompute(blk, ecPerBlock));
    }

    const codewords = [];
    const maxDataLen = Math.max(d1, d2);
    for (let i = 0; i < maxDataLen; i++) {
      for (const blk of blocks) {
        if (i < blk.length) codewords.push(blk[i]);
      }
    }
    for (let i = 0; i < ecPerBlock; i++) {
      for (const ec of ecBlocks) codewords.push(ec[i]);
    }

    return { version, codewords };
  }

  function makeMatrix(version, codewords) {
    const size = version * 4 + 17;
    const grid = Array.from({ length: size }, () => new Int8Array(size).fill(-1));
    const fixed = Array.from({ length: size }, () => new Uint8Array(size));

    const setMod = (r, c, val, isFixed = true) => {
      if (r < 0 || r >= size || c < 0 || c >= size) return;
      grid[r][c] = val ? 1 : 0;
      if (isFixed) fixed[r][c] = 1;
    };

    const drawFinder = (r0, c0) => {
      for (let dr = -1; dr <= 7; dr++) {
        for (let dc = -1; dc <= 7; dc++) {
          const r = r0 + dr, c = c0 + dc;
          if (r < 0 || r >= size || c < 0 || c >= size) continue;
          const inBox = dr >= 0 && dr <= 6 && dc >= 0 && dc <= 6;
          const onBorder = dr === 0 || dr === 6 || dc === 0 || dc === 6;
          const inCenter = dr >= 2 && dr <= 4 && dc >= 2 && dc <= 4;
          setMod(r, c, inBox && (onBorder || inCenter));
        }
      }
    };

    drawFinder(0, 0);
    drawFinder(0, size - 7);
    drawFinder(size - 7, 0);

    // Alignment patterns
    const aligns = SPECS[version][6];
    for (const r of aligns) {
      for (const c of aligns) {
        if (fixed[r][c]) continue;
        for (let dr = -2; dr <= 2; dr++) {
          for (let dc = -2; dc <= 2; dc++) {
            const dark = Math.abs(dr) === 2 || Math.abs(dc) === 2 || (dr === 0 && dc === 0);
            setMod(r + dr, c + dc, dark);
          }
        }
      }
    }

    // Timing patterns
    for (let i = 8; i < size - 8; i++) {
      if (!fixed[6][i]) setMod(6, i, i % 2 === 0);
      if (!fixed[i][6]) setMod(i, 6, i % 2 === 0);
    }

    // Dark module + reserve format areas
    setMod(size - 8, 8, 1);
    for (let i = 0; i < 9; i++) {
      if (!fixed[8][i]) setMod(8, i, 0);
      if (!fixed[i][8]) setMod(i, 8, 0);
    }
    for (let i = 0; i < 8; i++) {
      if (!fixed[8][size - 1 - i]) setMod(8, size - 1 - i, 0);
      if (!fixed[size - 1 - i][8]) setMod(size - 1 - i, 8, 0);
    }

    // Version info for >= 7
    if (version >= 7) {
      let vInfo = version << 12;
      let rem = vInfo;
      for (let i = 17; i >= 12; i--) {
        if ((rem >> i) & 1) rem ^= 0x1f25 << (i - 12);
      }
      const bits = vInfo | rem;
      for (let i = 0; i < 18; i++) {
        const bit = (bits >> i) & 1;
        const a = Math.floor(i / 3);
        const b = size - 11 + (i % 3);
        setMod(a, b, bit);
        setMod(b, a, bit);
      }
    }

    // Data bit stream
    const bitStream = [];
    for (const cw of codewords) {
      for (let i = 7; i >= 0; i--) bitStream.push((cw >> i) & 1);
    }

    // Place data with mask 0 ((r + c) % 2 === 0) — choose best mask 0..7
    const placeAndMask = (maskId) => {
      const m = grid.map((row) => Int8Array.from(row));
      let bi = 0;
      let up = true;
      for (let col = size - 1; col > 0; col -= 2) {
        if (col === 6) col--;
        for (let step = 0; step < size; step++) {
          const r = up ? size - 1 - step : step;
          for (let dc = 0; dc < 2; dc++) {
            const c = col - dc;
            if (fixed[r][c]) continue;
            let bit = bi < bitStream.length ? bitStream[bi++] : 0;
            const cond =
              maskId === 0 ? (r + c) % 2 === 0 :
              maskId === 1 ? r % 2 === 0 :
              maskId === 2 ? c % 3 === 0 :
              maskId === 3 ? (r + c) % 3 === 0 :
              maskId === 4 ? (Math.floor(r / 2) + Math.floor(c / 3)) % 2 === 0 :
              maskId === 5 ? ((r * c) % 2 + (r * c) % 3) === 0 :
              maskId === 6 ? (((r * c) % 2 + (r * c) % 3) % 2) === 0 :
              (((r + c) % 2 + (r * c) % 3) % 2) === 0;
            if (cond) bit ^= 1;
            m[r][c] = bit;
          }
        }
        up = !up;
      }

      // Format info: ECC Level L = 01
      const fmtData = (0b01 << 3) | maskId;
      let rem = fmtData << 10;
      for (let i = 14; i >= 10; i--) {
        if ((rem >> i) & 1) rem ^= 0x537 << (i - 10);
      }
      const fmt = ((fmtData << 10) | rem) ^ 0x5412;
      for (let i = 0; i <= 5; i++) m[8][i] = (fmt >> (14 - i)) & 1;
      m[8][7] = (fmt >> 8) & 1;
      m[8][8] = (fmt >> 7) & 1;
      m[7][8] = (fmt >> 6) & 1;
      for (let i = 9; i <= 14; i++) m[14 - i][8] = (fmt >> (14 - i)) & 1;
      for (let i = 0; i <= 7; i++) m[size - 1 - i][8] = (fmt >> (14 - i)) & 1;
      for (let i = 8; i <= 14; i++) m[8][size - 15 + i] = (fmt >> (14 - i)) & 1;
      return m;
    };

    const scoreMatrix = (m) => {
      let penalty = 0;
      for (let r = 0; r < size; r++) {
        let run = 1;
        for (let c = 1; c < size; c++) {
          if (m[r][c] === m[r][c - 1]) run++;
          else { if (run >= 5) penalty += run - 2; run = 1; }
        }
        if (run >= 5) penalty += run - 2;
      }
      for (let c = 0; c < size; c++) {
        let run = 1;
        for (let r = 1; r < size; r++) {
          if (m[r][c] === m[r - 1][c]) run++;
          else { if (run >= 5) penalty += run - 2; run = 1; }
        }
        if (run >= 5) penalty += run - 2;
      }
      return penalty;
    };

    let best = null;
    let bestScore = Infinity;
    for (let maskId = 0; maskId < 8; maskId++) {
      const m = placeAndMask(maskId);
      const sc = scoreMatrix(m);
      if (sc < bestScore) {
        bestScore = sc;
        best = m;
      }
    }
    return best;
  }

  global.SolClearQR = {
    toSvg(text, pxSize = 216) {
      const { version, codewords } = encodeData(text);
      const matrix = makeMatrix(version, codewords);
      const n = matrix.length;
      const quiet = 3;
      const total = n + quiet * 2;
      const paths = [];
      for (let r = 0; r < n; r++) {
        for (let c = 0; c < n; c++) {
          if (matrix[r][c] === 1) {
            paths.push(`M${c + quiet},${r + quiet}h1v1h-1z`);
          }
        }
      }
      return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${total} ${total}" width="${pxSize}" height="${pxSize}" shape-rendering="crispEdges" role="img" aria-label="Solana Pay QR Code"><rect width="${total}" height="${total}" rx="2" fill="#ffffff"/><path d="${paths.join('')}" fill="#090d16"/></svg>`;
    }
  };
})(window);
