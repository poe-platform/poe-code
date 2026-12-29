import assert from "node:assert/strict";
import { test } from "node:test";
import { EreLedger } from "./ere/limits.js";
import { compileEre } from "./ere/syntax.js";
import { prepareUtf8EreSubject } from "./ere/matcher.js";

const bounds = { maxExpansionBytes: Infinity, maxExpansionFields: Infinity };

for (const character of ["a", "é", "😀"]) {
  test(`UTF-8 subject staging stays bounded for ${character}`, async () => {
    const bytes = new TextEncoder().encode(character.repeat(8193));
    const join = Array.prototype.join;
    let largest = 0;
    Array.prototype.join = function (this: string[], separator?: string) {
      largest = Math.max(largest, this.length);
      return join.call(this, separator);
    };
    try {
      await prepareUtf8EreSubject(bytes, new EreLedger(bounds));
    } finally {
      Array.prototype.join = join;
    }
    assert.ok(largest <= 4096, `staged ${largest} characters`);
  });
}

for (const length of [4095, 4096, 4097, 8192]) {
  for (const character of ["a", "é", "😀"]) {
    test(`UTF-8 subject preserves scalar cursors and sentinel at ${length} ${character}`, async () => {
      const prefix = character.repeat(length - 1);
      const bytes = new TextEncoder().encode(prefix + "😀é!");
      const start = new TextEncoder().encode(prefix).length;
      const ledger = new EreLedger(bounds);
      const program = await compileEre("😀é|$", ledger, undefined, false, undefined, true);
      const prepare = await prepareUtf8EreSubject(bytes, ledger);
      const match = prepare(program);
      assert.deepEqual(await match(start), { start, end: start + 6 });
      assert.deepEqual(await match(start + 4), { start: bytes.length, end: bytes.length });
      assert.deepEqual(await match(bytes.length), { start: bytes.length, end: bytes.length });
      for (const cursor of [start + 1, start + 2, start + 3, start + 5]) {
        await assert.rejects(match(cursor), /scalar boundary/);
      }
      for (const cursor of [-1, 0.5, NaN, bytes.length + 1]) {
        await assert.rejects(match(cursor), /Invalid UTF-8 ERE search cursor/);
      }
    });
  }
}

for (const binary of [false, true]) {
  test(`UTF-8 conversion preserves work and allocation charges, binary=${binary}`, async () => {
    const text = "aé😀".repeat(1400);
    const bytes = new TextEncoder().encode(text);
    const work = binary ? bytes.length * 3 : bytes.length * 3 + 4200;
    const allocationUnits = bytes.length * 11 + 16;
    const ledger = new EreLedger(bounds, { work, allocationUnits });
    await prepareUtf8EreSubject(bytes, ledger, undefined, false, false, false, binary);
    assert.deepEqual(ledger.usage, {
      patternBytes: 0, subjectBytes: bytes.length, work, states: 0,
      allocationUnits, captureBytes: 0, captureSlots: 0,
    });
    for (const limits of [{ work: work - 1 }, { allocationUnits: allocationUnits - 1 }]) {
      await assert.rejects(prepareUtf8EreSubject(bytes, new EreLedger(bounds, limits), undefined,
        false, false, false, binary), /limit/);
    }
  });

  test(`UTF-8 conversion observes cancellation after a character batch, binary=${binary}`, async context => {
    const bytes = new TextEncoder().encode("é".repeat(8193));
    const ledger = new EreLedger(bounds);
    const controller = new AbortController();
    const reason = new Error("cancel during subject conversion");
    const beforeConversion = bytes.length * (binary ? 1 : 2);
    const checkpoint = ledger.checkpoint.bind(ledger);
    context.mock.method(ledger, "checkpoint", (signal?: AbortSignal) => {
      if (ledger.usage.work === beforeConversion + 4097 * 2) controller.abort(reason);
      return checkpoint(signal);
    });
    await assert.rejects(prepareUtf8EreSubject(bytes, ledger, controller.signal,
      false, false, true, binary), error => error === reason);
    assert.equal(ledger.usage.work, beforeConversion + 4097 * 2);
  });
}

for (const tail of [
  [0x61], [0xc2, 0x80], [0xe0, 0xa0, 0x80], [0xed, 0x9f, 0xbf],
  [0xf0, 0x90, 0x80, 0x80], [0xf4, 0x8f, 0xbf, 0xbf],
  [0x00], [0xff], [0x80], [0xc0, 0xaf], [0xc2], [0xc2, 0x61],
  [0xe0, 0x9f, 0x80], [0xed, 0xa0, 0x80], [0xf0, 0x8f, 0xbf, 0xbf],
  [0xf4, 0x90, 0x80, 0x80], [0xf5, 0x80, 0x80, 0x80],
]) {
  test(`long binary subjects preserve byte sequences ${tail.join(",")}`, async () => {
    for (const [word, unicode] of [[false, false], [true, false], [true, true]]) {
      const prefix = new Uint8Array(4095).fill(0x20);
      const bytes = new Uint8Array([...prefix, ...tail, 0x20, 0x61]);
      const ledger = new EreLedger(bounds);
      const program = await compileEre("a|$", ledger, undefined, false, undefined, unicode);
      const prepare = await prepareUtf8EreSubject(bytes, ledger, undefined, false, word, unicode, true);
      assert.deepEqual(await prepare(program)(bytes.length - 1), { start: bytes.length - 1, end: bytes.length });
      // A short subject is a control for byte escapes and word-mode cursor rules.
      const shortLedger = new EreLedger(bounds);
      const shortProgram = await compileEre(".|$", shortLedger, undefined, false, undefined, unicode);
      const short = (await prepareUtf8EreSubject(Uint8Array.from([...tail, 0x20, 0x61]),
        shortLedger, undefined, false, word, unicode, true))(shortProgram);
      const longProgram = await compileEre(".|$", ledger, undefined, false, undefined, unicode);
      const long = prepare(longProgram);
      for (let cursor = 0; cursor <= tail.length; cursor++) {
        let expected;
        try {
          expected = await short(cursor);
        } catch (error) {
          if (!(error instanceof RangeError)) throw error;
          await assert.rejects(long(prefix.length + cursor), /scalar boundary/);
          continue;
        }
        assert.deepEqual(await long(prefix.length + cursor), expected && {
          start: prefix.length + expected.start, end: prefix.length + expected.end,
        });
      }
    }
  });
}
