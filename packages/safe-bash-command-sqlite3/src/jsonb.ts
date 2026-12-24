import {canonicalizeJson} from "./json.js";

function malformed(): never { throw new SyntaxError("stepping, malformed JSON"); }

// Header lengths and payload sizes are checked against the enclosing node before
// reading children. Never allocate from an untrusted, declared payload size.
function header(bytes: Uint8Array, start: number, limit: number): [number, number, number] {
  if (start >= limit) return malformed();
  const type = bytes[start]! & 15;
  const sizeCode = bytes[start]! >> 4;
  let offset = start + 1;
  let size = sizeCode;
  if (type > 12) return malformed();
  if (sizeCode > 11) {
    const width = 2 ** (sizeCode - 12);
    if (offset + width > limit) return malformed();
    size = 0;
    for (let i = 0; i < width; i++) size = size * 256 + bytes[offset++]!;
  }
  if (size > limit - offset || type <= 2 && size !== 0) return malformed();
  return [type, offset, offset + size];
}

export function isJsonb(bytes: Uint8Array): boolean {
  try { return header(bytes, 0, bytes.length)[2] === bytes.length; }
  catch { return false; }
}

export function decodeJsonb(bytes: Uint8Array): string {
  const parts: string[] = [];
  const decoder = new TextDecoder("utf-8", {fatal: true});
  const node = (start: number, limit: number, depth: number, key = false): number => {
    if (depth > 1000) return malformed();
    const [type, offset, end] = header(bytes, start, limit);
    if (key && (type < 7 || type > 10)) return malformed();
    if (type >= 11) {
      parts.push(type === 11 ? "[" : "{");
      let cursor = offset;
      let count = 0;
      while (cursor < end) {
        if (count) parts.push(type === 12 && count % 2 ? ":" : ",");
        cursor = node(cursor, end, depth + 1, type === 12 && count % 2 === 0);
        count++;
      }
      if (type === 12 && count % 2) return malformed();
      parts.push(type === 11 ? "]" : "}");
    } else if (type <= 2) {
      if (offset !== start + 1) return malformed();
      parts.push(["null", "true", "false"][type]!);
    } else {
      let text: string;
      try { text = decoder.decode(bytes.subarray(offset, end)); }
      catch { return malformed(); }
      if (type <= 6) {
        if (!text[0] || !"-.0123456789".includes(text[0])) return malformed();
        const number = canonicalizeJson(text);
        const first = number[0];
        if (!first || !"-0123456789".includes(first)) return malformed();
        if (type === 3 && [...text].some((c, i) => !(i === 0 && c === "-") && !"0123456789".includes(c))) return malformed();
        if (type === 4 && !text.startsWith("0x") && !text.startsWith("0X") && !text.startsWith("-0x") && !text.startsWith("-0X")) return malformed();
        if ((type === 5 || type === 6) && ![...text].some(c => ".eE".includes(c))) return malformed();
        if ((type === 3 || type === 5) && number !== text) return malformed();
        parts.push(number);
      } else if (type === 10) parts.push(JSON.stringify(text));
      else if (type === 9) {
        // JSON5 strings may contain unescaped double quotes; escape only those
        // before passing the original escapes to the existing JSON5 parser.
        let quoted = '"';
        for (let i = 0; i < text.length; i++) {
          const char = text[i]!;
          if (char === "\\") quoted += char + (text[++i] ?? "");
          else {
            if (char.charCodeAt(0) < 32) return malformed();
            quoted += char === '"' ? '\\"' : char;
          }
        }
        parts.push(canonicalizeJson(quoted + '"'));
      } else {
        if (type === 7 && text.includes("\\")) return malformed();
        const quoted = '"' + text + '"';
        try { JSON.parse(quoted); } catch { return malformed(); }
        parts.push(quoted);
      }
    }
    return end;
  };
  if (node(0, bytes.length, 0) !== bytes.length) return malformed();
  return parts.join("");
}

// Measure a flat preorder list, then write once. Nested documents never copy
// their children's payloads, and each returned blob owns its exact allocation.
export function encodeJsonb(json: string, maxBytes: number): Uint8Array {
  const bytes = new TextEncoder().encode(json);
  const nodes: {type: number; start: number; end: number; size: number}[] = [];
  const stack: number[] = [];
  const headerSize = (size: number): number => size <= 11 ? 1 : size <= 255 ? 2 : size <= 65535 ? 3 : 5;
  const finish = (index: number): void => {
    const node = nodes[index]!;
    const size = headerSize(node.size) + node.size;
    if (size > maxBytes || size > 0xffffffff) throw new RangeError("maxOutputBytes limit exceeded");
    if (stack.length) nodes[stack.at(-1)!]!.size += size;
  };
  for (let i = 0; i < bytes.length;) {
    const char = bytes[i++]!;
    if (char === 44 || char === 58) continue;
    if (char === 93 || char === 125) { finish(stack.pop()!); continue; }
    const index = nodes.length;
    const node = {type: 0, start: i, end: i, size: 0};
    nodes.push(node);
    if (char === 91 || char === 123) {
      node.type = char === 91 ? 11 : 12;
      stack.push(index);
      continue;
    }
    if (char === 34) {
      node.type = 7;
      while (bytes[i] !== 34) {
        if (bytes[i] === 92) { node.type = 8; i++; }
        i++;
      }
      node.end = i++;
    } else {
      node.start = i - 1;
      while (i < bytes.length && ![44, 58, 93, 125].includes(bytes[i]!)) i++;
      node.end = i;
      if (char === 110 || char === 116 || char === 102) {
        node.type = char === 110 ? 0 : char === 116 ? 1 : 2;
        node.end = node.start;
      } else {
        node.type = bytes.subarray(node.start, node.end).some(c => c === 46 || c === 101 || c === 69) ? 5 : 3;
      }
    }
    node.size = node.end - node.start;
    finish(index);
  }
  const root = nodes[0]!;
  const output = new Uint8Array(headerSize(root.size) + root.size);
  let offset = 0;
  for (const node of nodes) {
    const width = headerSize(node.size) - 1;
    output[offset++] = node.type | (width === 0 ? node.size : width === 1 ? 12 : width === 2 ? 13 : 14) << 4;
    for (let i = width - 1; i >= 0; i--) output[offset++] = Math.floor(node.size / 256 ** i) & 255;
    if (node.type < 11) { output.set(bytes.subarray(node.start, node.end), offset); offset += node.size; }
  }
  return output;
}
