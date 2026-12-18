import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { CodecFormat, RustByteCodec } from "safe-bash-byte-codec-engine";
import { createBaseCommand } from "./base.js";

function recordingBudget() {
  return {
    live: 0, peak: 0, charges: [] as number[], releases: 0,
    reserve(bytes: number) {
      assert.ok(Number.isSafeInteger(bytes) && bytes > 0);
      this.charges.push(bytes);
      this.live += bytes;
      this.peak = Math.max(this.peak, this.live);
      let released = false;
      return () => {
        assert.equal(released, false, "each reservation retires once");
        released = true;
        this.live -= bytes;
        this.releases++;
      };
    },
  };
}

test("base64 rejects memory admission before pulling stdin or writing output", async () => {
  let reads = 0, writes = 0, reservations = 0;
  const result = await createBaseCommand("base64", Infinity).execute({
    command: "base64", args: [], cwd: "/", env: {}, fs: createMemoryFuseFileSystem(),
    signal: new AbortController().signal,
    stdin: (async function* () { reads++; yield Uint8Array.of(102); })(),
    stdout: { async write() { writes++; } }, stderr: { async write() {} },
    memoryBudget: { reserve() { reservations++; throw new Error("memory denied"); } },
  });
  assert.equal(result.exitCode, 1);
  assert.equal(reservations, 1);
  assert.equal(reads, 0);
  assert.equal(writes, 0);
});

for (const format of [CodecFormat.Base64, CodecFormat.Z85]) {
  for (const scenario of ["success", "empty", "sink error", "source error", "abort", "input cap"] as const) {
    test(`${CodecFormat[format]} balances working memory on ${scenario}`, async () => {
      const memory = recordingBudget(), measuring = recordingBudget();
      const codec = new RustByteCodec(format, 76, true, measuring);
      const stateBytes = measuring.live;
      codec.close();
      const controller = new AbortController();
      const z85 = format === CodecFormat.Z85;
      const input = new Uint8Array(z85 ? 30724 : 8196).fill(97);
      let stdout = "", writes = 0, reads = 0, sourceDone = false;
      const observations: number[][] = [];
      const result = await Promise.resolve(createBaseCommand("basenc", scenario === "input cap" ? 1 : Infinity).execute({
        command: "basenc", args: [z85 ? "--z85" : "--base64"], cwd: "/", env: {},
        fs: createMemoryFuseFileSystem(), signal: controller.signal, memoryBudget: memory,
        stdin: (async function* () {
          if (scenario === "empty") return;
          for (let offset = 0; offset < input.length; offset += 8192) {
            reads++;
            yield input.subarray(offset, offset + 8192);
          }
          sourceDone = true;
          if (scenario === "source error") throw new Error("source failed");
        })(),
        stdout: { async write(bytes) {
          writes++;
          // Borrowed stdin is uncharged; the assembled Z85 row and output copy
          // stay live until this awaited write completes.
          const rowBytes = z85 && bytes.length > 1 ? 30720 + (sourceDone ? 4 : 30720) : 0;
          observations.push([memory.live, stateBytes + 16384 + rowBytes + bytes.byteLength]);
          const readsBeforeWrite = reads;
          await Promise.resolve();
          observations.push([reads, readsBeforeWrite]);
          if (scenario === "sink error") throw new Error("sink failed");
          if (scenario === "abort") controller.abort(new Error("cancelled"));
          stdout += new TextDecoder().decode(bytes);
        } },
        stderr: { async write() {} },
      })).catch(error => {
        assert.equal(scenario, "abort");
        assert.equal(error, controller.signal.reason);
        return { exitCode: 1 };
      });
      assert.equal(result.exitCode, scenario === "success" || scenario === "empty" ? 0 : 1);
      for (const [actual, expected] of observations) assert.equal(actual, expected);
      assert.equal(memory.live, 0);
      assert.equal(memory.releases, memory.charges.length);
      assert.deepEqual(memory.charges.slice(0, 2), [stateBytes, 16384]);
      if (z85) assert.equal(memory.charges[2], 30720);
      if (scenario === "success") {
        const encoded = z85 ? "vprOM".repeat(input.length / 4) : Buffer.from(input).toString("base64");
        let expected = "";
        for (let offset = 0; offset < encoded.length; offset += 76) expected += encoded.slice(offset, offset + 76) + "\n";
        assert.equal(stdout, expected);
      }
      if (scenario === "empty" || scenario === "input cap") assert.equal(writes, 0);
    });
  }

  test(`${CodecFormat[format]} peak memory stays bounded as streamed input grows`, async () => {
    const peaks: number[] = [];
    for (const count of [2, 16]) {
      const memory = recordingBudget();
      const chunk = new Uint8Array(30720).fill(97);
      const result = await createBaseCommand("basenc", Infinity).execute({
        command: "basenc", args: [format === CodecFormat.Z85 ? "--z85" : "--base64"],
        cwd: "/", env: {}, fs: createMemoryFuseFileSystem(), memoryBudget: memory,
        signal: new AbortController().signal,
        stdin: (async function* () { for (let i = 0; i < count; i++) yield chunk; })(),
        stdout: { async write() {} }, stderr: { async write() {} },
      });
      assert.equal(result.exitCode, 0);
      assert.equal(memory.live, 0);
      assert.equal(memory.releases, memory.charges.length);
      peaks.push(memory.peak);
    }
    assert.ok(peaks[0]! > 16384);
    assert.equal(peaks[0], peaks[1]);
  });
}

for (const denied of [1, 2, 3, 4, 5]) {
  test(`Z85 releases earlier reservations when admission ${denied} fails`, async () => {
    const memory = recordingBudget();
    let attempts = 0, reads = 0, writes = 0;
    const result = await createBaseCommand("basenc", Infinity).execute({
      command: "basenc", args: ["--z85"], cwd: "/", env: {}, fs: createMemoryFuseFileSystem(),
      signal: new AbortController().signal,
      memoryBudget: { reserve(bytes) {
        if (++attempts === denied) throw new Error("memory denied");
        return memory.reserve(bytes);
      } },
      stdin: (async function* () { reads++; yield new Uint8Array(30720); })(),
      stdout: { async write() { writes++; } }, stderr: { async write() {} },
    });
    assert.equal(result.exitCode, 1);
    assert.equal(attempts, denied);
    assert.equal(memory.releases, denied - 1);
    assert.equal(memory.live, 0);
    assert.equal(writes, 0);
    if (denied <= 3) assert.equal(reads, 0);
  });
}

for (const allocation of ["transfer", "row", "row copy", "output copy"] as const) {
  test(`reservations retire when the ${allocation} allocation throws`, async t => {
    const memory = recordingBudget();
    const measuring = recordingBudget();
    const codec = new RustByteCodec(CodecFormat.Z85, 76, true, measuring);
    const stateBytes = measuring.live;
    codec.close();
    const input = new Uint8Array(30720);
    const context = {
      command: "basenc", args: ["--z85"], cwd: "/", env: {}, fs: createMemoryFuseFileSystem(),
      signal: new AbortController().signal, memoryBudget: memory,
      stdin: (async function* () { yield input; })(),
      stdout: { async write() {} }, stderr: { async write() {} },
    };
    let allocationLive = 0, allocationBytes = 0;
    const TypedArray = Uint8Array;
    const slice = TypedArray.prototype.slice;
    if (allocation.endsWith("copy")) {
      t.mock.method(TypedArray.prototype, "slice", function(this: Uint8Array, start = 0, end = this.length) {
        if (this.length === (allocation === "row copy" ? 30720 : 16384)) {
          allocationLive = memory.live;
          allocationBytes = end - start;
          throw new Error("allocation failed");
        }
        return slice.call(this, start, end);
      });
    } else {
      globalThis.Uint8Array = new Proxy(TypedArray, {
        construct(target, args) {
          if (args[0] === (allocation === "transfer" ? 16384 : 30720)) {
            allocationLive = memory.live;
            allocationBytes = args[0];
            throw new Error("allocation failed");
          }
          return Reflect.construct(target, args);
        },
      });
    }
    try {
      const result = await createBaseCommand("basenc", Infinity).execute(context);
      assert.equal(result.exitCode, 1);
      const retained = allocation === "transfer" ? 0 : allocation === "row" ? 16384
        : allocation === "row copy" ? 16384 + 30720 : 16384 + 30720 * 2;
      assert.ok(allocationBytes > 0);
      assert.equal(allocationLive, stateBytes + retained + allocationBytes);
      assert.equal(memory.live, 0);
      assert.equal(memory.releases, memory.charges.length);
    } finally { globalThis.Uint8Array = TypedArray; }
  });
}
