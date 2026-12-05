/// <reference lib="dom" />
/// <reference lib="dom.iterable" />
import type {MediaBudgetTracker} from '@poe-code/mp4-ast';
import {yieldTurn} from 'safe-bash-contracts/yield';
import {loadWasm} from '#ffmpeg-morphology-wasm';

interface Exports {
  memory: WebAssembly.Memory;
  morphology_input(): number;
  morphology_output(): number;
  morphology_filter(columns: number, count: number, start: number, format: number,
    operation: number, threshold: number, coordinates: number, scale: number, delta: number): number;
}
let wasm: Exports | undefined;

/** Three bounded row spans are copied synchronously; no frame data survives a yield in WASM. */
export async function morphologyPlane(input: Uint8Array, output: Uint8Array, settings: {
  width: number; height: number; offset: number;
  /** gray8, rgba8, rgba-to-gray8, gray16le, gray16be */
  format: 0 | 1 | 2 | 3 | 4;
} & ({operation: 'deflate' | 'inflate' | 'erosion' | 'dilation'; threshold: number; coordinates?: number}
  | {operation: 'sobel' | 'prewitt' | 'roberts' | 'kirsch'; scale: number; delta: number}),
budget: MediaBudgetTracker, signal?: AbortSignal): Promise<void> {
  const {width, height, offset, format} = settings;
  const threshold = 'threshold' in settings ? settings.threshold : 0;
  const coordinates = 'coordinates' in settings ? settings.coordinates ?? 255 : 255;
  const scale = 'scale' in settings ? settings.scale : 0;
  const delta = 'delta' in settings ? settings.delta : 0;
  const stride = format === 0 ? 1 : format < 3 ? 4 : 2;
  const outputStride = format === 2 ? 1 : stride;
  const size = width * height;
  if (!Number.isSafeInteger(width) || width < 1 || !Number.isSafeInteger(height) || height < 1 ||
      !Number.isSafeInteger(offset) || offset < 0 || !Number.isSafeInteger(size) ||
      size > (input.length - offset) / stride || size > (output.length - offset) / outputStride) {
    throw new RangeError('Invalid morphology plane span');
  }
  signal?.throwIfAborted(); budget.checkCpu();
  const inputBytes = Math.min(width, 1026) * stride * 3;
  const outputBytes = Math.min(width, 1024) * outputStride;
  budget.allocateMemory(inputBytes + outputBytes);
  let transfer: Uint8Array | undefined, result: Uint8Array | undefined;
  try {
    wasm ??= new WebAssembly.Instance(loadWasm()).exports as unknown as Exports;
    transfer = new Uint8Array(wasm.memory.buffer, wasm.morphology_input(), inputBytes);
    result = new Uint8Array(wasm.memory.buffer, wasm.morphology_output(), outputBytes);
    const operation = ['deflate', 'inflate', 'erosion', 'dilation', 'sobel', 'prewitt', 'roberts', 'kirsch'].indexOf(settings.operation);
    let work = 0;
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x += 1024) {
        const count = Math.min(1024, width - x), left = Math.max(0, x - 1);
        const columns = Math.min(width, x + count + 1) - left, rowBytes = columns * stride;
        for (let row = 0; row < 3; row++) {
          const sourceY = operation >= 4 ? Math.abs(y + row - 1) : Math.max(0, y + row - 1);
          const source = offset + (Math.min(height - 1, sourceY) * width + left) * stride;
          transfer.set(input.subarray(source, source + rowBytes), row * rowBytes);
        }
        if (!wasm.morphology_filter(columns, count, x - left, format, operation, threshold, coordinates, scale, delta)) {
          throw new RangeError('Invalid morphology kernel parameters');
        }
        output.set(result.subarray(0, count * outputStride), offset + (y * width + x) * outputStride);
        result.fill(0, 0, count * outputStride);
        work += count;
        if (work >= 4096) { await yieldTurn(signal); signal?.throwIfAborted(); budget.checkCpu(); work = 0; }
      }
    }
  } finally {
    transfer?.fill(0); result?.fill(0);
    budget.releaseMemory(inputBytes + outputBytes);
  }
}
