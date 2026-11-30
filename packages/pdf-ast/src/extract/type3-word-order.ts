import type { PdfPlacedGlyph } from '../ast.js';

// Word geometry stays on the driver's storage. The same program serves the
// buffered SDK and the bounded-memory text index.
export type Type3Word = [first: number, end: number, left: number, right: number,
  baseline: number, size: number, used: number, next: number, line: number,
  low: number, high: number, leftmost: number, nextWord: number, top: number, firstLine: number,
  minBaseline: number, maxBaseline: number];
export const TYPE3_WORD_BYTES = 17 * 8;
export type Type3OrderRequest =
  | { kind: 'glyph'; position: number }
  | { kind: 'read'; index: number }
  | { kind: 'write'; index: number; word: Type3Word }
  | { kind: 'emit'; first: number; end: number; lineStart: boolean; wordStart: boolean };
export type Type3OrderReply = { glyph: PdfPlacedGlyph; next: number } | Type3Word | undefined;

/** Poppler's word pool: start at the leftmost word in the first four baseline
 * buckets, then extend through nearby baselines until spacing or overlap stops
 * the line. Explicit spaces end source words even when their advance is zero. */
export function* type3WordOrder(first: number, fixedPitch?: number): Generator<Type3OrderRequest, void, Type3OrderReply> {
  function* read(index: number): Generator<Type3OrderRequest, Type3Word, Type3OrderReply> {
    return (yield { kind: 'read', index }) as Type3Word;
  }
  let count = 0, word: Type3Word | undefined, previous: PdfPlacedGlyph | undefined;
  let prior: PdfPlacedGlyph | undefined, right = 0;
  for (let position = first; position !== -1;) {
    const { glyph, next } = (yield { kind: 'glyph', position }) as { glyph: PdfPlacedGlyph; next: number };
    const x = prior && prior.baselineY === glyph.baselineY ? right + (glyph.matrix[4] - (prior.matrix[4] + prior.advanceWidth)) : glyph.matrix[4];
    right = x + (glyph.type3AdvanceWidth ?? glyph.advanceWidth); prior = glyph;
    const space = glyph.unicode === ' ' || glyph.unicode === '\t';
    const size = glyph.type3FontSize ?? glyph.fontSize;
    const gap = previous ? glyph.matrix[4] - previous.matrix[4] - previous.advanceWidth : 0;
    if (word && (space || Math.abs(glyph.baselineY - word[4]) > 0.5 || gap > size * 0.1 || gap < -size * 0.2)) {
      yield { kind: 'write', index: count++, word }; word = undefined;
    }
    if (!space) {
      word ??= [position, next, x, x, glyph.baselineY, size, 0, -1, -1, -1, -1, -1, -1, -1, -1, 0, 0];
      word[1] = next; word[3] = right;
    }
    previous = space ? undefined : glyph; position = next;
  }
  if (word) yield { kind: 'write', index: count++, word };
  if (!count) return;
  // Bottom-up linked merge sort needs only scalar cursors. Reuse the low-child
  // field until the baseline-sorted list is turned into a balanced search tree.
  for (let i = 0; i < count; i++) {
    const w = yield* read(i); w[9] = i + 1 < count ? i + 1 : -1;
    yield { kind: 'write', index: i, word: w };
  }
  let head = 0;
  for (let width = 1; width < count; width *= 2) {
    let at = head, tail = -1; head = -1;
    while (at !== -1) {
      let a = at, b = at, na = 0;
      for (; na < width && b !== -1; na++) b = (yield* read(b))[9];
      let nb = width;
      while (na || (nb && b !== -1)) {
        const wa = na ? yield* read(a) : undefined;
        const wb = nb && b !== -1 ? yield* read(b) : undefined;
        let chosen: number;
        if (wa && (!wb || wa[4] < wb[4] || (wa[4] === wb[4] && a < b))) {
          chosen = a; a = wa[9]; na--;
        } else { chosen = b; b = wb![9]; nb--; }
        if (tail === -1) head = chosen;
        else { const w = yield* read(tail); w[9] = chosen; yield { kind: 'write', index: tail, word: w }; }
        tail = chosen;
      }
      at = b;
    }
    const w = yield* read(tail); w[9] = -1; yield { kind: 'write', index: tail, word: w };
  }
  type Program<T> = Generator<Type3OrderRequest, T, Type3OrderReply>;
  // Each summary stores an identity, with the original source index breaking
  // exact ties. Start selection and line extension intentionally differ on ties.
  function better(a: number, wa: Type3Word, b: number, wb: Type3Word, slot: number) {
    if (slot >= 13 && wa[4] !== wb[4]) return wa[4] > wb[4];
    if (wa[2] !== wb[2]) return wa[2] < wb[2];
    if (slot === 12 && wa[4] !== wb[4]) return wa[4] > wb[4];
    return a < b;
  }
  function* refresh(index: number, w: Type3Word): Program<void> {
    const low = w[9] === -1 ? undefined : yield* read(w[9]);
    const high = w[10] === -1 ? undefined : yield* read(w[10]);
    // At most nine records, independent of page size; avoid re-reading an
    // identical winner for the four summaries at this node.
    const cache = new Map<number, Type3Word>([[index, w]]);
    for (const slot of [11, 12, 13, 14] as const) {
      let best = slot === 14 ? (w[8] === index ? index : -1) : (!w[6] ? index : -1);
      for (const child of [low, high]) {
        const candidate = child?.[slot] ?? -1;
        if (candidate === -1) continue;
        if (!cache.has(candidate)) cache.set(candidate, yield* read(candidate));
        if (best === -1 || better(candidate, cache.get(candidate)!, best, cache.get(best)!, slot)) best = candidate;
      }
      w[slot] = best;
    }
    w[15] = low ? low[15] : w[4]; w[16] = high ? high[16] : w[4];
    yield { kind: 'write', index, word: w };
  }
  // Static balance bounds updates and baseline-range minima to O(log words).
  // Records remain on backing storage; recursion retains only a logarithmic path.
  let cursor = head;
  function* build(length: number): Program<number> {
    if (!length) return -1;
    const half = Math.floor(length / 2), low = yield* build(half);
    const index = cursor, w = yield* read(index); cursor = w[9];
    w[9] = low; w[10] = yield* build(length - half - 1);
    yield* refresh(index, w); return index;
  }
  const root = yield* build(count);
  function* update(node: number, index: number, value: Type3Word): Program<void> {
    if (node === index) { yield* refresh(index, value); return; }
    const w = yield* read(node);
    yield* update(value[4] < w[4] || (value[4] === w[4] && index < node) ? w[9] : w[10], index, value);
    yield* refresh(node, w);
  }
  function* select(node: number, min: number, max: number, slot: 11 | 12, exclusive = false): Program<number> {
    if (node === -1) return -1;
    const w = yield* read(node);
    if (w[slot] === -1 || w[15] > max || (exclusive ? w[16] <= min : w[16] < min)) return -1;
    if ((exclusive ? w[15] > min : w[15] >= min) && w[16] <= max) return w[slot];
    let best = !w[6] && (exclusive ? w[4] > min : w[4] >= min) && w[4] <= max ? node : -1;
    for (const child of [w[9], w[10]]) {
      const candidate = yield* select(child, min, max, slot, exclusive);
      if (candidate !== -1 && (best === -1 || better(candidate, yield* read(candidate), best, yield* read(best), slot))) best = candidate;
    }
    return best;
  }
  for (let remaining = count; remaining;) {
    const top = (yield* read(root))[13];
    const bucket = Math.floor(-(yield* read(top))[4] / 4);
    const start = yield* select(root, -4 * (bucket + 4), Infinity, 11, true);
    const initial = yield* read(start); let last = start;
    initial[6] = 1; initial[8] = start; remaining--;
    yield* update(root, start, initial);
    while (true) {
      const tail = yield* read(last);
      const best = yield* select(root, initial[4] - initial[5] * 0.5, initial[4] + initial[5] * 0.5, 12);
      if (best === -1) break;
      const w = yield* read(best), gap = w[2] - tail[3];
      // The leftmost eligible word also detects any overlap in the range.
      if (gap < -initial[5] * 0.5 || gap >= (fixedPitch ?? initial[5] * 1.5)) break;
      tail[7] = best; yield { kind: 'write', index: last, word: tail };
      w[6] = 1; remaining--; yield* update(root, best, w); last = best;
    }
  }
  // Line construction can start with a subscript; emit in baseline/left order.
  while (true) {
    const start = (yield* read(root))[14];
    if (start === -1) break;
    let previousRight = 0, lineStart = true;
    const initial = yield* read(start);
    for (let i = start; i !== -1;) {
      const w = yield* read(i);
      yield { kind: 'emit', first: w[0], end: w[1], lineStart, wordStart: lineStart || w[2] - previousRight >= initial[5] * 0.03 };
      previousRight = w[3]; lineStart = false; i = w[7];
    }
    initial[8] = -1; yield* update(root, start, initial);
  }
}
