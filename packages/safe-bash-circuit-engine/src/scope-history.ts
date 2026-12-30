import type { Circuit, CircuitState, ScopeSample, ScopeState, ScopeValues } from "./types.js";
import { scopeMeasurement } from "./scope-measurement.js";

export class ScopeHistory {
  readonly workPerStep: number;
  private histories: { completed: readonly ScopeSample[]; pending?: ScopeSample; count: number; means: Map<number, number[]> }[];
  private samples = 0;
  private intervals = 0;

  constructor(private readonly circuit: Circuit, private readonly limit: number) {
    this.histories = (circuit.scopes ?? []).map(() => ({ completed: [], count: 0, means: new Map() }));
    this.workPerStep = (circuit.scopes ?? []).reduce((sum, scope) => sum + scope.plots.length * (scope.plots.some(plot => plot.flags & 1) ? 4 : 1), 0);
  }

  reset(): void {
    this.histories = (this.circuit.scopes ?? []).map(() => ({ completed: [], count: 0, means: new Map() }));
    this.samples = 0; this.intervals = 0;
  }

  record(state: CircuitState, start: number): void {
    const scopes = this.circuit.scopes ?? [];
    const added = scopes.reduce((sum, scope, index) => {
      const history = this.histories[index]!;
      return sum + (!history.pending && history.completed.length < 1024 ? scope.plots.length * (scope.plots.some(plot => plot.flags & 1) ? 4 : 1) : 0);
    }, 0);
    if (this.samples + added > this.limit) throw new Error("circuit scope sample limit exceeded");
    this.samples += added;
    this.intervals++;
    for (const [index, scope] of scopes.entries()) {
      if (!scope.plots.length) continue;
      const history = this.histories[index]!, previous = history.pending;
      const values = Object.freeze(scope.plots.map(plot => scopeMeasurement(this.circuit.elements[plot.element]!, state.elements[plot.element]!, plot.value).value));
      if (!values.every(Number.isFinite)) throw new Error("non-finite scope measurement");
      const aggregate = (values: readonly number[], previous?: ScopeValues): ScopeValues => Object.freeze({ values,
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
      if (!previous && history.completed.length === 1024) history.completed = Object.freeze(history.completed.slice(1));
      if (++history.count >= scope.speed) {
        history.completed = Object.freeze([...history.completed, sample]);
        delete history.pending; history.count = 0;
      } else history.pending = sample;
    }
  }

  snapshot(): readonly ScopeState[] {
    // Completed buckets and the partial bucket are immutable. Capture their
    // references now, materializing the combined array only when it is read.
    return Object.freeze(this.histories.map(({ completed, pending }) => {
      let samples: readonly ScopeSample[] | undefined;
      return Object.freeze({ get samples() { return samples ??= pending ? Object.freeze([...completed, pending]) : completed; } });
    }));
  }
}
