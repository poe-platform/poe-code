import { fillSpectrogramWindow, spectrogramWindows } from "./spectrogram-window.js";
import { transform } from "./rate-phase.js";
import { AudioMemory } from "./memory.js";
import type { PcmAudio } from "@poe-code/audio-ast";
import { crc32 } from "safe-bash-checksum-engine/crc32";
import { numeric, seconds } from "./parameters.js";
import { spectrogramAxes } from "./spectrogram-axes.js";

// SoX 14.4.2 compatibility palette: 169 fixed RGB entries.
const alternativePalette = Uint8Array.of(
  0, 0, 0, 0, 0, 3, 0, 1, 5, 0, 1, 8, 0, 1, 10, 0, 1, 11, 0, 1, 14, 1, 2, 16,
  1, 2, 18, 1, 2, 21, 1, 2, 22, 1, 2, 24, 1, 3, 27, 1, 3, 29, 1, 3, 31, 1, 3, 32,
  1, 3, 34, 1, 3, 36, 1, 3, 37, 1, 3, 39, 1, 3, 40, 1, 3, 42, 1, 3, 44, 1, 3, 46,
  1, 3, 47, 1, 3, 48, 1, 3, 50, 1, 3, 52, 2, 3, 54, 4, 3, 56, 5, 3, 57, 7, 3, 59,
  9, 3, 61, 11, 3, 63, 14, 3, 65, 15, 2, 66, 17, 2, 68, 19, 2, 70, 21, 2, 72, 23, 2, 74,
  24, 2, 75, 26, 2, 77, 29, 2, 79, 32, 2, 81, 36, 2, 83, 40, 2, 85, 43, 2, 87, 48, 2, 90,
  51, 2, 92, 55, 2, 95, 59, 2, 97, 62, 2, 99, 66, 2, 101, 69, 2, 104, 73, 2, 106, 77, 2, 108,
  81, 2, 110, 85, 2, 112, 90, 2, 114, 95, 2, 116, 99, 2, 117, 104, 2, 118, 108, 2, 120, 112, 3, 122,
  117, 3, 124, 122, 3, 125, 126, 3, 126, 131, 3, 128, 135, 3, 130, 140, 3, 132, 144, 3, 133, 147, 3, 131,
  150, 3, 128, 152, 3, 126, 155, 3, 124, 158, 3, 122, 160, 3, 120, 163, 3, 117, 166, 3, 115, 169, 3, 113,
  171, 3, 111, 174, 3, 109, 177, 3, 106, 179, 3, 104, 182, 3, 102, 186, 3, 98, 188, 3, 94, 192, 3, 90,
  195, 3, 86, 199, 3, 82, 202, 3, 78, 205, 3, 74, 209, 3, 70, 212, 3, 67, 215, 3, 62, 219, 3, 58,
  222, 3, 54, 226, 3, 50, 228, 3, 47, 230, 7, 45, 232, 13, 44, 234, 17, 43, 236, 23, 42, 237, 27, 41,
  238, 32, 40, 240, 38, 39, 242, 42, 38, 244, 47, 36, 245, 52, 35, 246, 57, 35, 248, 62, 33, 250, 67, 32,
  252, 73, 32, 252, 79, 34, 252, 86, 38, 252, 93, 42, 252, 100, 44, 252, 107, 48, 252, 114, 51, 252, 122, 55,
  253, 129, 59, 253, 136, 62, 253, 143, 66, 253, 150, 69, 253, 158, 73, 253, 165, 77, 253, 172, 80, 253, 177, 84,
  253, 183, 88, 253, 188, 92, 253, 193, 97, 253, 198, 101, 253, 203, 105, 253, 208, 109, 254, 213, 113, 254, 218, 118,
  254, 223, 122, 254, 228, 126, 254, 233, 130, 254, 238, 134, 254, 243, 139, 253, 245, 143, 252, 246, 147, 251, 247, 152,
  250, 247, 156, 249, 248, 161, 248, 249, 165, 247, 249, 170, 246, 250, 174, 245, 250, 179, 244, 251, 183, 243, 252, 188,
  241, 253, 192, 240, 253, 197, 240, 254, 201, 239, 254, 204, 239, 254, 207, 240, 254, 209, 240, 254, 212, 240, 254, 214,
  240, 254, 216, 240, 254, 218, 241, 255, 221, 241, 255, 223, 241, 255, 225, 241, 255, 228, 241, 255, 230, 242, 255, 232,
  242, 255, 235,
);

export function spectrogram(
  pcm: PcmAudio,
  args: readonly string[],
  check: (frames: number, channels: number) => void,
  charge: (work: number) => void,
  maxBytes: number,
  signal?: AbortSignal,
  memory = new AudioMemory()
): { name: string; bytes: Uint8Array } {
  let width = 0, height = 0, totalHeight = 0, raw = false, light = false, name = "spectrogram.png";
  let highColour = false, alternative = false;
  let density: number | undefined, duration: number | undefined;
  let adjustment = 0;
  let maximum = 0;
  let slack = false;
  let suppressAxes = false;
  let start = 0, permutation = 0, quantisation = 249;
  let title: string | undefined;
  let comment = "Created by SoX";
  let windowKind: typeof spectrogramWindows[number] = "Hann";
  for (let index = 0; index < args.length; index++) {
    const option = args[index]!;
    if (option === "-r") raw = true;
    else if (option === "-a") suppressAxes = true;
    else if (option === "-l") light = true;
    else if (option === "-h") highColour = true;
    else if (option === "-A") alternative = true;
    else if (option === "-s") slack = true;
    else if (option === "-p") {
      const value = numeric(args[++index], "spectrogram -p");
      if (!Number.isInteger(value) || value < 1 || value > 6) throw new Error("Invalid spectrogram -p");
      permutation = value - 1;
    } else if (option === "-S") {
      const position = seconds(args[++index], pcm.sampleRate) * pcm.sampleRate;
      start = Math.round(position);
      if (position < 0 || !Number.isSafeInteger(start)) throw new Error("Invalid spectrogram start");
    } else if (option === "-t") {
      title = args[++index];
      if (title === undefined) throw new Error("Missing spectrogram title");
    } else if (option === "-c") {
      const value = args[++index];
      if (value === undefined) throw new Error("Missing spectrogram comment");
      comment = value;
    } else if (option === "-o") {
      name = args[++index] ?? "";
      if (!name) throw new Error("Missing spectrogram filename");
    } else if (option === "-w") {
      const value = args[++index]?.toLowerCase();
      const matches = value ? spectrogramWindows.filter(name => name.toLowerCase().startsWith(value)) : [];
      if (matches.length !== 1) throw new Error("Invalid spectrogram -w window");
      windowKind = matches[0]!;
    } else if (option === "-d") {
      const value = seconds(args[++index], pcm.sampleRate);
      const frames = Math.round(value * pcm.sampleRate);
      if (value < 0 || !Number.isSafeInteger(frames)) throw new Error("Invalid spectrogram -d");
      duration = frames / pcm.sampleRate;
    } else if (option === "-W") {
      adjustment = numeric(args[++index], "spectrogram -W");
      if (adjustment < -10 || adjustment > 10) throw new Error("Invalid spectrogram -W");
    } else if (option === "-Z") {
      const value = numeric(args[++index], "spectrogram -Z");
      if (value < -100 || value > 100) throw new Error("Invalid spectrogram -Z");
      maximum = Math.trunc(value);
    } else if (option === "-q") {
      quantisation = numeric(args[++index], "spectrogram -q");
      if (!Number.isInteger(quantisation) || quantisation < 0 || quantisation > 249)
        throw new Error("Invalid spectrogram -q");
    } else if (option === "-X") {
      density = numeric(args[++index], "spectrogram -X");
      if (density < 1 || density > 5000) throw new Error("Invalid spectrogram -X");
    } else if (option === "-Y") {
      const value = numeric(args[++index], "spectrogram -Y");
      if (value < 130 || value > 1200) throw new Error("Invalid spectrogram -Y");
      totalHeight = Math.trunc(value);
    } else if (option === "-x" || option === "-y") {
      const value = numeric(args[++index], `spectrogram ${option}`);
      if (!Number.isInteger(value) || value < (option === "-x" ? 100 : 64) ||
          value > (option === "-x" ? 200000 : 1200))
        throw new Error(`Invalid spectrogram ${option}`);
      if (option === "-x") width = value;
      else height = value;
    } else throw new Error(`Unsupported spectrogram option ${option}`);
  }
  if (width && density !== undefined && duration !== undefined)
    throw new Error("Only two of spectrogram -x, -X, -d may be given");
  if (pcm.channels.length !== 1) throw new Error("spectrogram supports only mono audio");
  if (!pcm.channels[0]!.length) throw new Error("spectrogram requires nonempty audio");
  if (height && totalHeight) throw new Error("Only one of spectrogram -y, -Y may be given");
  // SoX reserves two rows per channel and selects a power-of-two transform.
  if (!height) height = 1 + 2 ** Math.floor(Math.log2((totalHeight || 550) - 2));
  // Analyze a view so the effect chain retains the complete audio allocation.
  const samples = pcm.channels[0]!.subarray(start);
  const span = duration || samples.length / pcm.sampleRate;
  if (!width) width = density === undefined ? 800 :
    Math.max(1, Math.min(200000, Math.round(density * span)));
  const size = 2 * (height - 1), radix2 = (size & (size - 1)) === 0;
  if (alternative) quantisation = Math.min(quantisation, alternativePalette.length / 3 - 2);
  const paletteBytes = (quantisation + 6) * 3;
  // Admit even the smallest annotated canvas before allocating transform storage.
  const titleHeight = title === undefined ? 0 : 20;
  const minimumRasterBytes = (raw ? 2 : 146) * (height + (raw ? 0 : 78 + titleHeight));
  if (maxBytes < 69 + paletteBytes + minimumRasterBytes + 5 * Math.ceil(minimumRasterBytes / 65535) + 6)
    throw new Error("Output byte limit exceeded");
  const scratchSamples = size * 3 + height;
  check(pcm.channels[0]!.length + scratchSamples, 1);
  charge(scratchSamples);

  signal?.throwIfAborted();
  const storage: ArrayBufferView[] = [];
  let bytes: Uint8Array | undefined;
  try {
    const scratch = memory.allocate(scratchSamples * 8, () => new Float64Array(scratchSamples));
    storage.push(scratch);
    const window = scratch.subarray(0, size), real = scratch.subarray(size, 2 * size);
    const imaginary = scratch.subarray(2 * size, 3 * size), power = scratch.subarray(3 * size);
    const windowDensity = fillSpectrogramWindow(window, windowKind, size, 0, adjustment, 120 - maximum, charge, signal);
    // Slack overlap uses sqrt(density * N), rounded before fitting an
    // integral number of transforms into each pixel, as in SoX.
    const windowStep = Math.max(1, Math.round(slack ? Math.sqrt(windowDensity * size) : windowDensity));
    const pixelSamples = Math.max(1, Math.floor(pcm.sampleRate / (density ?? Math.min(5000, width / span))));
    const step = Math.max(1, Math.round(pixelSamples / Math.ceil(pixelSamples / windowStep)));
    const blockSteps = Math.round(pixelSamples / step);
    const padding = Math.floor((size - step) / 2);
    const transforms = Math.floor(samples.length / step) + (samples.length % step >= (step >> 1) ? 1 : 0);
    width = Math.min(width, Math.max(1, Math.ceil(transforms / blockSteps)));
    const imageWidth = width + (raw ? 0 : 144), imageHeight = height + (raw ? 0 : 78 + titleHeight);
    const rasterBytes = (imageWidth + 1) * imageHeight;
    const deflateBytes = rasterBytes + 5 * Math.ceil(rasterBytes / 65535) + 6;
    const length = 69 + paletteBytes + deflateBytes;
    check(pcm.channels[0]!.length + length + rasterBytes + scratchSamples, 1);
    if (length > maxBytes) throw new Error("Output byte limit exceeded");
    charge(samples.length + 3 * length + rasterBytes * (raw ? 1 : 8) + paletteBytes * 8);
    const raster = memory.allocate(rasterBytes, () => new Uint8Array(rasterBytes));
    storage.push(raster);
    let lastEnd = NaN;
    for (let column = 0; column < width; column++) {
      const count = Math.min(blockSteps, transforms - column * blockSteps);
      signal?.throwIfAborted();
      charge(count * (size * 6 + (radix2 ? size * Math.log2(size) * 5 : size * height * 8)) + height * 4);
      power.fill(0);
      for (let block = 0; block < count; block++) {
        signal?.throwIfAborted();
        charge(0);
        const endpoint = padding + (column * blockSteps + block + 1) * step;
        const end = endpoint <= samples.length ? Math.max(0, size - endpoint) : Math.max(-size, samples.length - endpoint);
        if (end !== lastEnd) {
          lastEnd = end;
          const span = size - Math.abs(end), offset = Math.max(0, end);
          const sum = fillSpectrogramWindow(window, windowKind, span, offset, adjustment, 120 - maximum, charge, signal);
          const scale = sum ? 2 / sum * (span / size) ** 2 : 0;
          for (let i = 0; i < size; i++) window[i] = window[i]! * scale;
        }
        for (let i = 0; i < size; i++) real[i] = (samples[endpoint - size + i] ?? 0) * window[i]!;
        if (radix2) {
          imaginary.fill(0);
          transform(real, imaginary, false);
          for (let bin = 0; bin < height; bin++) power[bin] = power[bin]! + real[bin]! ** 2 + imaginary[bin]! ** 2;
        } else {
          // Arbitrary -y values use a bounded direct DFT, without an N² table.
          for (let bin = 0; bin < height; bin++) {
            signal?.throwIfAborted();
            charge(0);
            let re = 0, im = 0;
            for (let i = 0; i < size; i++) {
              const angle = 2 * Math.PI * bin * i / size;
              re += real[i]! * Math.cos(angle);
              im += real[i]! * Math.sin(angle);
            }
            power[bin] = power[bin]! + re * re + im * im;
          }
        }
      }
      for (let bin = 0; bin < height; bin++) {
        // SoX retains dB values as float before selecting the default 120dB palette.
        const db = Math.fround(10 * Math.log10(power[bin]! / Math.max(1, count)) - maximum);
        raster[(height - 1 - bin + (raw ? 0 : 30 + titleHeight)) * (imageWidth + 1) + column + 1 + (raw ? 0 : 58)] =
          4 + (db < -120 ? 0 : db >= 0 ? quantisation + 1 : Math.floor(1 + (1 + db / 120) * quantisation));
      }
    }
    if (!raw) spectrogramAxes(raster, width, height, width * step * blockSteps / pcm.sampleRate,
      pcm.sampleRate, maximum, quantisation, suppressAxes, title, comment, () => { signal?.throwIfAborted(); charge(0); });
    signal?.throwIfAborted();
    const output = memory.allocate(length, () => new Uint8Array(length));
    bytes = output;
    const view = new DataView(output.buffer);
    output.set([137, 80, 78, 71, 13, 10, 26, 10]);
    let offset = 8;
    const chunk = (type: string, size: number, write: (start: number) => void) => {
      view.setUint32(offset, size);
      for (let i = 0; i < 4; i++) output[offset + 4 + i] = type.charCodeAt(i);
      write(offset + 8);
      let crc = 0;
      for (let start = offset + 4; start < offset + 8 + size; start += 1024) {
        signal?.throwIfAborted();
        charge(0);
        crc = crc32(output.subarray(start, Math.min(start + 1024, offset + 8 + size)), crc);
      }
      view.setUint32(offset + 8 + size, crc);
      offset += size + 12;
    };
    chunk("IHDR", 13, (start) => {
      view.setUint32(start, imageWidth);
      view.setUint32(start + 4, imageHeight);
      output[start + 8] = 8;
      output[start + 9] = 3;
    });
    chunk("PLTE", paletteBytes, (start) => {
      output.set(light ? [221, 216, 208, 0, 0, 0, 63, 63, 63, 63, 63, 63]
        : [0, 0, 0, 255, 255, 255, 191, 191, 191, 127, 127, 127], start);
      for (let i = 0; i <= quantisation + 1; i++) {
        const x = i / (quantisation + 1);
        let red: number, green: number, blue: number;
        if (highColour) {
          // SoX's seven phases: black, magenta, blue, cyan, green, yellow, red, white.
          const phase = Math.min(Math.floor(7 * x), 6), t = 7 * x - phase;
          const sine = Math.sin(t * Math.PI / 2), cosine = Math.cos(t * Math.PI / 2);
          red = phase === 0 ? t : phase === 1 ? 1 - t : phase < 4 ? 0 : phase === 4 ? sine : 1;
          green = phase < 2 ? 0 : phase === 2 || phase === 6 ? sine : phase < 5 ? 1 : cosine;
          blue = phase === 0 ? t : phase < 3 ? 1 : phase === 3 ? cosine : phase < 6 ? 0 : sine;
        } else if (alternative) {
          const index = 3 * Math.round(x * (alternativePalette.length / 3 - 1));
          red = alternativePalette[index]! / 255;
          green = alternativePalette[index + 1]! / 255;
          blue = alternativePalette[index + 2]! / 255;
        } else {
          red = x < .13 ? 0 : x < .73 ? Math.sin((x - .13) / .60 * Math.PI / 2) : 1;
          green = x < .60 ? 0 : x < .91 ? Math.sin((x - .60) / .31 * Math.PI / 2) : 1;
          blue = x < .60 ? .5 * Math.sin(x / .60 * Math.PI) : x < .78 ? 0 : (x - .78) / .22;
        }
        const colors = [red, green, blue];
        const at = start + 12 + (light ? quantisation + 1 - i : i) * 3;
        output[at] = Math.round(255 * colors[permutation % 3]!);
        output[at + 1] = Math.round(255 * colors[(1 + permutation + permutation % 2) % 3]!);
        output[at + 2] = Math.round(255 * colors[(2 + permutation - permutation % 2) % 3]!);
      }
    });
    chunk("IDAT", deflateBytes, (start) => {
      output[start++] = 0x78;
      output[start++] = 0x01;
      let a = 1, b = 0, read = 0;
      for (let remaining = rasterBytes; remaining > 0;) {
        signal?.throwIfAborted();
        charge(0);
        const size = Math.min(65535, remaining);
        remaining -= size;
        output[start++] = remaining === 0 ? 1 : 0;
        view.setUint16(start, size, true);
        view.setUint16(start + 2, size ^ 65535, true);
        start += 4;
        output.set(raster.subarray(read, read + size), start);
        for (let i = 0; i < size; i++) {
          if (i % 1024 === 0) { signal?.throwIfAborted(); charge(0); }
          a = (a + raster[read++]!) % 65521;
          b = (b + a) % 65521;
        }
        start += size;
      }
      view.setUint32(start, (b * 65536 + a) >>> 0);
    });
    chunk("IEND", 0, () => {});
    return { name, bytes: output };
  } catch (error) {
    if (bytes) memory.free([bytes]);
    throw error;
  } finally {
    memory.free(storage);
  }
}
