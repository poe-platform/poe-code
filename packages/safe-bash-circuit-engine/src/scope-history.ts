import type { Circuit, CircuitState, ScopeSample, ScopeState } from "./types.js";
import { scopeMeasurement } from "./scope-measurement.js";

export class ScopeHistory {
  private histories: { completed: readonly ScopeSample[]; pending?: ScopeSample; count: number }[];
  private samples = 0;

  constructor(private readonly circuit: Circuit, private readonly limit: number) {
    this.histories = (circuit.scopes ?? []).map(() => ({ completed: [], count: 0 }));
  }

  reset(): void {
    this.histories = (this.circuit.scopes ?? []).map(() => ({ completed: [], count: 0 }));
    this.samples = 0;
  }

  record(state: CircuitState, start: number): void {
    const scopes = this.circuit.scopes ?? [];
    const added = scopes.reduce((sum, scope, index) => {
      const history = this.histories[index]!;
      return sum + (!history.pending && history.completed.length < 1024 ? scope.plots.length : 0);
    }, 0);
    if (this.samples + added > this.limit) throw new Error("circuit scope sample limit exceeded");
    this.samples += added;
    for (const [index, scope] of scopes.entries()) {
      if (!scope.plots.length) continue;
      const history = this.histories[index]!, previous = history.pending;
      const values = Object.freeze(scope.plots.map(plot => scopeMeasurement(this.circuit.elements[plot.element]!, state.elements[plot.element]!, plot.value).value));
      if (!values.every(Number.isFinite)) throw new Error("non-finite scope measurement");
      const sample = Object.freeze({ start: previous?.start ?? start, time: state.time, values,
        minimum: previous ? Object.freeze(values.map((value, pin) => Math.min(value, previous.minimum[pin]!))) : values,
        maximum: previous ? Object.freeze(values.map((value, pin) => Math.max(value, previous.maximum[pin]!))) : values });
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
