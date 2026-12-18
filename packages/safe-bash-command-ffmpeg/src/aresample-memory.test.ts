import assert from "node:assert/strict";
import { it } from "node:test";
import { Volume } from "memfs";
import { encodeWav } from "@poe-code/audio-ast";
import { allMediaAsts, createFfmpegCommand } from "./index.js";
import { executeWithVolume } from "./test-filesystem.test.js";

for (const explicit of [false, true]) {
  for (const remaining of [71, 72]) {
    it(`admits ${explicit ? "aresample" : "final -ar"} output and scratch once (${remaining} bytes remaining)`, async t => {
      const volume = Volume.fromJSON({});
      volume.writeFileSync("/in.wav", encodeWav({ sampleRate: 1000,
        channels: [Float64Array.from([1, 2, 3, 4], sample => sample / 32768)] }));
      const limits = { maxMemoryBytes: Infinity };
      const reservations: number[] = [];
      const allocations: number[] = [];
      const releases: number[] = [];
      let decoded = false;
      let resampling = false;
      const asts = allMediaAsts().map(ast => ast.id !== "wav" ? ast : {
        ...ast,
        parse(bytes: Uint8Array, options?: Parameters<typeof ast.parse>[1]) {
          const doc = ast.parse(bytes, options);
          const budget = options!.budget!;
          const baseline = budget.getStats().currentMemoryBytes;
          // Explicit aresample first converts the four input samples to fltp.
          limits.maxMemoryBytes = baseline + remaining + (explicit ? 16 : 0);
          const allocateMemory = budget.allocateMemory.bind(budget);
          const releaseMemory = budget.releaseMemory.bind(budget);
          t.mock.method(budget, "allocateMemory", (bytes: number) => {
            if (resampling) reservations.push(bytes);
            allocateMemory(bytes);
          });
          t.mock.method(budget, "releaseMemory", (bytes: number) => {
            releases.push(bytes);
            releaseMemory(bytes);
            // Encoding and downstream format conversion have their own budgets.
            limits.maxMemoryBytes = Infinity;
            resampling = false;
          });
          decoded = true;
          resampling = true;
          return doc;
        }
      });
      t.mock.method(globalThis, "Float32Array", new Proxy(Float32Array, {
        construct(target, args) {
          if (resampling) allocations.push(Number(args[0]));
          return Reflect.construct(target, args);
        }
      }));
      const chunks: Uint8Array[] = [];
      let stderr = "";
      const result = await executeWithVolume(createFfmpegCommand({ asts, limits }), {
        command: "ffmpeg", args: ["-v", "error", "-i", "/in.wav",
          ...(explicit ? ["-af", "aresample=2000:filter_size=0"] : ["-filter_size", "0", "-ar", "2000"]),
          "-f", "s16le", "pipe:1"],
        cwd: "/", env: {}, signal: new AbortController().signal,
        stdin: (async function* () {})(),
        stdout: { async write(bytes: Uint8Array) { chunks.push(bytes.slice()); } },
        stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } }
      }, volume);
      assert.equal(decoded, true, stderr);
      if (remaining === 71) {
        assert.notEqual(result.exitCode, 0, stderr);
        assert.match(stderr, /maxMemoryBytes/);
        assert.deepEqual(allocations, explicit ? [4] : []);
      } else {
        assert.equal(result.exitCode, 0, stderr);
        const output = Buffer.concat(chunks);
        assert.deepEqual(Array.from({ length: output.length / 2 }, (_, i) => output.readInt16LE(i * 2)),
          [1, 0, 2, 0, 3, 0, 4, 0]);
        assert.deepEqual(allocations, explicit ? [4, 8, 2, 8] : [8, 2, 8]);
        assert.equal(releases[0], 40);
      }
      assert.deepEqual(reservations, explicit ? [16, 72] : [72]);
    });
  }
}

it("preserves the four-sample raw PCM fixture through final rate conversion", async () => {
  const volume = Volume.fromJSON({ "/in.raw": Buffer.from("0100020003000400", "hex") });
  const chunks: Uint8Array[] = [];
  let stderr = "";
  const result = await executeWithVolume(createFfmpegCommand(), {
    command: "ffmpeg", args: ["-v", "error", "-f", "s16le", "-ar", "1000", "-ac", "1", "-i", "/in.raw",
      "-filter_size", "0", "-ar", "2000", "-f", "s16le", "pipe:1"],
    cwd: "/", env: {}, signal: new AbortController().signal,
    stdin: (async function* () {})(),
    stdout: { async write(bytes: Uint8Array) { chunks.push(bytes.slice()); } },
    stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } }
  }, volume);
  assert.equal(result.exitCode, 0, stderr);
  assert.deepEqual(Buffer.concat(chunks), Buffer.from("01000000020000000300000004000000", "hex"));
});
