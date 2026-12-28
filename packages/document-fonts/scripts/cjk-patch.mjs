import assert from "node:assert/strict";
import { inflateSync } from "node:zlib";
import { loadBsdiff } from "bsdiff-wasm";
import bzip from "seek-bzip";

export async function createCjkPatch(blocks, target) {
  let size = 0;
  const groups = Object.entries(blocks).map(([key, [length, encoded]]) => {
    const bytes = inflateSync(Buffer.from(encoded, "base64"));
    assert.equal(bytes.length, length);
    const group = { key: Number(key), bytes, start: size, copies: [] };
    size += length;
    return group;
  });
  const base = Buffer.concat(groups.map(group => group.bytes));
  const tool = await loadBsdiff();
  tool.FS.writeFile("/base", base);
  tool.FS.writeFile("/target", target);
  tool.callMain(["/base", "/target", "/patch"]);
  const patch = Buffer.from(tool.FS.readFile("/patch"));
  assert.equal(patch.subarray(0, 8).toString(), "BSDIFF40");
  const integer = (bytes, offset) => {
    const raw = bytes.readBigUInt64LE(offset);
    const magnitude = Number(raw & 0x7fffffffffffffffn);
    assert.ok(Number.isSafeInteger(magnitude));
    return raw >> 63n ? -magnitude : magnitude;
  };
  assert.equal(integer(patch, 24), target.length);
  const controls = Buffer.from(bzip.decode(patch.subarray(32, 32 + integer(patch, 8))));
  assert.equal(controls.length % 24, 0);
  const literals = [];
  let old = 0, offset = 0;
  const literal = (start, end) => {
    if (start === end) return;
    const previous = literals.at(-1);
    if (previous && previous[0] + previous[1] === start) previous[1] += end - start;
    else literals.push([start, end - start]);
  };
  const copy = (from, to, length) => {
    while (length) {
      const group = groups.findLast(group => group.start <= from);
      assert.ok(group && from < group.start + group.bytes.length);
      const count = Math.min(length, group.start + group.bytes.length - from);
      group.copies.push([to, from - group.start, count]);
      from += count; to += count; length -= count;
    }
  };
  for (let control = 0; control < controls.length; control += 24) {
    const count = integer(controls, control), extra = integer(controls, control + 8);
    let pending = offset, i = 0;
    while (i < count) {
      if (old + i < 0 || old + i >= base.length || base[old + i] !== target[offset + i]) { i++; continue; }
      const start = i;
      while (i < count && base[old + i] === target[offset + i]) i++;
      // A descriptor would cost more than a tiny matching run.
      if (i - start < 16) continue;
      literal(pending, offset + start);
      copy(old + start, offset + start, i - start);
      pending = offset + i;
    }
    literal(pending, offset + count + extra);
    offset += count + extra;
    old += count + integer(controls, control + 16);
  }
  assert.equal(offset, target.length);
  const used = groups.filter(group => group.copies.length);
  const header = Buffer.alloc(12 + used.reduce((size, group) => size + 8 + group.copies.length * 12, 0) + literals.length * 8);
  let cursor = 0;
  const write = value => { header.writeUInt32LE(value, cursor); cursor += 4; };
  write(target.length); write(used.length); write(literals.length);
  // Group copies by source block so decoding never retains the full base font set.
  for (const group of used) {
    write(group.key); write(group.copies.length);
    for (const copy of group.copies) for (const value of copy) write(value);
  }
  for (const literal of literals) for (const value of literal) write(value);
  assert.equal(cursor, header.length);
  return Buffer.concat([header, ...literals.map(([from, length]) => target.subarray(from, from + length))]);
}
