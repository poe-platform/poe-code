import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { PagedStorage } from "@poe-code/safe-fs/storage";
import { toByteSource } from "safe-bash-contracts";
import { Session, settings } from "safe-bash-text-stream-engine/stream-inspection/shared";
import { regexInput } from "./regex-input.js";

async function finish<T>(steps: Generator<Promise<void>, T>): Promise<T> {
  for (;;) {
    const next = steps.next();
    if (next.done) return next.value;
    await next.value;
  }
}

for (const unicode of [false, true]) {
  test(`regex input preserves values and byte boundaries with unicode=${unicode}`, async t => {
    // Invalid leads, continuations, overlong forms, surrogates and truncated EOF
    // are separate surrogate symbols; valid scalars retain their original bytes.
    const pieces = [
      [0x61], [0xc3, 0xa9], [0xe2, 0x82, 0xac], [0xf0, 0x9f, 0x98, 0x80],
      [0xff], [0x80], [0xc0], [0xaf], [0xed], [0xa0], [0x80],
    ];
    const values = [0x61, 0xe9, 0x20ac, 0x1f600, 0xdcff, 0xdc80, 0xdcc0, 0xdcaf, 0xdced, 0xdca0, 0xdc80];
    const symbols = Array.from({ length: 18000 }, (_, i) => pieces[i % pieces.length]!);
    symbols.push([0xe2], [0x82]);
    const bytes = Uint8Array.from(symbols.flat());
    const expected = unicode ? symbols.map((_, i) => i < 18000 ? values[i % values.length]! : i === 18000 ? 0xdce2 : 0xdc82) : [...bytes];
    const offsets = [0];
    for (const symbol of unicode ? symbols : [...bytes].map(byte => [byte])) offsets.push(offsets.at(-1)! + symbol.length);
    let retained = 0;
    const session = new Session({
      command: "tac", args: [], cwd: "/", env: {}, fs: createMemoryFuseFileSystem(),
      stdin: toByteSource(""), signal: new AbortController().signal,
      memoryBudget: { reserve(count) { retained += count; return () => { retained -= count; }; } },
      stdout: { async write() {} }, stderr: { async write() {} },
    }, settings({}));
    const storage = new PagedStorage(session.context);
    try {
      await storage.append(Uint8Array.of(42, 42, 42));
      const start = await storage.append(bytes);
      const appended = t.mock.method(storage, "append");
      if (unicode) await session.step(2);
      const input = await regexInput(session, storage, start, bytes.length, unicode, unicode ? 1 : 0);
      assert.equal(input.length, expected.length);
      assert.equal(input.byteLength, bytes.length);
      assert.equal(appended.mock.calls.reduce((sum, call) => sum + call.arguments[0].length, 0), unicode ? Math.ceil(expected.length / 1365) * 8 : 0);
      const indices = new Set([0, 1, expected.length - 2, expected.length - 1]);
      for (let i = 1365; i < expected.length; i += 1365) for (let delta = -4; delta <= 4; delta++) indices.add(i + delta);
      for (let i = 16384; i < bytes.length; i += 16384) {
        const symbol = offsets.findIndex(offset => offset >= i);
        for (let delta = -4; delta <= 4; delta++) indices.add(symbol + delta);
      }
      // Alternate adjacent blocks and revisit old blocks, in both directions.
      for (const index of [...indices].reverse().flatMap(i => [i, Math.max(0, i - 1365), i])) {
        assert.equal(await finish(input.value(index)), expected[index], `value ${index}`);
        assert.equal(await finish(input.boundary(index)), offsets[index], `boundary ${index}`);
      }
      assert.equal(await finish(input.boundary(expected.length)), bytes.length);
      assert.equal(await finish(input.value(-1)), undefined);
      assert.equal(await finish(input.value(expected.length)), undefined);
      if (unicode) {
        // Switching windows still yields once even when the previous window
        // is cached: the search caller accounts for these protocol steps.
        await finish(input.value(0));
        for (const index of [1365, 0, 1365, 0]) {
          const steps = input.value(index);
          const read = steps.next();
          assert.equal(read.done, false);
          await read.value;
          assert.deepEqual(steps.next(), { done: true, value: expected[index] });
        }
      }
    } finally {
      await storage.close();
      await session.close();
    }
    assert.equal(retained, 0);
  });
}
