import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { test } from "node:test";

test("synchronous date batch byte accounting grows linearly", async () => {
  const counterUrl = "data:text/javascript," + encodeURIComponent(`
    export const lengths = [];
    export function utf8ByteLength(value) {
      lengths.push(value.length);
      return Buffer.byteLength(value);
    }
  `);
  const { lengths }: { lengths: number[] } = await import(counterUrl);
  const hooks = registerHooks({
    resolve(specifier, context, nextResolve) {
      if (specifier === "safe-bash-byte-engine" && context.parentURL === new URL("./date.ts", import.meta.url).href) {
        return { url: counterUrl, shortCircuit: true };
      }
      return nextResolve(specifier, context);
    },
  });
  try {
    const { evalSyncDate } = await import("./date.js");
    for (const literal of ["x", "é🙂"]) {
      const args = ["-f", "-", "+" + literal];
      const argumentCharacters = args.reduce((sum, value) => sum + value.length, 0);
      for (const count of [16, 32]) {
        lengths.length = 0;
        const input = new TextEncoder().encode("@0\n".repeat(count));
        assert.equal(evalSyncDate(args, undefined, undefined, undefined, undefined, input), (literal + "\n").repeat(count));
        assert.equal(lengths.reduce((sum, length) => sum + length, 0),
          argumentCharacters + count * (2 + literal.length + 1));
      }
    }
  } finally {
    hooks.deregister();
  }
});
