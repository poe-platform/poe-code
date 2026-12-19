import { AudioMemory } from "./memory.js";
import type { PcmAudio } from "@poe-code/audio-ast";
import { crc32 } from "safe-bash-checksum-engine/crc32";
import { numeric } from "./parameters.js";

export function spectrogram(
  pcm: PcmAudio,
  args: readonly string[],
  check: (frames: number, channels: number) => void,
  charge: (work: number) => void,
  maxBytes: number,
  signal?: AbortSignal,
  memory = new AudioMemory()
): { name: string; bytes: Uint8Array } {
  let width = 800, height = 513, raw = false, name = "spectrogram.png";
  for (let index = 0; index < args.length; index++) {
    const option = args[index]!;
    if (option === "-r") raw = true;
    else if (option === "-o") {
      name = args[++index] ?? "";
      if (!name) throw new Error("Missing spectrogram filename");
    } else if (option === "-x" || option === "-y") {
      const value = numeric(args[++index], `spectrogram ${option}`);
      if (!Number.isInteger(value) || value < (option === "-x" ? 100 : 64) ||
          value > (option === "-x" ? 200000 : 1200))
        throw new Error(`Invalid spectrogram ${option}`);
      if (option === "-x") width = value;
      else height = value;
    } else throw new Error(`Unsupported spectrogram option ${option}`);
  }
  if (!raw) throw new Error("spectrogram supports only raw mode (-r)");
  if (pcm.channels.length !== 1) throw new Error("spectrogram supports only silent mono audio");
  const samples = pcm.channels[0]!;
  if (!samples.length) throw new Error("spectrogram requires nonempty audio");
  // SoX caps the requested horizontal density at 5000 pixels/second.
  // Exact window/column rounding is not yet implemented for this silent subset.
  width = Math.min(width, Math.max(1, Math.ceil(samples.length * 5000 / pcm.sampleRate)));
  const rasterBytes = (width + 1) * height;
  const deflateBytes = rasterBytes + 5 * Math.ceil(rasterBytes / 65535) + 6;
  const length = 72 + deflateBytes;
  check(samples.length + length, 1);
  if (length > maxBytes) throw new Error("Output byte limit exceeded");
  charge(samples.length + 2 * length);
  for (let frame = 0; frame < samples.length; frame++) {
    if (frame % 1024 === 0) { signal?.throwIfAborted(); charge(0); }
    if (samples[frame] !== 0) throw new Error("spectrogram supports only silent mono audio");
  }

  // Zero-power bins all map to black. Emit one indexed palette entry and
  // stored DEFLATE blocks directly in the PNG; no FFT or raster buffer needed.
  signal?.throwIfAborted();
  charge(0);
  const bytes = memory.allocate(length * 1, () => new Uint8Array(length));
  const view = new DataView(bytes.buffer);
  bytes.set([137, 80, 78, 71, 13, 10, 26, 10]);
  let offset = 8;
  const chunk = (type: string, size: number, write: (start: number) => void) => {
    view.setUint32(offset, size);
    for (let i = 0; i < 4; i++) bytes[offset + 4 + i] = type.charCodeAt(i);
    write(offset + 8);
    let crc = 0;
    for (let start = offset + 4; start < offset + 8 + size; start += 1024) {
      signal?.throwIfAborted();
      charge(0);
      crc = crc32(bytes.subarray(start, Math.min(start + 1024, offset + 8 + size)), crc);
    }
    view.setUint32(offset + 8 + size, crc);
    offset += size + 12;
  };
  chunk("IHDR", 13, (start) => {
    view.setUint32(start, width);
    view.setUint32(start + 4, height);
    bytes[start + 8] = 8;
    bytes[start + 9] = 3;
  });
  chunk("PLTE", 3, () => {});
  chunk("IDAT", deflateBytes, (start) => {
    bytes[start++] = 0x78;
    bytes[start++] = 0x01;
    for (let remaining = rasterBytes; remaining > 0;) {
      signal?.throwIfAborted();
      charge(0);
      const size = Math.min(65535, remaining);
      remaining -= size;
      bytes[start++] = remaining === 0 ? 1 : 0;
      view.setUint16(start, size, true);
      view.setUint16(start + 2, size ^ 65535, true);
      start += size + 4; // Scanline filter bytes and palette indices are all zero.
    }
    view.setUint32(start, ((rasterBytes % 65521) * 65536 + 1) >>> 0); // Adler-32 of zeros.
  });
  chunk("IEND", 0, () => {});
  return { name, bytes };
}
