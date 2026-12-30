import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { toByteSource, type CommandContext } from "safe-bash-contracts";
import { registerYieldCheckpoint } from "safe-bash-contracts/yield";
import { Pattern } from "safe-bash-regex-engine";
import { createPagerCommand } from "./index.js";

function fixture(t: TestContext, name: "less" | "more", input: Uint8Array, pattern = "^a") {
  const fs = createMemoryFuseFileSystem();
  t.after(() => fs.destroy());
  const controller = new AbortController();
  const output: Uint8Array[] = [];
  let live = 0;
  const context: CommandContext = {
    command: name, args: [`+/${pattern}`], cwd: "/", env: { LC_ALL: "C" }, fs,
    signal: controller.signal, stdin: toByteSource(input),
    stdout: { async write(bytes) { output.push(bytes.slice()); } },
    stderr: { async write() { assert.fail("Unexpected diagnostic"); } },
    memoryBudget: { reserve(bytes) {
      live += bytes;
      return () => { live -= bytes; };
    } },
  };
  return { context, controller, output, get live() { return live; } };
}

for (const name of ["less", "more"] as const) {
  test(`${name} assembles single-byte search text in bounded calls with one yield per block`, async t => {
    const input = new Uint8Array(32769).fill(97);
    const f = fixture(t, name, input);
    const fromCharCode = String.fromCharCode;
    const calls: number[] = [];
    const yields: number[] = [];
    let search = false;
    let turns = 0;
    registerYieldCheckpoint(f.context.signal, () => { if (search) turns++; });
    const reserve = f.context.memoryBudget!.reserve;
    t.mock.method(String, "fromCharCode", (...bytes: number[]) => {
      calls.push(bytes.length);
      yields.push(turns);
      return fromCharCode(...bytes);
    });
    assert.deepEqual(await createPagerCommand(name).execute({
      ...f.context,
      memoryBudget: { reserve(bytes) {
        if (bytes === 2 * input.length) search = true;
        return reserve(bytes);
      } },
    }), { exitCode: 0 });
    assert.deepEqual(calls, [16384, 16384, 1]);
    assert.deepEqual(yields, [1, 2, 3]);
    assert.deepEqual(Buffer.concat(f.output), Buffer.from(input));
    assert.equal(f.live, 0);
  });

  test(`${name} preserves C-locale byte identity across a search block boundary`, async t => {
    // C1 controls must not become Windows-1252 punctuation, and NUL/0xff survive.
    const suffix = Buffer.from([...Array.from({ length: 32 }, (_, i) => 0x80 + i), 0, 0xff]);
    const line = Buffer.concat([Buffer.alloc(16383, 97), suffix]);
    const input = Buffer.concat([Buffer.from("skip\n"), line]);
    const subjects: string[] = [];
    const find = Pattern.prototype.find;
    t.mock.method(Pattern.prototype, "find", function (this: Pattern, ...args: Parameters<Pattern["find"]>) {
      subjects.push(args[0]);
      return find.apply(this, args);
    });
    const f = fixture(t, name, input, "^a");
    assert.deepEqual(await createPagerCommand(name).execute(f.context), { exitCode: 0 });
    assert.deepEqual(subjects, ["skip", line.toString("latin1")]);
    assert.deepEqual(Buffer.concat(f.output), line);
    assert.equal(f.live, 0);
  });

  for (const outcome of ["cancellation", "budget failure", "conversion failure"] as const) {
    test(`${name} releases search storage after ${outcome} without converting another block`, async t => {
      const f = fixture(t, name, new Uint8Array(32769).fill(97));
      const reason = new Error(outcome);
      const fromCharCode = String.fromCharCode;
      let converted = 0;
      t.mock.method(String, "fromCharCode", (...bytes: number[]) => {
        converted += bytes.length;
        if (outcome === "conversion failure") throw reason;
        return fromCharCode(...bytes);
      });
      registerYieldCheckpoint(f.context.signal, () => {
        if (converted && outcome === "cancellation") f.controller.abort(reason);
      });
      await assert.rejects(async () => createPagerCommand(name).execute({
        ...f.context,
        checkBudget() { if (converted && outcome === "budget failure") throw reason; },
      }), error => error === reason);
      assert.equal(converted, 16384);
      assert.equal(f.live, 0);
      assert.deepEqual(f.output, []);
    });
  }
}
