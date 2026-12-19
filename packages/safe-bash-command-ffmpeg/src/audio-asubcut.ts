import type { MediaBudgetTracker } from "@poe-code/mp4-ast";
import { yieldTurn } from "safe-bash-contracts/yield";
import { parseFilterExpressionSteps } from "./filter-expression.js";

export async function cutSubAudio(
  channels: readonly (Float32Array | Float64Array)[], sampleRate: number, filter: string,
  codec: string | undefined, budget: MediaBudgetTracker, signal?: AbortSignal,
  frames: readonly { start: number; end: number; pts: number; pos?: number | undefined }[] = [{ start: 0, end: channels[0]?.length ?? 0, pts: 0 }],
  commands: readonly { sample: number; action: string; expression: string }[] = []
): Promise<Float64Array[]> {
  async function evaluate(value: string, label: string, variables: Record<string, number>, registers?: Float64Array, randomStates?: BigUint64Array[]): Promise<number> {
    signal?.throwIfAborted();
    budget.allocateMemory(value.length * 2);
    const work = parseFilterExpressionSteps(value, label, variables, undefined, registers, randomStates, undefined, undefined, undefined, budget);
    try {
      let step = work.next();
      while (!step.done) {
        await yieldTurn(signal);
        signal?.throwIfAborted();
        budget.checkCpu();
        step = work.next();
      }
      return step.value;
    } finally {
      work.return(0);
      budget.releaseMemory(value.length * 2);
    }
  }
  const variables = { n: 0, t: 0, pos: NaN, w: 0, h: 0, NaN, NAN: NaN, nan: NaN, Infinity, INF: Infinity, inf: Infinity, PI: Math.PI, E: Math.E, PHI: (1 + Math.sqrt(5)) / 2 };
  let enable: string | undefined;
  const defaults = { cutoff: 20, order: 10, level: 1 };
  const options = { ...defaults };
  const ranges = { cutoff: [2, 200], order: [3, 20], level: [0, 1] };
  const readLevel = async (value: string): Promise<number> => {
    signal?.throwIfAborted();
    budget.checkCpu();
    budget.allocateMemory(value.length * 2);
    const expression = parseFilterExpressionSteps(value, "asubcut", {
      min: 0, max: 1, default: defaults.level, none: 0, all: -1
    });
    try {
      for (;;) {
        let step: IteratorResult<void, number>;
        try { step = expression.next(); }
        catch { return NaN; } // Invalid runtime expressions leave the level unchanged.
        if (step.done) return step.value;
        await yieldTurn(signal);
        signal?.throwIfAborted();
        budget.checkCpu();
      }
    } finally {
      expression.return(0);
      budget.releaseMemory(value.length * 2);
    }
  };
  const names = Object.keys(options) as (keyof typeof options)[];
  const argument = filter.includes("=") ? filter.slice(filter.indexOf("=") + 1) : "";
  for (const [index, option] of (argument ? argument.split(":") : []).entries()) {
    const separator = option.indexOf("=");
    const key = separator < 0 ? names[index] : option.slice(0, separator).trim() as keyof typeof options | "enable";
    const value = (separator < 0 ? option : option.slice(separator + 1)).trim();
    if (key === "enable") {
      budget.allocateMemory(80);
      const validationRandom: BigUint64Array[] = [];
      try {
        await evaluate(value, "asubcut enable", variables, new Float64Array(10), validationRandom);
      } finally {
        budget.releaseMemory(80 + validationRandom.reduce((sum, state) => sum + state.byteLength, 0));
      }
      enable = value;
      continue;
    }
    if (!key || !Object.hasOwn(options, key)) throw new Error(`asubcut: unsupported option ${key}`);
    const [min, max] = ranges[key];
    const number = await evaluate(value, `asubcut: invalid ${key}`, {
      min: min!, max: max!, default: defaults[key], none: 0, all: -1
    });
    if (!value || !Number.isFinite(number) || number < min! || number > max!) throw new Error(`asubcut: invalid ${key}`);
    // Integer AVOptions validate the range before rounding ties to even.
    options[key] = key === "order"
      ? (number % 1 === 0.5 ? 2 * Math.round(number / 2) : Math.round(number)) : number;
  }
  signal?.throwIfAborted();
  budget.allocateMemory(channels.reduce((sum, channel) => sum + channel.length * 8, 0));
  const output = channels.map(channel => Float64Array.from(channel));
  if (options.cutoff >= sampleRate / 2) return output;

  budget.allocateMemory(frames.length + 80);
  const enabled = new Uint8Array(frames.length);
  const registers = new Float64Array(10);
  const randomStates: BigUint64Array[] = [];
  for (const [n, frame] of frames.entries()) {
    if (n % 1024 === 0) { await yieldTurn(signal); signal?.throwIfAborted(); budget.checkCpu(); }
    if (enable === undefined) { enabled[n] = 1; continue; }
    variables.n = n;
    variables.t = frame.pts / sampleRate;
    variables.pos = frame.pos !== undefined && frame.pos >= 0 ? frame.pos : NaN;
    // Native evaluates generic timelines on consumption and before filter_frame.
    await evaluate(enable, "asubcut enable", variables, registers, randomStates);
    enabled[n] = Number(Math.abs(await evaluate(enable, "asubcut enable", variables, registers, randomStates)) >= 0.5);
  }

  // Butterworth high-pass sections, with a first-order section for odd orders.
  // Native PCM16 negotiation uses planar float, including float coefficients/state.
  const round = codec === "pcm_f64le" ? (value: number) => value : Math.fround;
  const k = Math.tan(Math.PI * options.cutoff / sampleRate);
  const sections: number[][] = [];
  if (options.order % 2) {
    const omega = 2 * k;
    const b0 = 2 / (2 + omega);
    sections.push([b0, -b0, 0, -(omega - 2) / (2 + omega), 0]);
  }
  for (let i = 0; i < Math.floor(options.order / 2); i++) {
    const q = 1 / (-2 * Math.cos(Math.PI * (2 * (i + 1) + options.order - 1) / (2 * options.order)));
    const norm = 1 / (1 + k / q + k * k);
    sections.push([norm, -2 * norm, norm, -2 * (k * k - 1) * norm, -(1 - k / q + k * k) * norm]);
  }
  let work = 0;
  for (const samples of output) {
    let level = options.level;
    let nextCommand = 0;
    for (const [section, coefficients] of sections.entries()) {
      const [b0, b1, b2, a1, a2] = coefficients.map(round);
      let state0 = 0;
      let state1 = 0;
      let frameIndex = 0;
      for (let i = 0; i < samples.length; i++) {
        if (++work % 1024 === 0) {
          await yieldTurn(signal);
          signal?.throwIfAborted();
          budget.checkCpu();
        }
        while (frameIndex + 1 < frames.length && i >= frames[frameIndex]!.end) frameIndex++;
        if (section === 0) while (nextCommand < commands.length && commands[nextCommand]!.sample <= i) {
          const command = commands[nextCommand++]!;
          if (++work % 1024 === 0) {
            await yieldTurn(signal);
            signal?.throwIfAborted();
            budget.checkCpu();
          }
          if (command.action !== "level") continue;
          const value = await readLevel(command.expression);
          if (Number.isFinite(value) && value >= 0 && value <= 1) level = value;
        }
        // Generic bypass preserves each section's history without consuming input.
        if (!enabled[frameIndex]) continue;
        const input = section === 0 ? round(round(samples[i]!) * level) : samples[i]!;
        const value = round(round(input * b0!) + state0);
        state0 = round(round(round(b1! * input) + state1) + round(a1! * value));
        state1 = round(round(b2! * input) + round(a2! * value));
        samples[i] = value;
      }
    }
  }
  budget.releaseMemory(frames.length + 80 + randomStates.reduce((sum, state) => sum + state.byteLength, 0));
  return output;
}
