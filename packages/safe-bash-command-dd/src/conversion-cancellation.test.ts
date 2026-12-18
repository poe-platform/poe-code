import assert from "node:assert/strict";
import test from "node:test";
import { registerYieldCheckpoint } from "safe-bash-contracts/yield";
import { DdConverter } from "./conversions.js";
import { parseDd } from "./options.js";
import { bytes, run } from "./helpers.js";

for (const conversion of ["block", "unblock"]) {
  for (const swab of [false, true]) {
    test(`${conversion}${swab ? ",swab" : ""} checkpoints discarded input and yields to cancellation`, async context => {
      const controller = new AbortController();
      const reason = new Error("cancel conversion");
      const input = new Uint8Array(131072).fill(conversion === "block" ? 120 : 32);
      let consumed = 0;
      context.mock.method(input, Symbol.iterator, function* () {
        for (let index = 0; index < input.length; index++) { consumed++; yield input[index]!; }
      });
      const checkpoints: number[] = [];
      registerYieldCheckpoint(controller.signal, () => { checkpoints.push(consumed); });
      const plan = parseDd([`conv=${conversion}${swab ? ",swab" : ""}`, `cbs=${conversion === "block" ? 1 : input.length}`]);
      assert.ok(typeof plan !== "string");
      const stats = { inputFull: 0n, inputPartial: 0n, outputFull: 0n, outputPartial: 0n, truncated: 0n, bytes: 0n };
      const emitted: number[] = [];
      const converter = new DdConverter(plan, stats, async chunk => { emitted.push(...chunk); }, 1, controller.signal);
      const turn = setImmediate(() => controller.abort(reason));
      context.after(() => clearImmediate(turn));
      await assert.rejects(converter.push(input), error => error === reason);
      assert.equal(consumed, 65536);
      assert.deepEqual(checkpoints, [65536]);
      assert.deepEqual(emitted, conversion === "block" ? [120] : []);
      assert.equal(stats.truncated, conversion === "block" ? 1n : 0n);
      await assert.rejects(converter.finish(), error => error === reason);
      assert.deepEqual(emitted, conversion === "block" ? [120] : []);
    });
  }

  test(`${conversion} cancellation closes both command-owned handles before scanning the whole record`, async context => {
    const controller = new AbortController();
    const reason = new Error("cancel dd");
    let consumed = 0, reads = 0, writes = 0;
    const closed: string[] = [];
    const push = DdConverter.prototype.push;
    context.mock.method(DdConverter.prototype, "push", async function (this: DdConverter, input: Uint8Array) {
      context.mock.method(input, Symbol.iterator, function* () {
        for (let index = 0; index < input.length; index++) { consumed++; yield input[index]!; }
      });
      await push.call(this, input);
    });
    await assert.rejects(run(["ibs=131072", "obs=131072", `conv=${conversion}`, `cbs=${conversion === "block" ? 1 : 131072}`, "status=none"], undefined,
      { signal: controller.signal }, {
        async openFile(_context, request) {
          return request.direction === "input" ? {
            async read() {
              reads++;
              const turn = setImmediate(() => controller.abort(reason));
              context.after(() => clearImmediate(turn));
              return new Uint8Array(131072).fill(conversion === "block" ? 120 : 32);
            },
            async close() { closed.push("input"); },
          } : {
            async write(chunk) { writes++; return chunk.length; },
            async close() { closed.push("output"); },
          };
        },
      }), error => error === reason);
    assert.equal(consumed, 65536);
    assert.equal(reads, 1);
    assert.equal(writes, 0);
    assert.deepEqual(closed, ["input", "output"]);
  });
}

for (const [conversion, input, output, truncated] of [
  ["block", "abcdef\nx\nyz", "abcx  yz ", 1],
  ["unblock", "a  b c   d ", "a\nb c\n\nd\n", 0],
  ["block,swab", "badc\nx", "abc", 1],
] as const) {
  test(`${conversion} preserves records across input and output boundaries`, async () => {
    const result = await run(["ibs=2", "obs=3", "cbs=3", `conv=${conversion}`, "status=noxfer"], bytes(input));
    assert.equal(result.exitCode, 0, result.stderr);
    assert.deepEqual(result.stdout, bytes(output));
    assert.equal(result.stderr.includes("1 truncated record\n"), truncated === 1);
  });
}
