import { yieldTurn } from "safe-bash-contracts/yield";

export interface JpegtranLimits {
  readonly maxInputBytes: number;
  readonly maxCoefficientBytes: number;
  readonly maxBlocks: number;
  readonly maxOutputBytes: number;
}
const zigzag = [0,1,8,16,9,2,3,10,17,24,32,25,18,11,4,5,12,19,26,33,40,48,41,34,27,20,13,6,7,14,21,28,35,42,49,56,57,50,43,36,29,22,15,23,30,37,44,51,58,59,52,45,38,31,39,46,53,60,61,54,47,55,62,63];
interface Component { id: number; h: number; v: number; q: number; dc: number; ac: number; pred: number; cols: number; blocks: Int16Array; levels: Int8Array }
interface Huffman { counts: Uint8Array; symbols: Uint8Array }
function invalid(): never { throw new Error("Malformed or unsupported JPEG (8-bit Huffman baseline or progressive JPEG required)"); }

/** Entropy coefficients only. No IDCT, pixels, resampling or quantization. */
export async function transformJpeg(bytes: Uint8Array, transform: "90" | "180" | "horizontal", perfect: boolean, copy: "all" | "none", limits: JpegtranLimits, signal: AbortSignal, checkBudget?: () => void): Promise<Uint8Array> {
  const transpose = transform === "90", horizontal = transform === "horizontal";
  const check = () => { signal.throwIfAborted(); checkBudget?.(); };
  check();
  if (bytes.length > limits.maxInputBytes) throw new Error("maxInputBytes limit exceeded");
  let pos = 0;
  const byte = () => { if (pos >= bytes.length) invalid(); return bytes[pos++]!; };
  const word = () => byte() * 256 + byte();
  if (word() !== 0xffd8) invalid();
  const metadata: Uint8Array[] = [];
  const quant = new Map<number, Uint16Array>();
  const tables = new Map<number, Huffman>();
  const components: Component[] = [];
  let width = 0, height = 0, maxH = 0, maxV = 0, restart = 0;
  let mcusX = 0, mcusY = 0, frameSeen = false, markers = 0, progressive = false, scans = 0;
  let bits = 0, buffer = 0;
  const bit = () => {
    if (!bits) { buffer = byte(); if (buffer === 255 && byte() !== 0) invalid(); bits = 8; }
    return buffer >>> --bits & 1;
  };
  const symbol = (id: number) => {
    const t = tables.get(id); if (!t) invalid(); let code = 0, first = 0, offset = 0;
    for (let i = 0; i < 16; i++) {
      code = code * 2 + bit(); const count = t.counts[i]!;
      if (code >= first && code < first + count) return t.symbols[offset + code - first]!;
      first = (first + count) * 2; offset += count;
    }
    return invalid();
  };
  const receive = (n: number) => { let value = 0; for (let i = 0; i < n; i++) value = value * 2 + bit(); return n && value < 2 ** (n - 1) ? value - (2 ** n - 1) : value; };
  const align = () => { if (bits && (buffer & ((1 << bits) - 1)) !== (1 << bits) - 1) invalid(); bits = 0; };

  while (true) {
    check();
    if (++markers % 64 === 0) await yieldTurn(signal);
    if (byte() !== 255) invalid();
    let marker = byte();
    while (marker === 255) marker = byte();
    if (marker === 0xd9) {
      if (!scans || components.some(c => c.levels[0] === -1) || pos !== bytes.length) invalid();
      break;
    }
    const length = word();
    if (length < 2 || pos + length - 2 > bytes.length) invalid();
    const end = pos + length - 2;
    const payload = bytes.subarray(pos, end);
    if (marker >= 0xe0 && marker <= 0xef || marker === 0xfe) {
      if (copy === "all") metadata.push(bytes.subarray(pos - 4, end));
      else if (marker === 0xe0 && payload.length >= 14 && payload[0] === 74 && payload[1] === 70 && payload[2] === 73 && payload[3] === 70 && payload[4] === 0) {
        // JFIF selects YCbCr even with RGB component IDs. Strip density and thumbnail.
        metadata.push(Uint8Array.from([255, 0xe0, 0, 16, 74, 70, 73, 70, 0, 1, 1, 0, 0, 1, 0, 1, 0, 0]));
      } else if (marker === 0xee && payload.length >= 12 && payload[0] === 65 && payload[1] === 100 && payload[2] === 111 && payload[3] === 98 && payload[4] === 101) {
        // Adobe APP14 defines RGB/CMYK/YCCK interpretation; retain only its header.
        metadata.push(Uint8Array.from([255, 0xee, 0, 14, ...payload.subarray(0, 12)]));
      }
      pos = end;
    } else if (marker === 0xdb) {
      while (pos < end) {
        const info = byte(), precision = info >>> 4, id = info & 15;
        if (precision > 1 || id > 3 || pos + 64 * (precision + 1) > end) invalid();
        const values = new Uint16Array(64);
        for (let k = 0; k < 64; k++) { const value = precision ? word() : byte(); if (!value) invalid(); values[zigzag[k]!] = value; }
        // A component's coefficients belong to the DQT selected by its first scan.
        if (components.some(c => c.q === id && c.levels[0] !== -1) && values.some((value, k) => value !== quant.get(id)?.[k])) invalid();
        quant.set(id, values);
      }
    } else if (marker === 0xc4) {
      while (pos < end) {
        const id = byte();
        if (![0,1,2,3,16,17,18,19].includes(id) || pos + 16 > end) invalid();
        const counts = bytes.slice(pos, pos + 16); pos += 16;
        let total = 0, available = 1;
        for (const n of counts) { available = available * 2 - n; total += n; if (available <= 0) invalid(); }
        if (!total || total > 256 || pos + total > end) invalid();
        const symbols = bytes.slice(pos, pos + total); pos += total;
        if (new Set(symbols).size !== symbols.length) invalid();
        for (const symbol of symbols) {
          if (id < 16 ? symbol > 11 : (symbol & 15) > 10) invalid();
        }
        tables.set(id, { counts, symbols });
      }
    } else if (marker === 0xc0 || marker === 0xc2) {
      if (frameSeen || payload.length < 9 || byte() !== 8) invalid();
      frameSeen = true; progressive = marker === 0xc2; height = word(); width = word(); const n = byte();
      if (!width || !height || n < 1 || n > 4 || length !== 8 + 3 * n) invalid();
      for (let i = 0; i < n; i++) {
        const id = byte(), hv = byte(), q = byte(), h = hv >>> 4, v = hv & 15;
        if (!h || h > 4 || !v || v > 4 || q > 3 || components.some(c => c.id === id)) invalid();
        components.push({id, h, v, q, dc: 0, ac: 0, pred: 0, cols: 0, blocks: new Int16Array(0), levels: new Int8Array(64).fill(-1)});
        maxH = Math.max(maxH, h); maxV = Math.max(maxV, v);
      }
      // Grayscale scans use one block per MCU regardless of declared SOF factors.
      // Native jpegtran normalizes these factors to 1x1 for geometry and output.
      if (n === 1) components[0]!.h = components[0]!.v = maxH = maxV = 1;
      if (components.reduce((n,c) => n + c.h * c.v, 0) > 10) invalid();
      if (!horizontal && perfect && height % (maxV * 8)) throw new Error("Transformation is not perfect: incomplete bottom MCU edge");
      if (!transpose && perfect && width % (maxH * 8)) throw new Error("Transformation is not perfect: incomplete right MCU edge");
      if (!transpose && width < maxH * 8) throw new Error("No complete MCU columns remain after trimming");
      if (!transpose && !horizontal && height < maxV * 8) throw new Error("No complete MCU rows remain after trimming");
      mcusX = Math.ceil(width / (maxH * 8)); mcusY = Math.ceil(height / (maxV * 8));
      const blocks = mcusX * mcusY * components.reduce((n,c) => n + c.h * c.v, 0);
      if (blocks > limits.maxBlocks) throw new Error("maxBlocks limit exceeded");
      if (blocks * 128 > limits.maxCoefficientBytes) throw new Error("maxCoefficientBytes limit exceeded");
      check();
      for (const c of components) { c.cols = mcusX * c.h; c.blocks = new Int16Array(c.cols * mcusY * c.v * 64); }
    } else if (marker === 0xdd) {
      if (length !== 4) invalid(); restart = word();
    } else if (marker === 0xda) {
      if (!frameSeen) invalid();
      const count = byte();
      if (!count || count > components.length || length !== 6 + 2 * count) invalid();
      const ordered: Component[] = [];
      for (let i = 0; i < count; i++) {
        const id = byte(), selectors = byte(), c = components.find(c => c.id === id);
        if (!c || ordered.includes(c) || selectors >>> 4 > 3 || (selectors & 15) > 3 || !quant.has(c.q)) invalid();
        c.dc = selectors >>> 4; c.ac = 16 + (selectors & 15); c.pred = 0;
        ordered.push(c);
      }
      const first = byte(), last = byte(), approximation = byte(), high = approximation >>> 4, low = approximation & 15;
      if (pos !== end || first > last || last > 63) invalid();
      if (progressive ? (first === 0 ? last !== 0 : count !== 1) || low > 13 || high !== 0 && high !== low + 1
        : first !== 0 || last !== 63 || approximation !== 0) invalid();
      for (const c of ordered) {
        if (first && c.levels[0] === -1) invalid();
        for (let k = first; k <= last; k++) {
          if (c.levels[k] !== (high ? high : -1)) invalid();
          c.levels[k] = low;
        }
      }
      scans++;
      // Interleaved scans include padded MCU blocks. Single-component scans visit
      // only the component's visible blocks, even when its sampling factors exceed 1.
      const single = ordered.length === 1, component = ordered[0]!;
      const cols = single ? Math.ceil(width * component.h / (maxH * 8)) : mcusX;
      const rows = single ? Math.ceil(height * component.v / (maxV * 8)) : mcusY;
      let eobRun = 0;
      const refine = (c: Component, index: number) => {
        const value = c.blocks[index]!, step = 1 << low;
        if (bit() && !(Math.abs(value) & step)) {
          const refined = value + (value < 0 ? -step : step);
          if (Math.abs(refined) > 1023) invalid();
          c.blocks[index] = refined;
        }
      };
      for (let mcu = 0; mcu < cols * rows; mcu++) {
        if (mcu % 64 === 0) { check(); await yieldTurn(signal); }
        if (restart && mcu && mcu % restart === 0) {
          if (eobRun) invalid();
          align(); if (byte() !== 255 || byte() !== 0xd0 + ((mcu / restart - 1) & 7)) invalid();
          for (const c of ordered) c.pred = 0;
        }
        for (const c of ordered) for (let y = 0; y < (single ? 1 : c.v); y++) for (let x = 0; x < (single ? 1 : c.h); x++) {
          const base = ((Math.floor(mcu / cols) * (single ? 1 : c.v) + y) * c.cols + (mcu % cols) * (single ? 1 : c.h) + x) * 64;
          if (first === 0) {
            if (high) {
              const dc = c.blocks[base]! | bit() << low;
              if (dc < -2048 || dc > 2047) invalid();
              c.blocks[base] = dc;
            }
            else {
              c.pred += receive(symbol(c.dc));
              const dc = c.pred * 2 ** low;
              if (dc < -2048 || dc > 2047) invalid();
              c.blocks[base] = dc;
            }
          }
          let k = Math.max(1, first);
          if (!high) {
            if (eobRun) eobRun--;
            else while (k <= last) {
              const s = symbol(c.ac), size = s & 15, run = s >>> 4;
              if (!size) {
                if (run === 15) { k += 16; if (k > last + 1) invalid(); }
                else {
                  if (!progressive && run) invalid();
                  eobRun = (1 << run) - 1;
                  for (let i = run - 1; i >= 0; i--) eobRun += bit() << i;
                  break;
                }
              } else {
                k += run; if (k > last) invalid();
                const value = receive(size) * 2 ** low;
                if (Math.abs(value) > 1023) invalid();
                c.blocks[base + zigzag[k++]!] = value;
              }
            }
          } else if (first) {
            if (!eobRun) while (k <= last) {
              const s = symbol(c.ac), size = s & 15;
              let run = s >>> 4, value = 0;
              if (size) { if (size !== 1) invalid(); value = bit() ? 1 << low : -(1 << low); if (Math.abs(value) > 1023) invalid(); }
              else if (run !== 15) {
                eobRun = 1 << run;
                for (let i = run - 1; i >= 0; i--) eobRun += bit() << i;
                break;
              } else run = 16;
              while (k <= last) {
                const index = base + zigzag[k]!;
                if (c.blocks[index]) refine(c, index);
                else if (run) run--;
                else { c.blocks[index] = value; k++; value = 0; break; }
                k++;
                if (!run && !value) break;
              }
              if (run || value) invalid();
            }
            if (eobRun) {
              for (; k <= last; k++) { const index = base + zigzag[k]!; if (c.blocks[index]) refine(c, index); }
              eobRun--;
            }
          }
        }
      }
      if (eobRun) invalid();
      align();
      continue;
    } else invalid();
    if (pos !== end) invalid();
  }
  check();
  // Chunked output avoids allocating the configured maximum up front.
  const chunks: Uint8Array[] = []; let chunk = new Uint8Array(Math.min(16384, limits.maxOutputBytes)), used = 0, total = 0;
  const put = (n: number) => {
    if (total >= limits.maxOutputBytes) throw new Error("maxOutputBytes limit exceeded");
    if (used === chunk.length) { chunks.push(chunk); chunk = new Uint8Array(Math.min(16384, limits.maxOutputBytes - total)); used = 0; }
    chunk[used++] = n; total++;
  };
  const putWord = (n: number) => { put(n >>> 8); put(n & 255); };
  const segment = (marker: number, payload: readonly number[] | Uint8Array) => { put(255); put(marker); putWord(payload.length + 2); for (const b of payload) put(b); };
  put(255); put(0xd8);
  for (const segment of metadata) { check(); for (const b of segment) put(b); }
  for (const [id, values] of quant) {
    const precision = values.some(v => v > 255) ? 1 : 0, payload = [id | precision << 4];
    for (const index of zigzag) { const value = values[transpose ? (index % 8) * 8 + Math.floor(index / 8) : index]!; if (precision) payload.push(value >>> 8); payload.push(value & 255); }
    segment(0xdb, payload);
  }
  const trimmedHeight = Math.floor(height / (maxV * 8)) * maxV * 8;
  // Like jpegtran, retain a lone partial MCU row and transpose it without mirroring.
  const mirror = !transpose || trimmedHeight !== 0;
  const outWidth = transpose ? trimmedHeight || height : Math.floor(width / (maxH * 8)) * maxH * 8;
  const outHeight = transpose ? width : horizontal ? height : trimmedHeight;
  const frame = [8, outHeight >>> 8, outHeight & 255, outWidth >>> 8, outWidth & 255, components.length];
  for (const c of components) frame.push(c.id, transpose ? c.v << 4 | c.h : c.h << 4 | c.v, c.q);
  segment(0xc0, frame);
  // Complete, deliberately non-optimized Huffman tables admit every baseline symbol
  // that transposition can introduce, even when the input tables were optimized.
  const dcCounts = new Array<number>(16).fill(0); dcCounts[3] = 12;
  const acSymbols = [0, 240]; for (let run = 0; run < 16; run++) for (let size = 1; size <= 10; size++) acSymbols.push(run << 4 | size);
  const acCounts = new Array<number>(16).fill(0); acCounts[7] = acSymbols.length;
  segment(0xc4, [0, ...dcCounts, ...Array.from({length: 12}, (_,i) => i), 16, ...acCounts, ...acSymbols]);
  segment(0xda, [components.length, ...components.flatMap(c => [c.id, 0]), 0, 63, 0]);
  let outBits = 0, outBuffer = 0;
  const writeBits = (value: number, count: number) => {
    for (let i = count - 1; i >= 0; i--) {
      outBuffer = outBuffer * 2 + (value >>> i & 1);
      if (++outBits === 8) { put(outBuffer); if (outBuffer === 255) put(0); outBits = outBuffer = 0; }
    }
  };
  const magnitude = (value: number) => value === 0 ? 0 : Math.floor(Math.log2(Math.abs(value))) + 1;
  const amplitude = (value: number, n: number) => writeBits(value < 0 ? value + 2 ** n - 1 : value, n);
  const acCodes = new Map(acSymbols.map((s,i) => [s,i]));
  const ac = (s: number) => writeBits(acCodes.get(s)!, 8);
  for (const c of components) c.pred = 0;
  const outMcusX = Math.ceil(outWidth / ((transpose ? maxV : maxH) * 8));
  const outMcusY = Math.ceil(outHeight / ((transpose ? maxH : maxV) * 8));
  for (let my = 0; my < outMcusY; my++) for (let mx = 0; mx < outMcusX; mx++) {
    if ((my * outMcusX + mx) % 64 === 0) { check(); await yieldTurn(signal); }
    for (const c of components) for (let y = 0; y < (transpose ? c.h : c.v); y++) for (let x = 0; x < (transpose ? c.v : c.h); x++) {
      const srcX = transpose ? my * c.h + y : outMcusX * c.h - 1 - (mx * c.h + x);
      const srcY = transpose ? (mirror ? outMcusX * c.v - 1 - (mx * c.v + x) : mx * c.v + x) : horizontal ? my * c.v + y : outMcusY * c.v - 1 - (my * c.v + y);
      const base = (srcY * c.cols + srcX) * 64;
      const dc = c.blocks[base]!, diff = dc - c.pred, size = magnitude(diff); c.pred = dc;
      if (size > 11) invalid(); writeBits(size, 4); amplitude(diff, size);
      let run = 0;
      for (let k = 1; k < 64; k++) {
        const index = zigzag[k]!, u = index % 8, v = Math.floor(index / 8);
        const value = c.blocks[base + (transpose ? u * 8 + v : index)]! * (mirror && (transform === "180" ? u + v : u) % 2 ? -1 : 1);
        if (!value) { run++; continue; }
        while (run >= 16) { ac(240); run -= 16; }
        const n = magnitude(value); ac(run << 4 | n); amplitude(value, n); run = 0;
      }
      if (run) ac(0);
    }
  }
  if (outBits) writeBits((1 << (8 - outBits)) - 1, 8 - outBits);
  put(255); put(0xd9); check();
  const result = new Uint8Array(total); let offset = 0;
  for (const full of chunks) { result.set(full, offset); offset += full.length; }
  result.set(chunk.subarray(0, used), offset);
  return result;
}
