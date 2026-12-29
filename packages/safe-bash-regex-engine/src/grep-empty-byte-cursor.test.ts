import assert from "node:assert/strict";
import { test } from "node:test";
import { createBoundedRegexProvider } from "./execution/bounded-provider.js";
import { RegexExecutor } from "./execution/portable.js";
import type { GrepDescriptor } from "./execution/protocol.js";

for (const unicode of [false, true]) {
  for (const [extended, pattern] of [[true, "a*"], [true, "a?"], [false, "a\\{0,1\\}"]] as const) {
    test(`grep empty matches retain later bytes: unicode=${unicode}, ${pattern}`, async t => {
      const executor = new RegexExecutor(createBoundedRegexProvider());
      const session = executor.open(new AbortController().signal);
      t.after(async () => { await session.close(); await executor.dispose(); });
      const descriptor: GrepDescriptor = {
        kind: "grep", patterns: [pattern], fixed: false, extended,
        insensitive: false, whole: false, word: false, unicode,
      };
      for (const separator of ["80", "ff", "c2", "e2", "e282", "f0", "f09f98", "c080", "eda080", "f4908080", "00", "78", "c3a9", "e282ac", "f09f9880"]) {
        const bytes = Buffer.from(`61${separator}61616161`, "hex");
        const start = 1 + separator.length / 2;
        const expected = pattern === "a*"
          ? [{ start: 0, end: 1 }, { start, end: start + 4 }]
          : [0, start, start + 1, start + 2, start + 3].map(start => ({ start, end: start + 1 }));
        const [matches] = await session.run(descriptor, [{ bytes, all: true, terminated: true }]);
        assert.deepEqual(matches!.filter(match => match.start !== match.end), expected, separator);
      }
    });
  }

  test(`grep empty-match boundaries respect unicode=${unicode}`, async t => {
    const executor = new RegexExecutor(createBoundedRegexProvider());
    const session = executor.open(new AbortController().signal);
    t.after(async () => { await session.close(); await executor.dispose(); });
    const bytes = Buffer.from("c3a9e282acf09f9880", "hex");
    const positions = unicode ? [0, 2, 5, 9] : Array.from({ length: 10 }, (_, index) => index);
    assert.deepEqual(await session.run({
      kind: "grep", patterns: ["a*"], fixed: false, extended: true,
      insensitive: false, whole: false, word: false, unicode,
    }, [{ bytes, all: true, terminated: true }]), [positions.map(start => ({ start, end: start }))]);
  });
}
