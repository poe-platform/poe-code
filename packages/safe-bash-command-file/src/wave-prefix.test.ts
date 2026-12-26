import assert from "node:assert/strict";
import test from "node:test";
import type { ByteSource } from "safe-bash-contracts";
import { classify } from "./classify.js";
import { run } from "./helpers.js";

const header = Buffer.from("524946467800000057415645666d74201000000001000100401f0000401f0000010008006461746154000000", "hex");

test("WAVE MIME inspection closes stdin before requesting PCM payload", async () => {
  for (const size of [128, 256, 512, 1024]) {
    const wave = Buffer.alloc(size, 0x80);
    wave.set(header);
    wave.writeUInt32LE(size - 8, 4);
    wave.writeUInt32LE(size - header.length, 40);
    for (const options of [["--mime-type"], ["--mime-encoding"], ["-i"]]) {
      let reads = 0, returns = 0;
      const stdin: ByteSource = { [Symbol.asyncIterator]() { return {
        async next() {
          reads++;
          return { done: reads > 2, value: reads === 1 ? wave.subarray(0, 44) : wave.subarray(44) };
        },
        async return() { returns++; return { done: true, value: undefined }; },
      }; } };
      const result = await run(["-b", ...options, "-"], { limits: { maxSteps: options[0] === "-i" ? 160 : 128 } }, { stdin });
      assert.equal(result.exitCode, 0, result.stderr);
      assert.equal(result.stdout, options[0] === "--mime-type" ? "audio/x-wav\n"
        : options[0] === "--mime-encoding" ? "binary\n" : "audio/x-wav; charset=binary\n");
      assert.equal(reads, 1);
      assert.equal(returns, 1);
    }
  }
});

test("WAVE descriptions, keep-going and excluded magic retain further reads", async () => {
  for (const options of [[], ["--mime-type", "-k"], ["--mime-type", "-e", "soft"]]) {
    let completed = false;
    const stdin = (async function* () {
      yield header.subarray(0, 33);
      yield header.subarray(33);
      completed = true;
    })();
    const result = await run(["-b", ...options, "-"], {}, { stdin });
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(completed, true);
    if (!options.length) assert.equal(result.stdout, `${classify(header, true).description}\n`);
  }
});

test("short WAVE prefixes and sniff caps retain their classification", async () => {
  for (const length of [0, 8, 11, 12, 32]) {
    const bytes = header.subarray(0, length);
    const result = await run(["-bi", "-"], {}, { stdin: (async function* () { yield bytes; })() });
    const expected = classify(bytes, true);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stdout, `${bytes.length ? expected.mime : "application/x-empty"}; charset=${expected.encoding}\n`);
  }
  for (const maximum of [11, 12, 32, 33]) {
    for (const parameter of [false, true]) {
      let reads = 0, closed = false;
      const stdin = (async function* () {
        try { for (const byte of header) { reads++; yield Uint8Array.of(byte); } }
        finally { closed = true; }
      })();
      const result = await run(["-bi", ...(parameter ? ["-P", `bytes=${maximum}`] : []), "-"],
        { limits: { maxSniffBytes: parameter ? 100 : maximum } }, { stdin });
      const expected = classify(header.subarray(0, maximum), false);
      assert.equal(result.exitCode, 0, result.stderr);
      assert.equal(result.stdout, `${expected.mime}; charset=${expected.encoding}\n`);
      assert.equal(reads, maximum);
      assert.equal(closed, true);
    }
  }
});

test("WAVE early completion preserves budgets, cancellation and return errors", async () => {
  for (const mode of ["input", "chunk", "step", "cancel", "return"] as const) {
    const controller = new AbortController();
    const failure = new Error(mode);
    let reads = 0, returns = 0;
    const stdin: ByteSource = { [Symbol.asyncIterator]() { return {
      async next() { reads++; return { done: reads > 1, value: header }; },
      async return() {
        returns++;
        if (mode === "cancel") controller.abort(failure);
        if (mode === "return") throw failure;
        return { done: true, value: undefined };
      },
    }; } };
    const pending = run(["-bi", "-"], { limits: {
      maxInputBytes: mode === "input" ? 43 : 100,
      maxChunkBytes: mode === "chunk" ? 43 : 100,
      maxSteps: mode === "step" ? 40 : 200,
    } }, { stdin, signal: controller.signal });
    if (mode === "cancel" || mode === "return") await assert.rejects(pending, error => error === failure);
    else {
      const result = await pending;
      assert.equal(result.exitCode, 1);
      assert.equal(result.stdout, "");
      assert.equal(result.stderr, `file: ${mode} limit exceeded\n`);
    }
    assert.equal(reads, 1);
    assert.equal(returns, 1);
  }
});
