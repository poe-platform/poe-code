import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { registerYieldCheckpoint } from "safe-bash-contracts/yield";
import { createBaseCommand } from "./base.js";

// GNU coreutils v9.11 src/basenc.c: whole-number conversion and EOF publication.
for (const [args, input, expected, valid] of [
  [["-w0"], [0, 1], [49, 50], true],
  [["-w1"], [0, 1], [49, 10, 50, 10], true],
  [[], [0, 1], [49, 50, 10], true],
  [["-d"], [49, 10, 50], [0, 1], true],
  [["-d"], [49, 50, 48], [], false],
  [["-di"], [49, 0, 48, 79, 73, 108, 13, 50], [0, 1], true],
] as const) {
  for (const split of [false, true]) test(`basenc Base58 ${args} split=${split} valid=${valid}`, async () => {
    const output: number[] = [], errors: number[] = [];
    let eof = false;
    const result = await createBaseCommand("basenc", Infinity).execute({
      command: "basenc", args: ["--base58", ...args], cwd: "/", env: {}, fs: createMemoryFuseFileSystem(),
      signal: new AbortController().signal,
      stdin: (async function* () {
        if (split) { for (const byte of input) yield Uint8Array.of(byte); }
        else yield Uint8Array.from(input);
        eof = true;
      })(),
      stdout: { async write(bytes) { assert.ok(eof); output.push(...bytes); } },
      stderr: { async write(bytes) { errors.push(...bytes); } },
    });
    assert.equal(result.exitCode, valid ? 0 : 1);
    assert.deepEqual(output, expected);
    assert.equal(new TextDecoder().decode(Uint8Array.from(errors)), valid ? "" : "basenc: invalid input\n");
  });
}

for (const scenario of ["success", "denied growth", "invalid", "input cap", "source failure", "output allocation", "output failure", "conversion abort", "EOF abort", "execution budget"] as const) {
  test(`Base58 command balances reservations on ${scenario}`, async t => {
    let live = 0, charges = 0, releases = 0, checkpoints = 0, writes = 0, eof = false;
    const controller = new AbortController();
    const reason = new Error("conversion stopped");
    registerYieldCheckpoint(controller.signal, () => {
      checkpoints++;
      if (scenario === "execution budget" && checkpoints === 3) throw reason;
      if (scenario === "conversion abort" && checkpoints === 3 || scenario === "EOF abort" && eof) controller.abort(reason);
    });
    const input = scenario === "EOF abort" ? new Uint8Array(8192)
      : scenario === "invalid" ? new TextEncoder().encode("zzzz!") : new Uint8Array(128).fill(255);
    if (scenario === "output allocation") {
      const slice = Uint8Array.prototype.slice;
      t.mock.method(Uint8Array.prototype, "slice", function(this: Uint8Array, start = 0, end = this.length) {
        if (this.length === 16384) throw new Error("allocation failed");
        return slice.call(this, start, end);
      });
    }
    const result = await Promise.resolve(createBaseCommand("basenc", scenario === "input cap" ? 1 : Infinity).execute({
      command: "basenc", args: ["--base58", scenario === "invalid" ? "-d" : "-w0"],
      cwd: "/", env: {}, fs: createMemoryFuseFileSystem(), signal: controller.signal,
      memoryBudget: { reserve(bytes) {
        if (scenario === "denied growth" && charges === 3) throw new Error("memory denied");
        charges++;
        live += bytes;
        let released = false;
        return () => { assert.equal(released, false); released = true; live -= bytes; releases++; };
      } },
      stdin: (async function* () {
        yield input;
        if (scenario === "source failure") throw new Error("source failed");
        eof = true;
      })(),
      stdout: { async write(bytes) {
        assert.ok(eof);
        assert.ok(bytes.length <= 16384);
        writes++;
        await Promise.resolve();
        if (scenario === "output failure") throw new Error("sink failed");
      } },
      stderr: { async write() {} },
    })).catch(error => {
      assert.ok(scenario === "conversion abort" || scenario === "EOF abort");
      assert.equal(error, reason);
      return { exitCode: 1 };
    });
    assert.equal(result.exitCode, scenario === "success" ? 0 : 1);
    assert.equal(live, 0);
    assert.equal(charges, releases);
    if (scenario === "conversion abort" || scenario === "execution budget") {
      assert.equal(checkpoints, 3);
      assert.equal(writes, 0);
      assert.equal(eof, false);
    }
    if (scenario === "EOF abort") assert.ok(eof);
    if (["denied growth", "invalid", "input cap", "source failure", "output allocation"].includes(scenario)) assert.equal(writes, 0);
  });
}
