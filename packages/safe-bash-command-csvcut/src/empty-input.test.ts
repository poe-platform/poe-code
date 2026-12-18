import assert from "node:assert/strict";
import { test } from "node:test";
import { cutCsv, parseCsvRecords } from "./index.js";

for (const api of ["cutCsv", "parseCsvRecords"] as const) {
  for (const nonemptyEvery of [0, 2048]) {
    test(`${api} allows timer cancellation with ${nonemptyEvery ? "sparse" : "empty"} chunks`, async (t) => {
      t.mock.method(Date, "now", () => 0);
      t.mock.method(performance, "now", () => 0);
      const controller = new AbortController();
      const reason = new Error("cancel input");
      const empty = new Uint8Array();
      const byte = Uint8Array.of(97);
      let pulls = 0;
      let retired = 0;
      let timerFired = false;
      const source = () => ({
        [Symbol.asyncIterator]() {
          return {
            async next() {
              if (++pulls > 2 * 4096) throw new Error("input sentinel reached");
              return { done: false as const, value: nonemptyEvery && pulls % nonemptyEvery === 0 ? byte : empty };
            },
            async return() { retired++; return { done: true as const, value: undefined }; }
          };
        }
      });
      const timer = setImmediate(() => { timerFired = true; controller.abort(reason); });
      try {
        const stream = api === "cutCsv"
          ? cutCsv(source, {}, { signal: controller.signal })
          : parseCsvRecords(source, { signal: controller.signal });
        await assert.rejects(stream.next(), error => error === reason);
        assert.equal(timerFired, true);
        assert.ok(pulls > 1 && pulls < 2 * 4096);
        assert.equal(retired, 1);
      } finally { clearImmediate(timer); }
    });
  }

  test(`${api} preserves sparse input with batched host turns`, async (t) => {
    let turns = 0;
    let retired = 0;
    const schedule = globalThis.setImmediate;
    t.mock.method(globalThis, "setImmediate", (callback: () => void) => {
      turns++;
      return schedule(callback);
    });
    const empty = new Uint8Array();
    const source = async function* () {
      try {
        yield new TextEncoder().encode("a\n");
        for (let i = 0; i < 2 * 4096; i++) yield empty;
        yield new TextEncoder().encode("b\n");
      } finally { retired++; }
    };
    const signal = new AbortController().signal;
    if (api === "cutCsv") {
      const output = [];
      for await (const chunk of cutCsv(source, {}, { signal })) output.push(chunk);
      assert.equal(Buffer.concat(output).toString(), "a\nb\n");
    } else {
      const rows = [];
      for await (const row of parseCsvRecords(source, { signal })) rows.push(row.cells);
      assert.deepEqual(rows, [["a"], ["b"]]);
    }
    assert.ok(turns >= 2 && turns < 10, `expected batched host turns, got ${turns}`);
    assert.equal(retired, 1);
  });

  test(`${api} bounds work spent pulling empty chunks`, async () => {
    let pulls = 0;
    let retired = 0;
    const source = async function* () {
      try {
        for (; pulls < 8; pulls++) yield new Uint8Array();
        throw new Error("input sentinel reached");
      } finally { retired++; }
    };
    const options = { signal: new AbortController().signal, limits: { work: 4 } };
    const stream = api === "cutCsv" ? cutCsv(source, {}, options) : parseCsvRecords(source, options);
    await assert.rejects(stream.next(), { code: "LIMIT", message: "work limit exceeded" });
    assert.ok(pulls <= 4);
    assert.equal(retired, 1);
  });
}
