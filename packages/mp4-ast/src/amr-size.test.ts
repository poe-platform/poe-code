import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { amrAst } from "./containers/amr.js";
import { mp4Ast } from "./mp4.js";

for (const band of ["nb", "wb"]) {
  for (const container of ["amr", "3gp"]) {
    const input = readFileSync(new URL(`./fixtures/amr-copy-${band}.${container}`, import.meta.url));
    for (const seekable of [undefined, true, false]) {
      it(`reports AMR-${band} ${container} size with seekable=${seekable}`, () => {
        const probe = (container === "amr" ? amrAst() : mp4Ast()).probe(input, {
          seekable,
          ...(container === "amr" ? { limits: { maxMemoryBytes: (band === "nb" ? 7 : 6) * 128 } } : {})
        });
        if (container === "amr" && seekable === false) {
          assert.equal(Object.hasOwn(probe.format, "size"), false);
        } else {
          assert.equal(probe.format.size, String(input.length));
        }
      });
    }
  }
}
