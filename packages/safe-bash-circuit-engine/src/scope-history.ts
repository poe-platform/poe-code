import type { Circuit, CircuitState, ScopeSample, ScopeState, ScopeValues } from "./types.js";
import { scopeMeasurement } from "./scope-measurement.js";

export class ScopeHistory {
  readonly workPerStep: number;
  private histories: { completed: readonly (readonly ScopeSample[])[]; length: number; pending?: ScopeSample; count: number; elapsed: number; means: Map<number, number[]>; ranges: number[][]; error: number }[];
  private samples = 0;
  private intervals = 0;

  constructor(private readonly circuit: Circuit, private readonly limit: number) {
    this.histories = (circuit.scopes ?? []).map(() => ({ completed: [], length: 0, count: 0, elapsed: 0, means: new Map(), ranges: [], error: 0 }));
    this.workPerStep = (circuit.scopes ?? []).reduce((sum, scope) => sum + scope.plots.length * (scope.plots.some(plot => plot.flags & 1) ? 4 : 1) * (scope.flags & 1024 ? 2 : 1) + (scope.flags & 64 ? 32 : 0), 0);
  }

  reset(): void {
    this.histories = (this.circuit.scopes ?? []).map(() => ({ completed: [], length: 0, count: 0, elapsed: 0, means: new Map(), ranges: [], error: 0 }));
    this.samples = 0; this.intervals = 0;
  }

  record(state: CircuitState, start: number, timeStep: number): void {
    const scopes = this.circuit.scopes ?? [];
    const measured = scopes.map((scope, index) => {
      const values = Object.freeze(scope.plots.map(plot => scopeMeasurement(this.circuit.elements[plot.element]!, state.elements[plot.element]!, plot.value).value));
      if (!values.every(Number.isFinite)) throw new Error("non-finite scope measurement");
      const history = this.histories[index]!;
      const ranges = values.map((v, i) => [Math.min(history.ranges[i]?.[0] ?? 0, v), Math.max(history.ranges[i]?.[1] ?? 0, v)]);
      const tail = history.completed.at(-1), middle = tail?.at(-1), first = tail?.at(-2) ?? history.completed.at(-2)?.at(-1);
      let error = Infinity;
      const channels = [scope.xy?.[0] ?? 0, scope.xy?.[1] ?? 1];
      if (scope.flags & 64 && first && middle && !scope.plots.some(p => p.flags & 1)
        && (scope.xy?.slice(2).every(channel => channel < 0 || values[channel] === middle.values[channel] && values[channel] === first.values[channel]) ?? true)
        && channels.every(channel => values[channel] !== undefined)) {
        const points = channels.map(channel => {
          const a = first.values[channel]!, b = middle.values[channel]!, c = values[channel]!;
          const range = ranges[channel]![1]! - ranges[channel]![0]! || 1;
          return { b: (b - a) / range, c: (c - a) / range, monotonic: (b - a) * (c - b) >= 0 };
        });
        const x = points[0]!, y = points[1]!;
        const length = x.c * x.c + y.c * y.c;
        const fraction = length ? (x.b * x.c + y.b * y.c) / length : 0;
        if (points.every(p => p.monotonic) && fraction >= 0 && fraction <= 1)
          error = history.error + Math.hypot(x.b - fraction * x.c, y.b - fraction * y.c);
      }
      // Preserve extrema and turns. The accumulated error bounds every omitted
      // point, not just the newest one, to 0.01% of the observed axis ranges.
      return { values, ranges, error, replace: error <= .0001 };
    });
    const added = scopes.reduce((sum, scope, index) => {
      const history = this.histories[index]!;
      return sum + (!measured[index]!.replace && !history.pending && history.length < (scope.flags & 64 ? 16384 : 1024) ? scope.plots.length * (scope.plots.some(plot => plot.flags & 1) ? 4 : 1) * (scope.flags & 1024 ? 2 : 1) : 0);
    }, 0);
    if (this.samples + added > this.limit) throw new Error("circuit scope sample limit exceeded");
    this.samples += added;
    this.intervals++;
    for (const [index, scope] of scopes.entries()) {
      if (!scope.plots.length) continue;
      const history = this.histories[index]!, previous = history.pending;
      const { values, ranges, error, replace } = measured[index]!;
      history.ranges = ranges;
      const aggregate = (values: readonly number[], previous?: ScopeValues): ScopeValues => Object.freeze({ values,
        ...(scope.flags & 1024 ? { average: previous?.average ? Object.freeze(values.map((value, pin) => previous.average![pin]! + (value - previous.average![pin]!) / (history.count + 1))) : values } : {}),
        minimum: previous ? Object.freeze(values.map((value, pin) => Math.min(value, previous.minimum[pin]!))) : values,
        maximum: previous ? Object.freeze(values.map((value, pin) => Math.max(value, previous.maximum[pin]!))) : values });
      let coupled: Readonly<Record<number, ScopeValues>> | undefined;
      if (scope.plots.some(plot => plot.flags & 1)) {
        const windows: Record<number, ScopeValues> = {};
        for (const size of [256, 512, 1024]) {
          let means = history.means.get(size);
          if (!means) { means = values.map(() => 0); history.means.set(size, means); }
          // Live step-response curves establish cumulative startup followed by
          // a mean with a 1.15-buffer time constant, including the saved speed.
          const weight = Math.min(this.intervals, 1.15 * size * scope.speed);
          const filtered = Object.freeze(values.map((value, pin) => {
            if (!(scope.plots[pin]!.flags & 1)) return value;
            means[pin] = means[pin]! + (value - means[pin]!) / weight;
            return value - means[pin]!;
          }));
          windows[size] = aggregate(filtered, previous?.coupled?.[size]);
        }
        coupled = Object.freeze(windows);
      }
      const sample = Object.freeze({ start: previous?.start ?? start, time: state.time, ...aggregate(values, previous),
        ...(coupled ? { coupled } : {}) });
      if (replace) {
        history.completed = [...history.completed.slice(0, -1), Object.freeze([...history.completed.at(-1)!.slice(0, -1), sample])];
        history.error = error;
        continue;
      }
      history.error = 0;
      if (!previous && history.length === (scope.flags & 64 ? 16384 : 1024)) {
        const first = history.completed[0]!;
        history.completed = first.length === 1 ? history.completed.slice(1) : [Object.freeze(first.slice(1)), ...history.completed.slice(1)];
        history.length--;
      }
      history.count++;
      const adaptive = Boolean((this.circuit.flags ?? 0) & 64) && !(scope.flags & 64);
      // Adaptive retries add solver steps, not horizontal scope pixels. Public
      // scope maxima advance at the imported maximum timestep times its speed.
      if (adaptive) history.elapsed += timeStep;
      if (adaptive ? history.elapsed >= scope.speed * this.circuit.timeStep : history.count >= (scope.flags & 64 ? 1 : scope.speed)) {
        if (adaptive) history.elapsed -= scope.speed * this.circuit.timeStep;
        // Immutable chunks bound append cost while old snapshots keep their data.
        const last = history.completed.at(-1);
        history.completed = last && last.length < 128
          ? [...history.completed.slice(0, -1), Object.freeze([...last, sample])]
          : [...history.completed, Object.freeze([sample])];
        history.length++;
        delete history.pending; history.count = 0;
      } else history.pending = sample;
    }
  }

  snapshot(): readonly ScopeState[] {
    // Completed buckets and the partial bucket are immutable. Capture their
    // references now, materializing the combined array only when it is read.
    return Object.freeze(this.histories.map(({ completed, pending }) => {
      let samples: readonly ScopeSample[] | undefined;
      return Object.freeze({ ...(pending ? { pending: true } : {}),
        get samples() { return samples ??= Object.freeze(pending ? [...completed.flat(), pending] : completed.flat()); } });
    }));
  }
}
