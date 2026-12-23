import assert from "node:assert/strict";
import { it } from "node:test";
import { MediaBudgetTracker } from "@poe-code/mp4-ast";
import { Volume } from "memfs";
import type { CommandContext } from "safe-bash-contracts/command";
import { createFfmpegCommand } from "./index.js";
import { executeWithVolume } from "./test-filesystem.test.js";

const layouts = [
  { filter: "hstack=inputs=2", width: 16, height: 8, x: 8, y: 0, limit: 1000 },
  { filter: "vstack=inputs=2", width: 8, height: 16, x: 0, y: 8, limit: 1000 },
  { filter: "xstack=inputs=2:layout=0_0|8_0:fill=black", width: 16, height: 8, x: 8, y: 0, limit: 1000 },
  { filter: "xstack=inputs=2:layout=0_0|128_0:fill=black", width: 136, height: 8, x: 128, y: 0, limit: 4096 }
];

function run(layout: typeof layouts[number], maxMemoryBytes: number,
  context: Partial<CommandContext> = {}, count = 1) {
  const volume = new Volume();
  let stderr = "";
  let metrics: ReturnType<MediaBudgetTracker["getStats"]> | undefined;
  const execution = executeWithVolume(createFfmpegCommand({
    limits: { maxMemoryBytes, maxCpuMs: 1000 }, onMetrics(stats) { metrics = stats; }
  }), {
    command: "ffmpeg", args: ["-v", "error", ...["black", "white"].flatMap(color => [
      "-f", "lavfi", "-i", `color=c=${color}:s=8x8:r=${count}:d=1`
    ]), "-filter_complex", `[0:v][1:v]${layout.filter}`,
    "-fps_mode", "passthrough", "-pix_fmt", "rgb24", "-f", "rawvideo", "/out"],
    cwd: "/", env: {}, signal: new AbortController().signal,
    stdin: (async function* () {})(), stdout: { async write() {} },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }, ...context
  }, volume);
  return { execution, volume, stderr: () => stderr, metrics: () => metrics };
}

for (const layout of layouts) {
  it(`admits ${layout.filter} RGBA storage before allocation`, async t => {
    const allocate = MediaBudgetTracker.prototype.allocateMemory;
    let getStats: MediaBudgetTracker["getStats"] | undefined;
    t.mock.method(MediaBudgetTracker.prototype, "allocateMemory", function (this: MediaBudgetTracker, bytes: number) {
      getStats = this.getStats.bind(this);
      return allocate.call(this, bytes);
    });
    let compositorAllocations = 0;
    t.mock.method(globalThis, "Uint8Array", new Proxy(Uint8Array, {
      construct(target, args) {
        if (args[0] === layout.width * layout.height * 4) compositorAllocations++;
        return Reflect.construct(target, args);
      }
    }));
    let reserved = 0;
    const result = run(layout, layout.limit, { memoryBudget: { reserve(bytes) {
      reserved += bytes;
      return () => { reserved -= bytes; };
    } } });
    assert.equal((await result.execution).exitCode, 1, result.stderr());
    assert.match(result.stderr(), /maxMemoryBytes/);
    assert.equal(result.volume.existsSync("/out"), false);
    assert.equal(compositorAllocations, 0);
    assert.equal(getStats?.().currentMemoryBytes, 0);
    assert.equal(reserved, 0);
  });

  it(`preserves exact black and white pixels and releases ${layout.filter} storage`, async () => {
    let reserved = 0;
    const result = run(layout, layout.width === 136 ? 65536 : 4096, { memoryBudget: { reserve(bytes) {
      reserved += bytes;
      return () => { reserved -= bytes; };
    } } });
    assert.equal((await result.execution).exitCode, 0, result.stderr());
    const expected = Buffer.from(Array.from({ length: layout.width * layout.height * 3 }, (_, byte) => {
      const pixel = Math.floor(byte / 3);
      const x = pixel % layout.width;
      const y = Math.floor(pixel / layout.width);
      return x >= layout.x && x < layout.x + 8 && y >= layout.y && y < layout.y + 8 ? 255 : 0;
    }));
    assert.deepEqual(result.volume.readFileSync("/out"), expected);
    assert.ok(result.metrics()!.peakMemoryBytes >= layout.width * layout.height * 4);
    assert.equal(reserved, 0);
  });

  it(`keeps earlier ${layout.filter} frames charged while composing later frames`, async () => {
    const result = run(layout, layout.width === 136 ? 10000 : 3000, {}, 3);
    assert.equal((await result.execution).exitCode, 1, result.stderr());
    assert.match(result.stderr(), /maxMemoryBytes/);
    assert.equal(result.volume.existsSync("/out"), false);
  });
}

for (const failure of ["cancel", "budget"] as const) {
  it(`releases the retained compositor after ${failure} interrupts a copy`, async t => {
    const allocate = MediaBudgetTracker.prototype.allocateMemory;
    let getStats: MediaBudgetTracker["getStats"] | undefined;
    t.mock.method(MediaBudgetTracker.prototype, "allocateMemory", function (this: MediaBudgetTracker, bytes: number) {
      getStats = this.getStats.bind(this);
      return allocate.call(this, bytes);
    });
    const controller = new AbortController();
    const reason = new Error("stop stack copy");
    let reserved = 0;
    const result = run(layouts[3]!, 65536, {
      signal: controller.signal,
      memoryBudget: { reserve(bytes) {
        reserved += bytes;
        return () => { reserved -= bytes; };
      } },
      checkBudget() {
        if (reserved < 4352) return;
        if (failure === "cancel") controller.abort(reason);
        else throw reason;
      }
    });
    await assert.rejects(result.execution, error => error === reason);
    assert.equal(result.volume.existsSync("/out"), false);
    assert.equal(getStats?.().currentMemoryBytes, 0);
    assert.equal(reserved, 0);
  });
}
