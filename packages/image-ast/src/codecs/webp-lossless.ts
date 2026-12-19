/** Bounded VP8L tokenization: 512 pixels of scratch, at most 64 candidate
 * probes per token, and at most 512 comparisons per probe. The same passes
 * count and emit tokens, so retained output needs no image-sized scratch. */
export function losslessTokens(width: number, effort: number, exact: boolean) {
  if (!Number.isInteger(effort) || effort < 0 || effort > 6)
    throw new RangeError("WebP effort must be an integer from 0 to 6");
  const pixels = new Uint32Array(512), heads = new Int32Array(512), links = new Int32Array(512);
  let position = 0, left = 0xff000000, aboveFirst = 0xff000000;
  return function* (data: Uint8Array): Generator<readonly [number, number, number, number]> {
    if (data.length % 4 || data.length > 2044) throw new RangeError("Invalid WebP pixel chunk");
    const count = data.length / 4;
    for (let i = 0; i < count; i++, position++) {
      const at = i * 4, alpha = data[at + 3]!;
      const clear = !exact && alpha === 0;
      const pixel = ((alpha << 24) | ((clear ? 0 : data[at]!) << 16) |
        ((clear ? 0 : data[at + 1]!) << 8) | (clear ? 0 : data[at + 2]!)) >>> 0;
      const first = position % width === 0, prediction = first ? aboveFirst : left;
      let residual = 0;
      for (let shift = 0; shift < 32; shift += 8)
        residual |= (((pixel >>> shift) - (prediction >>> shift)) & 255) << shift;
      pixels[i] = effort === 0 ? pixel : residual >>> 0;
      if (first) aboveFirst = pixel;
      left = pixel;
    }
    heads.fill(-1);
    for (let i = 0; i < count; i++) {
      const hash = Math.imul(pixels[i]! ^ (pixels[i]! >>> 16), 0x1e35a7bd) >>> 23;
      links[i] = heads[hash]!;
      heads[hash] = i;
    }
    for (let i = 0; i < count;) {
      let best = 1, distance = 0, candidate = links[i]!, probes = 1 << effort;
      while (candidate >= 0 && probes-- > 0) {
        let length = 0;
        while (i + length < count && pixels[candidate + length] === pixels[i + length]) length++;
        if (length > best) { best = length; distance = i - candidate; }
        if (i + best === count) break;
        candidate = links[candidate]!;
      }
      if (best >= 3) {
        // Codes above 120 denote a linear distance, independent of image width.
        yield [256 + prefix(best)[0], best, distance + 120, 0];
        i += best;
      } else {
        const pixel = pixels[i++]!;
        yield [(pixel >>> 8) & 255, (pixel >>> 16) & 255, pixel & 255, pixel >>> 24];
      }
    }
  };
}

function prefix(value: number): readonly [number, number, number] {
  if (value <= 4) return [value - 1, 0, 0];
  const bits = 31 - Math.clz32(value - 1) - 1;
  const code = bits * 2 + ((value - 1) >>> bits & 1) + 2;
  return [code, bits, (value - 1) & ((1 << bits) - 1)];
}

function reverse(value: number, bits: number): number {
  let result = 0;
  for (let i = 0; i < bits; i++) { result = (result << 1) | (value & 1); value >>>= 1; }
  return result;
}

type Tree = { lengths: Uint8Array; codes: Uint16Array; single: number | undefined };
function tree(frequencies: Uint32Array): Tree {
  const lengths = new Uint8Array(frequencies.length), codes = new Uint16Array(frequencies.length);
  const symbols = Array.from(frequencies.keys()).filter(i => frequencies[i]);
  if (symbols.length === 0) symbols.push(0);
  if (symbols.length === 1 && symbols[0]! < 256) return { lengths, codes, single: symbols[0]! };
  if (symbols.length === 1) symbols.push(0);
  type Node = { weight: number; symbol?: number; children?: readonly [Node, Node] };
  const nodes: Node[] = symbols.map(symbol => ({ weight: frequencies[symbol]!, symbol }));
  while (nodes.length > 1) {
    nodes.sort((a, b) => a.weight - b.weight);
    const a = nodes.shift()!, b = nodes.shift()!;
    nodes.push({ weight: a.weight + b.weight, children: [a, b] });
  }
  const visit = (node: Node, depth: number): void => {
    if (node.children) { visit(node.children[0], depth + 1); visit(node.children[1], depth + 1); }
    else lengths[node.symbol!] = depth;
  };
  visit(nodes[0]!, 0);
  // VP8L caps codes at 15 bits. A balanced complete tree is a bounded fallback.
  if (lengths.some(length => length > 15)) {
    symbols.sort((a, b) => frequencies[b]! - frequencies[a]!);
    const bits = Math.ceil(Math.log2(symbols.length)), short = (1 << bits) - symbols.length;
    symbols.forEach((symbol, i) => { lengths[symbol] = i < short ? bits - 1 : bits; });
  }
  const counts = new Uint16Array(16), next = new Uint16Array(16);
  for (const length of lengths) if (length) counts[length] = counts[length]! + 1;
  for (let i = 1; i < 16; i++) next[i] = (next[i - 1]! + counts[i - 1]!) << 1;
  lengths.forEach((length, symbol) => { if (length) { codes[symbol] = reverse(next[length]!, length); next[length] = next[length]! + 1; } });
  return { lengths, codes, single: undefined };
}

type Write = (value: number, bits: number) => void;
function writeTree(tree: Tree, write: Write): void {
  if (tree.single !== undefined) {
    write(1, 1); write(0, 1); write(tree.single > 1 ? 1 : 0, 1);
    write(tree.single, tree.single > 1 ? 8 : 1);
    return;
  }
  write(0, 1); write(15, 4);
  // Complete code-length tree: symbols 0..12 take four bits, 13..18 five.
  for (const symbol of [17, 18, 0, 1, 2, 3, 4, 5, 16, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15])
    write(symbol < 13 ? 4 : 5, 3);
  write(0, 1);
  for (let at = 0; at < tree.lengths.length;) {
    const length = tree.lengths[at]!;
    let run = 1;
    if (length === 0) while (run < 138 && tree.lengths[at + run] === 0) run++;
    const symbol = run >= 11 ? 18 : run >= 3 ? 17 : length;
    write(reverse(symbol < 13 ? symbol : symbol + 13, symbol < 13 ? 4 : 5), symbol < 13 ? 4 : 5);
    if (run >= 3) { write(run - (run >= 11 ? 11 : 3), run >= 11 ? 7 : 3); at += run; }
    else at++;
  }
}

export function losslessAnalysis(width: number, effort: number, exact: boolean) {
  const tokenize = losslessTokens(width, effort, exact);
  const frequencies = [280, 256, 256, 256, 40].map(size => new Uint32Array(size));
  let extraBits = 0;
  return {
    pixels(data: Uint8Array) {
      for (const [green, red, blue, alpha] of tokenize(data)) {
        frequencies[0]![green] = frequencies[0]![green]! + 1;
        if (green < 256) {
          frequencies[1]![red] = frequencies[1]![red]! + 1; frequencies[2]![blue] = frequencies[2]![blue]! + 1; frequencies[3]![alpha] = frequencies[3]![alpha]! + 1;
        } else {
          const distance = prefix(blue);
          frequencies[4]![distance[0]] = frequencies[4]![distance[0]]! + 1;
          extraBits += prefix(red)[1] + distance[1];
        }
      }
    },
    finish() {
      const trees = frequencies.map(tree);
      const header = (write: Write) => {
        if (effort > 0) {
          write(1, 1); write(0, 2); write(5, 3); // predictor, 128-pixel blocks
          write(0, 1); // predictor map has no color cache or meta-prefix
          for (const single of [1, 0, 0, 255, 0])
            writeTree({ single, codes: new Uint16Array(), lengths: new Uint8Array() }, write);
          // All predictor-map pixels use the single mode-1 symbol (zero bits).
        }
        write(0, 3); // no more transforms, color cache, or meta-prefix
        for (const tree of trees) writeTree(tree, write);
      };
      let bits = 40 + extraBits;
      header((_, count) => { bits += count; });
      frequencies.forEach((counts, i) => counts.forEach((count, symbol) => { bits += count * trees[i]!.lengths[symbol]!; }));
      return {
        length: Math.ceil(bits / 8), header,
        tokens(data: Uint8Array, tokenize: ReturnType<typeof losslessTokens>, write: Write) {
          const symbol = (index: number, value: number) => write(trees[index]!.codes[value]!, trees[index]!.lengths[value]!);
          for (const [green, red, blue, alpha] of tokenize(data)) {
            symbol(0, green);
            if (green < 256) { symbol(1, red); symbol(2, blue); symbol(3, alpha); }
            else {
              const length = prefix(red), distance = prefix(blue);
              write(length[2], length[1]); symbol(4, distance[0]); write(distance[2], distance[1]);
            }
          }
        }
      };
    }
  };
}
