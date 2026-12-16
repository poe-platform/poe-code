import assert from "node:assert/strict";
import { test } from "node:test";
import { createBoundedRegexProvider } from "./execution/bounded-provider.js";
import { RegexExecutor } from "./execution/portable.js";
import type { GrepDescriptor } from "./execution/protocol.js";

const descriptor: GrepDescriptor = {
  kind: "grep", patterns: [Buffer.from("a[0-9]|é").toString("latin1")], fixed: false, extended: true,
  insensitive: false, whole: false, word: false,
};

for (const hex of ["006131", "ff6131", "c3a928", "f09f98806131", "e26131"]) {
  test(`bounded grep searches binary and Unicode subjects at byte offsets: ${hex}`, async t => {
    const executor = new RegexExecutor(createBoundedRegexProvider());
    t.after(() => executor.dispose());
    const session = executor.open(new AbortController().signal);
    t.after(() => session.close());
    const bytes = Buffer.from(hex, "hex");
    const start = hex === "c3a928" ? 0 : hex === "f09f98806131" ? 4 : 1;
    assert.deepEqual(await session.run(descriptor, [{ bytes, all: true, terminated: true }]), [[{ start, end: start + 2 }]]);
  });
}

test("binary grep subjects retain input limits", async t => {
  const executor = new RegexExecutor(createBoundedRegexProvider({ maxInputBytes: 2 }));
  t.after(() => executor.dispose());
  const session = executor.open(new AbortController().signal);
  t.after(() => session.close());
  await assert.rejects(session.run(descriptor, [{ bytes: Uint8Array.of(0, 97, 49), all: false, terminated: true }]), /limit/);
});
