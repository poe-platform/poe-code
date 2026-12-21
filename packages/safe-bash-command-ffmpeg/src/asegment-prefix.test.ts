import assert from "node:assert/strict";
import { it } from "node:test";
import type { CommandContext } from "safe-bash-contracts/command";
import { createFfmpegCommand } from "./index.js";
import { executeWithFiles } from "./test-filesystem.test.js";

async function run(graph: string, length = 4096, options: {
  memoryBudget?: CommandContext["memoryBudget"];
  signal?: AbortSignal;
  outputs?: string[];
} = {}) {
  const input = Buffer.alloc(length * 2);
  for (let i = 0; i < length; i++) input.writeInt16LE(i, i * 2);
  const files = new Map<string, Uint8Array>([["/in", input]]);
  let stderr = "";
  const result = await executeWithFiles(createFfmpegCommand(), {
    command: "ffmpeg", args: ["-v", "info", "-f", "s16le", "-ar", "8000", "-ac", "1",
      "-i", "/in", "-filter_complex", graph, ...(options.outputs ?? ["out"])
        .flatMap((label, i) => ["-map", `[${label}]`, "-f", "s16le", i === 0 ? "/out" : `/out${i}`])],
    cwd: "/", env: {}, signal: options.signal ?? new AbortController().signal,
    ...(options.memoryBudget ? { memoryBudget: options.memoryBudget } : {}),
    stdin: (async function* () {})(), stdout: { async write() {} },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
  }, files);
  assert.equal(result.exitCode, 0, stderr);
  const output = Buffer.from(files.get("/out")!);
  return { samples: Array.from({ length: output.length / 2 }, (_, i) => output.readInt16LE(i * 2)), stderr };
}

for (const length of [4096, 8192]) {
  for (const branches of [2, 4, 8, 16]) {
    it(`evaluates the ${length}-sample reverse once for ${branches} segments per execution`, async t => {
      const reverse = Float64Array.prototype.reverse;
      let reversedSamples = 0;
      t.mock.method(Float64Array.prototype, "reverse", function (this: Float64Array) {
        reversedSamples += this.length;
        return reverse.call(this);
      });
      const size = length / branches;
      const points = Array.from({ length: branches - 1 }, (_, i) => (i + 1) * size).join("|");
      const labels = Array.from({ length: branches }, (_, i) => `[p${i}]`);
      const suffix = labels.map((label, i) => `${label}${i === branches - 1 ? "anull[out]" : "anullsink"}`).join(";");
      for (const prefix of ["areverse,", "areverse,", ""]) {
        reversedSamples = 0;
        const { samples } = await run(`[0:a]${prefix}asegment=samples=${points}${labels.join("")};${suffix}`, length);
        assert.deepEqual(samples, Array.from({ length: size }, (_, i) => prefix ? size - 1 - i : length - size + i));
        assert.equal(reversedSamples, prefix ? length : 0);
      }
    });
  }
}

it("keeps downstream PCM and metadata mutations local to each segment", async () => {
  const { samples, stderr } = await run("[0:a]asetnsamples=n=4:p=0,ametadata=add:key=source:value=shared,areverse,asegment=samples=4[a][b];" +
    "[a]volume=0,ametadata=modify:key=source:value=changed[x];[b]ametadata=print,areverse[y];[x][y]concat=n=2:v=0:a=1[out]", 12);
  assert.deepEqual(samples, [0, 0, 0, 0, 0, 1, 2, 3, 4, 5, 6, 7]);
  assert.ok(stderr.includes("source=shared"), stderr);
  assert.ok(!stderr.includes("source=changed"), stderr);
});

it("preserves timestamp segment selection across a nondefault time base", async () => {
  const { samples } = await run("[0:a]asetnsamples=n=4:p=0,asettb=1/4000,areverse,asegment=timestamps=0.000625[a][b];[a]anullsink;[b]anull[out]", 16);
  assert.deepEqual(samples, Array.from({ length: 13 }, (_, i) => 12 - i));
});

it("shares the prefix across separately mapped output files", async t => {
  const reverse = Float64Array.prototype.reverse;
  let reversedSamples = 0;
  t.mock.method(Float64Array.prototype, "reverse", function (this: Float64Array) {
    reversedSamples += this.length;
    return reverse.call(this);
  });
  const { samples } = await run("[0:a]areverse,asegment=samples=4[a][b]", 8, { outputs: ["a", "b"] });
  assert.deepEqual(samples, [7, 6, 5, 4]);
  assert.equal(reversedSamples, 8);
});

it("accounts for the retained reverse buffer and releases all reservations", async () => {
  let live = 0;
  const reservations: number[] = [];
  const { samples } = await run("[0:a]areverse,asegment=samples=1024[a][b];[a]anullsink;[b]anull[out]", 4096, {
    memoryBudget: { reserve(bytes) {
      reservations.push(bytes);
      live += bytes;
      return () => { live -= bytes; };
    } }
  });
  assert.deepEqual(samples, Array.from({ length: 3072 }, (_, i) => 3071 - i));
  assert.equal(live, 0);
  assert.equal(reservations.filter(bytes => bytes === 4096 * 8).length, 1);
});

it("rejects the shared reverse buffer before copying and releases admitted memory", async t => {
  let live = 0;
  const denied = new Error("reverse buffer denied");
  const reverse = t.mock.method(Float64Array.prototype, "reverse");
  await assert.rejects(run("[0:a]areverse,asegment=samples=1024[a][b];[a]anullsink;[b]anull[out]", 4096, {
    memoryBudget: { reserve(bytes) {
      if (bytes === 4096 * 8) throw denied;
      live += bytes;
      return () => { live -= bytes; };
    } }
  }), error => error === denied);
  assert.equal(reverse.mock.callCount(), 0);
  assert.equal(live, 0);
});

it("honors cancellation after the shared prefix and releases retained memory", async t => {
  const controller = new AbortController();
  const cancelled = new Error("cancel after reverse");
  const reverse = Float64Array.prototype.reverse;
  let live = 0;
  t.mock.method(Float64Array.prototype, "reverse", function (this: Float64Array) {
    controller.abort(cancelled);
    return reverse.call(this);
  });
  await assert.rejects(run("[0:a]areverse,asegment=samples=1024[a][b];[a]anullsink;[b]anull[out]", 4096, {
    signal: controller.signal,
    memoryBudget: { reserve(bytes) {
      live += bytes;
      return () => { live -= bytes; };
    } }
  }), error => error === cancelled);
  assert.equal(live, 0);
});

it("preserves negotiated sample precision and frame positions after the shared prefix", async () => {
  const prefix = "asetnsamples=n=4:p=0,volume=0.1:precision=double,areverse";
  const suffix = "volume=10:precision=fixed,asetpts=POS,ashowinfo";
  const control = await run(`[0:a]${prefix},atrim=start_sample=4,${suffix}[out]`, 12);
  const segmented = await run(`[0:a]${prefix},asegment=samples=4[a][b];[a]anullsink;[b]${suffix}[out]`, 12);
  assert.deepEqual(segmented.samples, control.samples);
  const frames = (stderr: string) => stderr.split("\n").filter(line => line.includes("pts:"));
  assert.deepEqual(frames(segmented.stderr), frames(control.stderr));
});
