import { AudioMemory } from "./memory.js";
import type { PcmAudio } from "@poe-code/audio-ast";
import { numeric, seconds } from "./parameters.js";

export function compandAudio(
  pcm: PcmAudio,
  args: readonly string[],
  check: (frames: number, channels?: number) => void,
  charge: (work: number) => void,
  signal?: AbortSignal,
  memory = new AudioMemory()
): PcmAudio {
  if (args.length < 2 || args.length > 5)
    throw new Error("Expected compand times and transfer points");
  // Admit parsing before split/map allocate storage proportional to user input.
  charge(args.reduce((sum, arg) => sum + arg.length, 0));
  const counts = [1, 1];
  for (let argument = 0; argument < counts.length; argument++) {
    const text = args[argument]!;
    for (let index = 0; index < text.length; index++) {
      if (index % 1024 === 0) { signal?.throwIfAborted(); charge(0); }
      if (text[index] === ",") counts[argument] = counts[argument]! + 1;
    }
  }
  const length = pcm.channels[0]!.length;
  const pointCount = Math.ceil(counts[1]! / 2) + 2;
  // Live input/output, times, envelopes/gains, transfer values, and worst-case
  // point/segment numeric fields (two fields per point, four per segment).
  const state = 2 * counts[0]! + counts[1]! + 2 * pointCount + 4 * (2 * pointCount - 1);
  check(2 * length * pcm.channels.length + state, 1);
  charge(state);
  const releaseState = memory.reserve(state * 8 + args.reduce((sum, arg) => sum + arg.length * 4, 0));
  const times = args[0]!.split(",").map((text) => {
    const value = numeric(text, "attack/decay");
    if (value < 0) throw new Error("Negative attack/decay");
    return value <= 1 / pcm.sampleRate ? 1 : -Math.expm1(-1 / (pcm.sampleRate * value));
  });
  if (times.length % 2 || (times.length !== 2 && times.length < pcm.channels.length * 2))
    throw new Error("Expected one attack/decay pair or at least one pair per channel");
  const curve = args[1]!.split(":");
  if (curve.length > 2) throw new Error("Invalid compand curve");
  const knee = Math.max(0.01, curve.length === 2 ? numeric(curve[0], "soft knee") : 0);
  const values = curve
    .at(-1)!
    .split(",")
    .map((text) => {
      const value = text === "-inf" ? -20 * Math.log10(2 ** 31) : numeric(text, "transfer level");
      if (value > 0) throw new Error("Transfer levels must not exceed 0 dB");
      return value;
    });
  const points: { x: number; y: number }[] = [];
  let index = 0;
  if (values.length % 2) {
    points.push({ x: values[0]!, y: 0 });
    index++;
  }
  for (; index < values.length; index += 2) {
    if (index % 1024 < 2) { signal?.throwIfAborted(); charge(0); }
    points.push({ x: values[index]!, y: values[index + 1]! - values[index]! });
  }
  if (points.at(-1)!.x < 0) points.push({ x: 0, y: 0 });
  for (let i = 1; i < points.length; i++) {
    if (i % 1024 === 0) { signal?.throwIfAborted(); charge(0); }
    if (points[i]!.x <= points[i - 1]!.x) throw new Error("Transfer inputs must increase");
  }
  points.unshift({ x: points[0]!.x - 2 * knee, y: points[0]!.y });
  // Setup was charged above; compact in place without shifting the unread tail.
  let retained = 2;
  for (let i = 2; i < points.length; i++) {
    signal?.throwIfAborted();
    charge(0);
    const a = points[retained - 2]!, b = points[retained - 1]!, c = points[i]!;
    if ((b.y - a.y) * (c.x - b.x) === (c.y - b.y) * (b.x - a.x)) {
      points[retained - 1] = c;
    } else points[retained++] = c;
  }
  points.length = retained;
  // Quadratic knees join the straight gain segments without a slope jump.
  const segments: { x: number; y: number; a: number; b: number }[] = [];
  for (let i = 1; i < points.length; i++) {
    if (i % 1024 === 0) { signal?.throwIfAborted(); charge(0); }
    const previous = points[i - 1]!,
      center = points[i]!,
      next = points[i + 1];
    segments.push({ ...previous, a: 0, b: (center.y - previous.y) / (center.x - previous.x) });
    if (!next) break;
    const beforeLength = Math.hypot(center.x - previous.x, center.y - previous.y);
    const afterLength = Math.hypot(next.x - center.x, next.y - center.y);
    const before = Math.min(knee / beforeLength, 1),
      after = Math.min(knee / afterLength, 0.5);
    const x = center.x - (center.x - previous.x) * before;
    const y = center.y - (center.y - previous.y) * before;
    const endX = center.x + (next.x - center.x) * after;
    const endY = center.y + (next.y - center.y) * after;
    const midX = (x + center.x + endX) / 3 - x,
      midY = (y + center.y + endY) / 3 - y;
    const dx = endX - x,
      dy = endY - y;
    const a = (dy / dx - midY / midX) / (dx - midX);
    segments.push({ x, y, a, b: midY / midX - a * midX });
    center.x = endX;
    center.y = endY;
  }
  segments.push({ ...points.at(-1)!, a: 0, b: 0 });
  const gain = args[2] === undefined ? 0 : numeric(args[2], "compand gain");
  const initial = args[3] === "-inf" ? -Infinity : args[3] === undefined ? 0 : numeric(args[3], "initial volume");
  const delay = Math.floor(
    (args[4] === undefined ? 0 : numeric(args[4], "delay")) * pcm.sampleRate
  );
  if (initial > 0 || delay < 0 || !Number.isFinite(10 ** (gain / 20)))
    throw new Error("Invalid compand gain or delay");
  check(delay);
  charge(length * pcm.channels.length * (segments.length + 1) +
    Math.min(length, delay) * pcm.channels.length);
  signal?.throwIfAborted();
  charge(0);
  const envelopeCount = Math.min(times.length / 2, pcm.channels.length);
  const envelopes = memory.allocate(envelopeCount * 8, () => new Float64Array(envelopeCount)).fill(10 ** (initial / 20));
  const gains = memory.allocate(envelopes.length * 8, () => new Float64Array(envelopes.length));
  const output = pcm.channels.map(() => memory.allocate(length * 8, () => new Float64Array(length)));
  for (let i = 0; i < length; i++) {
    if (i % 1024 === 0) { signal?.throwIfAborted(); charge(0); }
    for (let c = 0; c < envelopes.length; c++) {
      const level =
        envelopes.length === 1
          ? pcm.channels.reduce((max, channel) => Math.max(max, Math.abs(channel[i]!)), 0)
          : Math.abs(pcm.channels[c]![i]!);
      const delta = level - envelopes[c]!;
      envelopes[c] = envelopes[c]! + delta * times[2 * c + (delta > 0 ? 0 : 1)]!;
      const db = Math.max(segments[0]!.x, 20 * Math.log10(envelopes[c]!));
      let s = 0;
      while (s + 1 < segments.length && db > segments[s + 1]!.x) {
        if (++s % 1024 === 0) { signal?.throwIfAborted(); charge(0); }
      }
      const segment = segments[s]!,
        offset = db - segment.x;
      gains[c] = 10 ** ((gain + segment.y + offset * (segment.a * offset + segment.b)) / 20);
    }
    // compand.c casts each emission to signed PCM32 without rounding. Keep
    // envelope/gain state floating and leave clipping to the effect pipeline.
    if (i >= delay)
      for (let c = 0; c < output.length; c++)
        output[c]![i - delay] =
          Math.trunc(pcm.channels[c]![i - delay]! * gains[envelopes.length === 1 ? 0 : c]! * 2 ** 31) / 2 ** 31;
  }
  for (let c = 0; c < output.length; c++)
    for (let i = Math.max(0, length - delay); i < length; i++) {
      if (i % 1024 === 0) { signal?.throwIfAborted(); charge(0); }
      output[c]![i] = Math.trunc(pcm.channels[c]![i]! * gains[envelopes.length === 1 ? 0 : c]! * 2 ** 31) / 2 ** 31;
    }
  signal?.throwIfAborted();
  charge(0);
  releaseState();
  memory.free([envelopes, gains]);
  return { ...pcm, channels: output };
}

export function silenceAudio(
  pcm: PcmAudio,
  args: readonly string[],
  check: (frames: number, channels?: number) => void,
  charge: (work: number) => void,
  signal?: AbortSignal,
  memory = new AudioMemory()
): { pcm: PcmAudio; consumed: number; stopped: boolean } {
  let index = 0;
  const leave = args[index] === "-l";
  if (leave) index++;
  const periods = (label: string) => {
    const value = numeric(args[index++], label);
    if (!Number.isSafeInteger(value)) throw new Error(`Invalid ${label}`);
    return value;
  };
  const duration = () => {
    const frames = Math.round(seconds(args[index++], pcm.sampleRate) * pcm.sampleRate);
    check(frames);
    return Math.max(1, frames);
  };
  const threshold = () => {
    const text = args[index++] ?? "";
    const unit = text.slice(-1);
    const value = numeric(
      unit === "%" || unit === "d" ? text.slice(0, -1) : text,
      "silence threshold"
    );
    if (unit === "d" ? value >= 0 : value < 0 || value > 100)
      throw new Error("Invalid silence threshold");
    return unit === "d" ? 10 ** (value / 20) : value / 100;
  };
  const above = periods("above periods");
  if (above < 0) throw new Error("Negative above periods");
  const startDuration = above ? duration() : 1;
  const startThreshold = above ? threshold() : 0;
  const below = index < args.length ? periods("below periods") : undefined;
  const stopDuration = below !== undefined ? duration() : 1;
  const stopThreshold = below !== undefined ? threshold() : 0;
  if (index < args.length) throw new Error("Unexpected silence argument");
  const windowLength = Math.max(1, Math.floor((pcm.sampleRate / 50) * pcm.channels.length));
  const length = pcm.channels[0]!.length;
  const samples = length * pcm.channels.length;
  // Retain input, an output buffer, and the interleaved RMS window together.
  check(2 * samples + windowLength, 1);
  // Window initialization, output initialization, two RMS passes, and copying.
  charge(windowLength + 4 * samples);
  const blockFrames = Math.max(1, Math.floor(1024 / pcm.channels.length));
  const window = memory.allocate(windowLength * 8, () => new Float64Array(windowLength));
  const output = pcm.channels.map((ch) => memory.allocate(ch.length * 8, () => new Float64Array(ch.length)));
  let sum = 0,
    windowIndex = 0,
    written = 0,
    trimming = above > 0;
  let held = 0,
    found = 0,
    stopped = false,
    consumed = pcm.channels[0]!.length;
  const copy = (start: number, end: number) => {
    for (let c = 0; c < output.length; c++)
      for (let frame = start; frame < end; frame++) {
        if ((frame - start) % 1024 === 0) { signal?.throwIfAborted(); charge(0); }
        output[c]![written + frame - start] = pcm.channels[c]![frame]!;
      }
    written += end - start;
  };
  for (let i = 0; i < length; i++) {
    if (i % blockFrames === 0) { signal?.throwIfAborted(); charge(0); }
    const thresholdValue = trimming ? startThreshold : stopThreshold;
    let anyAbove = false,
      allAbove = true;
    for (const channel of pcm.channels) {
      const level = Math.sqrt(
        Math.max(0, sum - window[windowIndex]! + channel[i]! ** 2) / windowLength
      );
      anyAbove ||= level > thresholdValue;
      allAbove &&= level > thresholdValue;
    }
    for (const channel of pcm.channels) {
      sum -= window[windowIndex]!;
      window[windowIndex] = channel[i]! ** 2;
      sum += window[windowIndex]!;
      windowIndex = (windowIndex + 1) % windowLength;
    }
    if (trimming) {
      if (anyAbove) {
        if (++held >= startDuration) {
          if (++found >= Math.max(1, above)) {
            copy(i + 1 - held, i + 1);
            trimming = false;
            found = 0;
          }
          held = 0;
        }
      } else held = 0;
    } else if (below === undefined || allAbove) {
      if (held && !leave) copy(i - held, i);
      held = 0;
      copy(i, i + 1);
    } else {
      if (leave) copy(i, i + 1);
      if (++held >= stopDuration) {
        if (++found >= Math.abs(below)) {
          held = 0;
          if (below >= 0) {
            stopped = true;
            consumed = i + 1;
            break;
          }
          trimming = true;
          found = 0;
          sum = 0;
          windowIndex = 0;
          charge(windowLength);
          for (let offset = 0; offset < windowLength; offset += 1024) {
            signal?.throwIfAborted();
            charge(0);
            window.fill(0, offset, offset + 1024);
          }
        } else {
          if (!leave) copy(i + 1 - held, i + 1);
          held = 0;
        }
      }
    }
  }
  signal?.throwIfAborted();
  charge(0);
  if (!stopped && !trimming && held && !leave) copy(length - held, length);
  return { pcm: { ...pcm, channels: output.map((ch) => ch.subarray(0, written)) }, consumed, stopped };
}
