import assert from "node:assert/strict";
import { test } from "node:test";
import { reverseEmacsSteps } from "./bre-engine.js";
import { exprMatchCeilings } from "./execution/protocol.js";

for (const [pattern, text] of [["[,:]", "one:two,three"], ["^a", "a\na\nb"], ["a$", "a\na\nb"], ["\\(ab\\)\\1", "xababYababZ"], ["a*", "baac"], [".", "Aé😀B"]]) {
  test(`reverse regex reads indexed symbols for ${pattern}`, async () => {
    const symbols = Array.from(text!);
    const boundaries = [0];
    for (const symbol of symbols) boundaries.push(boundaries.at(-1)! + new TextEncoder().encode(symbol).length);
    const descriptor = { kind: "bre-search" as const, pattern: new TextEncoder().encode(pattern), profile: "utf8-scalar" as const, limits: exprMatchCeilings };
    const expected = [...reverseEmacsSteps(descriptor, new TextEncoder().encode(text))].filter(Boolean);
    let reads = 0;
    const actual = [];
    for (const event of reverseEmacsSteps(descriptor, {
      byteLength: boundaries.at(-1)!, length: symbols.length,
      *value(index: number) { yield Promise.resolve().then(() => { reads++; }); return symbols[index]?.codePointAt(0); },
      *boundary(index: number) { yield Promise.resolve(); return boundaries[index]!; },
    })) {
      if (event instanceof Promise) await event;
      else if (event) actual.push(event);
    }
    assert.deepEqual(actual, expected);
    assert.ok(reads > 0);
  });
}
