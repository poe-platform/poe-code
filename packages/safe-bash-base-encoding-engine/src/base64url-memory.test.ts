import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { createBaseCommand } from "./base.js";

function budget() {
  return {
    live: 0, peak: 0, charges: [] as number[],
    reserve(bytes: number) {
      this.charges.push(bytes);
      this.live += bytes;
      this.peak = Math.max(this.peak, this.live);
      let released = false;
      return () => {
        assert.equal(released, false);
        released = true;
        this.live -= bytes;
      };
    },
  };
}

for (const failure of ["invalid", "source", "sink", "abort", "cap"] as const) {
  test(`Base64url releases its block across repeated ${failure} failures`, async () => {
    const memory = budget();
    for (let repeat = 0; repeat < 3; repeat++) {
      const controller = new AbortController();
      let closed = false, reads = 0, writes = 0;
      const input = new TextEncoder().encode(failure === "invalid" ? "Zg==+" : "Zm9v".repeat(2800));
      const result = await Promise.resolve(createBaseCommand("basenc", failure === "cap" ? 1 : Infinity).execute({
        command: "basenc", args: ["--base64url", "-d"], cwd: "/", env: {},
        fs: createMemoryFuseFileSystem(), signal: controller.signal, memoryBudget: memory,
        stdin: (async function* () {
          try {
            reads++;
            yield failure === "source" ? input.subarray(0, 4) : input;
            if (failure === "source") throw new Error("source failed");
            reads++;
          } finally { closed = true; }
        })(),
        stdout: { async write() {
          writes++;
          if (failure === "sink") throw new Error("sink failed");
          if (failure === "abort") controller.abort(new Error("cancelled"));
        } },
        stderr: { async write() {} },
      })).catch(error => {
        assert.equal(failure, "abort");
        assert.equal(error, controller.signal.reason);
        return { exitCode: 1 };
      });
      assert.equal(result.exitCode, 1);
      assert.equal(memory.live, 0);
      assert.equal(closed, true);
      assert.equal(writes, failure === "sink" || failure === "abort" ? 1 : 0);
      if (failure !== "invalid") assert.equal(reads, 1);
    }
  });
}

test("Base64url reserves its block before allocating or reading, and releases on allocation failure", async () => {
  for (const failure of ["admission", "allocation"] as const) {
    const memory = budget();
    const TypedArray = Uint8Array;
    let allocations = 0, reads = 0, writes = 0, liveAtAllocation = 0;
    const context = {
      command: "basenc", args: ["--base64url", "-d"], cwd: "/", env: {},
      fs: createMemoryFuseFileSystem(), signal: new AbortController().signal,
      memoryBudget: { reserve(bytes: number) {
        if (bytes === 5600 && failure === "admission") throw new Error("memory denied");
        return memory.reserve(bytes);
      } },
      stdin: (async function* () { reads++; yield TypedArray.of(90); })(),
      stdout: { async write() { writes++; } }, stderr: { async write() {} },
    };
    globalThis.Uint8Array = new Proxy(TypedArray, {
      construct(target, args) {
        if (args[0] === 5600) {
          allocations++;
          liveAtAllocation = memory.live;
          throw new Error("allocation failed");
        }
        return Reflect.construct(target, args);
      },
    });
    try {
      const result = await createBaseCommand("basenc", Infinity).execute(context);
      assert.equal(result.exitCode, 1);
    } finally { globalThis.Uint8Array = TypedArray; }
    assert.equal(allocations, failure === "admission" ? 0 : 1);
    if (failure === "allocation") assert.equal(liveAtAllocation, memory.charges.reduce((a, b) => a + b, 0));
    assert.equal(memory.live, 0);
    assert.equal(reads, 0);
    assert.equal(writes, 0);
  }
});

test("Base64url retains one admitted block, filters before filling, and awaits each sink write", async () => {
  const peaks: number[] = [];
  for (const count of [2, 8]) {
    const memory = budget();
    const input = new TextEncoder().encode("Zm9v\n+/!".repeat(700));
    let reads = 0, writes = 0, closed = false;
    const observations: number[][] = [];
    const result = await createBaseCommand("basenc", Infinity).execute({
      command: "basenc", args: ["--base64url", "-di"], cwd: "/", env: {},
      fs: createMemoryFuseFileSystem(), signal: new AbortController().signal, memoryBudget: memory,
      stdin: (async function* () {
        try { for (let i = 0; i < count; i++) { reads++; yield input; } }
        finally { closed = true; }
      })(),
      stdout: { async write(bytes) {
        writes++;
        observations.push([reads, writes * 2], [bytes.length, 4200]);
        observations.push([memory.live, memory.charges[0]! + 16384 + 5600 + bytes.length]);
        const before = reads;
        await new Promise<void>(resolve => setImmediate(resolve));
        observations.push([reads, before]);
      } },
      stderr: { async write() {} },
    });
    assert.equal(result.exitCode, 0);
    assert.equal(writes, count / 2);
    assert.equal(closed, true);
    assert.equal(memory.live, 0);
    assert.equal(memory.charges.filter(bytes => bytes === 5600).length, 1);
    for (const [actual, expected] of observations) assert.equal(actual, expected);
    peaks.push(memory.peak);
  }
  assert.equal(peaks[0], peaks[1]);
});
