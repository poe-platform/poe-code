import type { MediaBudgetTracker, MediaVideoFrame } from "@poe-code/mp4-ast";
import { yieldTurn } from "safe-bash-contracts/yield";

// Declaration order is FFmpeg's numeric preset order (0 through 10).
const presets: Record<string, [number, number][][]> = {
  none: [],
  color_negative: [
    [[0.129, 1], [0.466, 0.498], [0.725, 0]],
    [[0.109, 1], [0.301, 0.498], [0.517, 0]],
    [[0.098, 1], [0.235, 0.498], [0.423, 0]]
  ],
  cross_process: [
    [[0, 0], [0.25, 0.156], [0.501, 0.501], [0.686, 0.745], [1, 1]],
    [[0, 0], [0.25, 0.188], [0.38, 0.501], [0.745, 0.815], [1, 0.815]],
    [[0, 0], [0.231, 0.094], [0.709, 0.874], [1, 1]]
  ],
  darker: [[[0, 0], [0.5, 0.4], [1, 1]]],
  increase_contrast: [[[0, 0], [0.149, 0.066], [0.831, 0.905], [0.905, 0.98], [1, 1]]],
  lighter: [[[0, 0], [0.4, 0.5], [1, 1]]],
  linear_contrast: [[[0, 0], [0.305, 0.286], [0.694, 0.713], [1, 1]]],
  medium_contrast: [[[0, 0], [0.286, 0.219], [0.639, 0.643], [1, 1]]],
  negative: [[[0, 1], [1, 0]]],
  strong_contrast: [[[0, 0], [0.301, 0.196], [0.592, 0.6], [0.686, 0.737], [1, 1]]],
  vintage: [
    [[0, 0.11], [0.42, 0.51], [1, 0.95]],
    [[0, 0], [0.5, 0.48], [1, 1]],
    [[0, 0.22], [0.49, 0.44], [1, 0.8]]
  ]
};

export async function curves(
  frames: MediaVideoFrame[], argument: string, budget: MediaBudgetTracker, signal?: AbortSignal,
  readFilterFile?: (filename: string) => Promise<Uint8Array>,
  writeReport?: (file: string, text: string) => Promise<void>
): Promise<MediaVideoFrame[]> {
  let preset = "none", psfile: string | undefined;
  const explicit: (string | undefined)[] = [];
  let plot: string | undefined;
  const options = argument ? argument.split(":") : [];
  if (options.at(-1) === "") options.pop();
  for (const [position, option] of options.entries()) {
    const equals = option.indexOf("=");
    const key = equals < 0 && position === 0 ? "preset" : option.slice(0, equals).trim();
    const value = (equals < 0 ? option : option.slice(equals + 1)).trim();
    const channel = [["r", "red"], ["g", "green"], ["b", "blue"], ["m", "master"]]
      .findIndex(aliases => aliases.includes(key));
    if (equals < 0 && position !== 0) throw new Error(`curves: unsupported option ${option}`);
    if (key === "preset") preset = value;
    else if (key === "psfile") psfile = value;
    else if (key === "plot" && value) plot = value;
    else if (channel >= 0) explicit[channel] = value;
    else throw new Error(`curves: unsupported option ${option}`);
  }
  if (preset && Number.isInteger(Number(preset))) preset = Object.keys(presets)[Number(preset)] ?? preset;
  if (!Object.hasOwn(presets, preset)) throw new Error(`curves: unsupported preset ${preset}`);
  let channels = presets[preset]!;
  await yieldTurn(signal); signal?.throwIfAborted(); budget.checkCpu();
  let pointBytes = 0, outputBytes = 0;
  try {
    if (psfile !== undefined || explicit.length > 0 || plot !== undefined) {
      channels = [channels[0] ?? [], channels[1] ?? channels[0] ?? [], channels[2] ?? channels[0] ?? [], []];
      const addPoint = (points: [number, number][], x: number, y: number): void => {
        if (!Number.isFinite(x) || !Number.isFinite(y) || x < 0 || x > 1 || y < 0 || y > 1 ||
          points.length > 0 && Math.trunc(x * 255) <= Math.trunc(points.at(-1)![0] * 255)) {
          throw new Error("curves: invalid or unordered control points");
        }
        pointBytes += 2 * Float64Array.BYTES_PER_ELEMENT;
        budget.allocateMemory(2 * Float64Array.BYTES_PER_ELEMENT);
        points.push([x, y]);
      };
      if (psfile !== undefined) {
        if (!readFilterFile) throw new Error("curves: psfile requires a virtual file reader");
        const bytes = await readFilterFile(psfile);
        await yieldTurn(signal); signal?.throwIfAborted(); budget.checkCpu();
        const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
        let offset = 0;
        const word = (): number => {
          if (offset + 2 > bytes.length) throw new Error("curves: truncated ACV file");
          const value = view.getUint16(offset); offset += 2; return value;
        };
        const version = word(), count = word();
        if (![1, 4].includes(version) || count < 1 || count > 5) throw new Error("curves: invalid ACV header");
        for (let channel = 0; channel < count; channel++) {
          await yieldTurn(signal); signal?.throwIfAborted(); budget.checkCpu();
          const length = word();
          if (length > 256) throw new Error("curves: too many ACV control points");
          const points: [number, number][] = [];
          for (let point = 0; point < length; point++) {
            const y = word() / 255, x = word() / 255;
            addPoint(points, x, y);
          }
          // ACV stores master, red, green, blue, then an unused alpha curve.
          if (channel < 4) channels[(channel + 3) % 4] = points;
        }
      }
      for (const [channel, value] of explicit.entries()) {
        if (value === undefined) continue;
        const points: [number, number][] = [];
        for (const token of value.split(/\s+/u).filter(Boolean)) {
          budget.checkCpu();
          const pair = token.split("/");
          if (pair.length !== 2 || pair.some(part => part === "")) throw new Error("curves: invalid control point");
          addPoint(points, Number(pair[0]), Number(pair[1]));
        }
        channels[channel] = points;
      }
    }
    if (channels.length === 0) return frames;

    try {
      budget.allocateMemory(256 * channels.length);
      const tables = new Uint8Array(256 * channels.length);
      for (const [channel, points] of channels.entries()) {
        await yieldTurn(signal); signal?.throwIfAborted(); budget.checkCpu();
        const table = tables.subarray(channel * 256, (channel + 1) * 256);
        if (points.length === 0) {
          for (let sample = 0; sample < 256; sample++) table[sample] = sample;
          continue;
        }
        // Solve the natural spline with zero endpoint second derivatives. Knot
        // coordinates stay normalized; FFmpeg truncates the sample interval starts.
        const scratchBytes = (3 * points.length - 1) * Float64Array.BYTES_PER_ELEMENT;
        try {
          budget.allocateMemory(scratchBytes);
          const widths = new Float64Array(points.length - 1);
          const upper = new Float64Array(points.length);
          const second = new Float64Array(points.length);
          for (let i = 0; i < widths.length; i++) widths[i] = points[i + 1]![0] - points[i]![0];
          for (let i = 1; i < points.length - 1; i++) {
            const left = widths[i - 1]!, right = widths[i]!;
            const rhs = 6 * ((points[i + 1]![1] - points[i]![1]) / right - (points[i]![1] - points[i - 1]![1]) / left);
            const reciprocal = 1 / (2 * (left + right) - left * upper[i - 1]!);
            upper[i] = right * reciprocal;
            second[i] = (rhs - left * second[i - 1]!) * reciprocal;
          }
          for (let i = points.length - 2; i >= 0; i--) second[i] = second[i]! - upper[i]! * second[i + 1]!;
          table.fill(Math.trunc(points[0]![1] * 255), 0, Math.trunc(points[0]![0] * 255));
          for (let i = 0; i < widths.length; i++) {
            const width = widths[i]!, a = points[i]![1];
            const b = (points[i + 1]![1] - a) / width - width * second[i]! / 2 - width * (second[i + 1]! - second[i]!) / 6;
            const c = second[i]! / 2, d = (second[i + 1]! - second[i]!) / (6 * width);
            const start = Math.trunc(points[i]![0] * 255), end = Math.trunc(points[i + 1]![0] * 255);
            for (let sample = start; sample <= end; sample++) {
              const x = (sample - start) / 255;
              table[sample] = Math.max(0, Math.min(255, (a + b * x + c * x * x + d * x * x * x) * 255));
            }
          }
          table.fill(Math.trunc(points.at(-1)![1] * 255), Math.trunc(points.at(-1)![0] * 255));
        } finally { budget.releaseMemory(scratchBytes); }
      }
      if (channels.length === 4) {
        for (let index = 0; index < 768; index++) tables[index] = tables[768 + tables[index]!]!;
      }
      if (plot !== undefined) {
        if (!writeReport) throw new Error("curves: plot requires a file writer");
        // Header scratch, followed by ASCII rows, their joined UTF-16 string and
        // the writer's UTF-8 buffer. Reserve each before producing it.
        try {
          budget.allocateMemory(4096);
          const colors = ["red", "green", "blue", "#404040"];
          const descriptions = colors.flatMap((color, channel) => [
            `'-' using 1:2 with lines lc '${color}' title ''`,
            ...(channels[channel]!.length ? [`'-' using 1:2 with points pointtype 3 lc '${color}' title ''`] : [])
          ]);
          const header = `set xtics 0.1\nset ytics 0.1\nset size square\nset grid\nplot ${descriptions.join(", ")}\n`;
          const records = 1024 + channels.reduce((count, points) => count + points.length, 0);
          const ends = 4 + channels.filter(points => points.length).length;
          const bytes = header.length + records * 18 + ends * 2;
          budget.checkOutputBytes(bytes);
          const memory = bytes * 5 + (records + ends + 1) * 32;
          try {
            budget.allocateMemory(memory);
            const rows = [header];
            for (const [channel, points] of channels.entries()) {
              await yieldTurn(signal); signal?.throwIfAborted(); budget.checkCpu();
              for (let sample = 0; sample < 256; sample++) {
                rows.push(`${(sample / 255).toFixed(6)} ${(tables[channel * 256 + sample]! / 255).toFixed(6)}\n`);
              }
              rows.push("e\n");
              if (points.length) {
                for (const [x, y] of points) rows.push(`${x.toFixed(6)} ${y.toFixed(6)}\n`);
                rows.push("e\n");
              }
            }
            await yieldTurn(signal); signal?.throwIfAborted(); budget.checkCpu();
            await writeReport(plot, rows.join(""));
          } finally { budget.releaseMemory(memory); }
        } finally { budget.releaseMemory(4096); }
      }
      const green = channels.length === 1 ? 0 : 256;
      const blue = channels.length === 1 ? 0 : 512;

      const output: MediaVideoFrame[] = [];
      for (const frame of frames) {
        await yieldTurn(signal); signal?.throwIfAborted(); budget.checkCpu();
        budget.recordFrame(frame.width, frame.height);
        outputBytes += frame.data.byteLength;
        budget.allocateMemory(frame.data.byteLength);
        const data = new Uint8Array(frame.data.byteLength);
        for (let offset = 0; offset < data.length; offset += 4) {
          if (offset % 16384 === 0) { await yieldTurn(signal); signal?.throwIfAborted(); budget.checkCpu(); }
          data[offset] = tables[frame.data[offset]!]!;
          data[offset + 1] = tables[green + frame.data[offset + 1]!]!;
          data[offset + 2] = tables[blue + frame.data[offset + 2]!]!;
          data[offset + 3] = frame.data[offset + 3]!;
        }
        const filtered = { ...frame, data };
        delete filtered.native;
        output.push(filtered);
      }
      outputBytes = 0;
      return output;
    } finally { budget.releaseMemory(256 * channels.length); }
  } finally { budget.releaseMemory(pointBytes + outputBytes); }
}
