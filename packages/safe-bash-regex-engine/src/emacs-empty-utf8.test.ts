import assert from "node:assert/strict";
import test from "node:test";
import { reverseEmacsSteps } from "./bre-engine.js";
import { exprMatchCeilings } from "./execution/protocol.js";

// GNU tac 9.4 C.UTF-8: empty separators can split a UTF-8 scalar, while
// consuming separators and assertions must start at a character boundary.
for (const text of ["é", "文", "😀"]) {
  for (const pattern of ["a*", "a**", "\\(a*\\)", "\\(a*\\)\\1", ".*", ".", "^a*", "a*$", "\\b", "\\B"]) {
    test(`reverse Emacs ${pattern} on ${text}`, async () => {
      const bytes = new TextEncoder().encode(text);
      const nullable = ["a*", "a**", "\\(a*\\)", "\\(a*\\)\\1", ".*"].includes(pattern);
      const expected = nullable
        ? Array.from({ length: bytes.length }, (_, i) => ({ start: bytes.length - i - 1, end: bytes.length - i - 1 }))
        : pattern === "." ? [{ start: 0, end: bytes.length }]
        : pattern === "^a*" || pattern === "\\b" && text !== "😀" || pattern === "\\B" && text === "😀"
          ? [{ start: 0, end: 0 }] : [];
      const descriptor = { kind: "bre-search" as const, pattern: new TextEncoder().encode(pattern), profile: "utf8-scalar" as const, limits: exprMatchCeilings };
      assert.deepEqual([...reverseEmacsSteps(descriptor, bytes)].filter(Boolean), expected);
      const actual = [];
      for (const event of reverseEmacsSteps(descriptor, {
        byteLength: bytes.length, length: 1,
        *value(index) { yield Promise.resolve(); return index === 0 ? text.codePointAt(0) : undefined; },
        *boundary(index) { yield Promise.resolve(); return index === 0 ? 0 : bytes.length; },
      })) {
        if (event instanceof Promise) await event;
        else if (event) actual.push(event);
      }
      assert.deepEqual(actual, expected);
    });
  }
}
