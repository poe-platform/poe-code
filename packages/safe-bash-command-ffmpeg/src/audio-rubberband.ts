import type { MediaBudgetTracker } from "@poe-code/mp4-ast";
import { yieldTurn } from "safe-bash-contracts/yield";
import { loadWasm } from "#ffmpeg-rubberband-wasm";
import { parseFilterExpression } from "./filter-expression.js";

interface RubberBandExports {
  memory: WebAssembly.Memory;
  _initialize(): void;
  wasm_malloc(bytes: number): number;
  rb_new(rate: number, channels: number, options: number, ratio: number, pitch: number): number;
  rb_set_max_process_size(state: number, size: number): void;
  rb_process(state: number, input: number, samples: number, final: number): void;
  rb_available(state: number): number;
  rb_retrieve(state: number, output: number, samples: number): number;
}

// Rubber Band 3.3 R2 option bits, matching FFmpeg's real-time filter defaults.
const modes: Record<string, Record<string, number>> = {
  transients: { crisp: 0, mixed: 256, smooth: 512 },
  detector: { compound: 0, percussive: 1024, soft: 2048 },
  phase: { laminar: 0, independent: 8192 },
  window: { standard: 0, short: 1048576, long: 2097152 },
  smoothing: { off: 0, on: 8388608 },
  formant: { shifted: 0, preserved: 16777216 },
  pitchq: { speed: 0, quality: 33554432, consistency: 67108864 },
  channels: { apart: 0, together: 268435456 }
};

export async function rubberbandAudio(
  channels: readonly (Float32Array | Float64Array)[], sampleRate: number, filter: string,
  budget: MediaBudgetTracker, signal?: AbortSignal
) {
  let tempo = 1, pitch = 1;
  const selected: Record<string, number> = {};
  const names = ["tempo", "pitch", ...Object.keys(modes)];
  const argument = filter.includes("=") ? filter.slice(filter.indexOf("=") + 1) : "";
  const options = argument ? argument.split(":") : [];
  if (options.at(-1) === "") options.pop();
  for (const [index, option] of options.entries()) {
    const separator = option.indexOf("=");
    const key = separator < 0 ? names[index] : option.slice(0, separator).trim();
    const raw = (separator < 0 ? option : option.slice(separator + 1)).trim();
    if (key === "tempo" || key === "pitch") {
      const value = parseFilterExpression(raw, "rubberband", { min: 0.01, max: 100, default: 1 });
      if (!Number.isFinite(value) || value < 0.01 || value > 100) throw new Error(`rubberband: invalid ${key}`);
      if (key === "tempo") tempo = value;
      else pitch = value;
    } else if (key && Object.hasOwn(modes, key)) {
      const value = parseFilterExpression(raw, "rubberband", modes[key]!);
      if (!Object.values(modes[key]!).includes(value)) throw new Error(`rubberband: invalid ${key}`);
      selected[key] = value;
    } else throw new Error(`rubberband: unsupported option ${key}`);
  }
  signal?.throwIfAborted(); budget.checkCpu();
  if (sampleRate < 8000 || sampleRate > 192000 || channels.length > 32) {
    throw new Error("rubberband: supports 8000..192000 Hz and up to 32 channels");
  }
  const length = channels[0]?.length ?? 0;
  if (!length) return { channels: channels.map(() => new Float32Array(0)), frames: [], tempo };

  // Each invocation owns an instance, so concurrent commands cannot share audio
  // state. Charge its 16 MiB initial memory before instantiation and every grow.
  let memoryBytes = 16 * 1024 * 1024;
  let outputBytes = 0;
  let retainedBytes = 0;
  const chunks: Float32Array[][] = [];
  const frames: { start: number; end: number; pts: number; inputEnd: number }[] = [];
  let wasm: RubberBandExports;
  try {
    budget.allocateMemory(memoryBytes);
    const module = loadWasm();
    wasm = new WebAssembly.Instance(module, {
      env: { emscripten_notify_memory_growth() {
        const bytes = wasm.memory.buffer.byteLength;
        const growth = bytes - memoryBytes;
        memoryBytes = bytes;
        budget.allocateMemory(growth);
      } },
      wasi_snapshot_preview1: {
        proc_exit() { throw new Error("rubberband: WASM runtime exited"); },
        fd_close: () => 52, fd_read: () => 52, fd_seek: () => 52,
        environ_get: () => 52, environ_sizes_get: () => 52, clock_time_get: () => 52,
        // Native diagnostic output stays inside this invocation; no host I/O.
        fd_write(_fd: number, vectors: number, count: number, written: number) {
          const view = new DataView(wasm.memory.buffer);
          let bytes = 0;
          for (let i = 0; i < count; i++) bytes += view.getUint32(vectors + i * 8 + 4, true);
          view.setUint32(written, bytes, true);
          return 0;
        }
      }
    }).exports as unknown as RubberBandExports;
    wasm._initialize();
    const flags = Object.values(selected).reduce((a, b) => a | b, 1 | 65536); // realtime, no threads
    const state = wasm.rb_new(sampleRate, channels.length, flags, 1 / tempo, pitch);
    if (!state) throw new Error("rubberband: could not allocate stretcher");
    const block = 512;
    wasm.rb_set_max_process_size(state, block);
    const pointers = wasm.wasm_malloc(channels.length * 4);
    const data = wasm.wasm_malloc(channels.length * block * 4);
    if (!pointers || !data) throw new Error("rubberband: could not allocate transfer buffers");
    for (let c = 0; c < channels.length; c++) {
      new DataView(wasm.memory.buffer).setUint32(pointers + c * 4, data + c * block * 4, true);
    }
    let total = 0;
    for (let start = 0; start < length; start += block) {
      await yieldTurn(signal); signal?.throwIfAborted(); budget.checkCpu();
      const count = Math.min(block, length - start);
      for (let c = 0; c < channels.length; c++) {
        new Float32Array(wasm.memory.buffer, data + c * block * 4, count).set(channels[c]!.subarray(start, start + count));
      }
      wasm.rb_process(state, pointers, count, start + count === length ? 1 : 0);
      let available: number;
      while ((available = wasm.rb_available(state)) > 0) {
        await yieldTurn(signal); signal?.throwIfAborted(); budget.checkCpu();
        const size = Math.min(block, available);
        budget.checkSamples(total + size);
        const bytes = size * channels.length * 4;
        outputBytes += bytes + 32;
        budget.allocateMemory(bytes + 32);
        const retrieved = wasm.rb_retrieve(state, pointers, size);
        if (retrieved !== size) throw new Error("rubberband: incomplete output block");
        chunks.push(channels.map((_, c) => new Float32Array(wasm.memory.buffer, data + c * block * 4, size).slice()));
        frames.push({ start: total, end: total + size, pts: total, inputEnd: start + count });
        total += size;
      }
    }
    retainedBytes = total * channels.length * 4;
    budget.allocateMemory(retainedBytes);
    const output = channels.map(() => new Float32Array(total));
    for (let i = 0; i < chunks.length; i++) {
      await yieldTurn(signal); signal?.throwIfAborted(); budget.checkCpu();
      for (let c = 0; c < channels.length; c++) output[c]!.set(chunks[i]![c]!, frames[i]!.start);
    }
    retainedBytes = 0;
    outputBytes -= frames.length * 32; // Frame metadata remains owned by the caller.
    return { channels: output, frames, tempo };
  } finally {
    // Dropping the instance releases all native allocations, including failures
    // during construction or growth; no native state is reused after an abort.
    budget.releaseMemory(memoryBytes + outputBytes + retainedBytes);
  }
}
