import type { ByteSource } from "safe-bash-contracts/io";
import type { Arguments } from "./argv.js";
import { Budget, XanError } from "./budget.js";
import { arithmetic, decimalValue, numericResult, textRow } from "./cells.js";
import type { RecordRow } from "./csv.js";
import { expressions, truthy, type Evaluate, type Value } from "./expression.js";
import type { InputScope } from "./io.js";
import { parseSelection, resolveSelection } from "./selector.js";
import { boundedSort } from "./sort.js";
import type { Writer } from "./writer.js";

interface State {
  count: number; empty: number; sum: number | bigint; mean: number; m2: number; min: number | bigint; max: number | bigint;
  first?: Value; last?: Value; values: number[]; frequencies: Map<string, number>; held: number;
}

export async function* aggregateRows(args: Arguments, rows: AsyncGenerator<RecordRow>, header: RecordRow | undefined, scope: InputScope, budget: Budget, writer: Writer): ByteSource {
  const options = args.options!;
  const across = options.get("along-rows") ?? options.get("along-cols") ?? options.get("along-matrix");
  const selection = args.command === "groupby" ? args.rightSelection : across;
  const selected = selection === undefined ? [] : await resolveSelection(await parseSelection(selection, budget), header?.cells.map(cell => cell.decoded.view()) ?? [], args.noHeaders, budget);
  const specs: { name: string; input?: Evaluate }[] = [];
  let results: Value[] | undefined;
  const source = args.evaluateFile ? await scope.expression(args.operand!) : args.operand!;
  const projections = await expressions(source, header, args.noHeaders, budget, undefined, (name, inputs) => {
    if (!["count", "count_empty", "sum", "mean", "avg", "min", "max", "median", "first", "last", "var", "variance", "stddev", "cardinality", "mode", "lex_first", "lex_last"].includes(name)) return undefined;
    if (inputs.length > 1 || name !== "count" && inputs.length !== 1) throw new XanError(`${name} requires one expression`);
    const index = specs.length;
    budget.hold(64);
    specs.push({ name, ...(inputs[0] ? { input: inputs[0] } : {}) });
    return () => {
      if (!results) throw new XanError("cannot nest aggregate reducers");
      return results[index]!;
    };
  });
  if (!specs.length) throw new XanError("expected an aggregate call");
  if (options.has("along-cols") && projections.length !== 1) throw new XanError("--along-cols requires one aggregation expression");
  const create = (): State[] => {
    budget.hold(specs.length * 192);
    return specs.map(() => ({ count: 0, empty: 0, sum: 0n, mean: 0, m2: 0, min: Infinity, max: -Infinity, values: [], frequencies: new Map(), held: 192 }));
  };
  const hold = (state: State, size: number): void => { budget.hold(size); state.held += size; };
  const release = (states: State[]): void => { for (const state of states) budget.release(state.held); };
  const add = async (states: State[], row: RecordRow, column?: number): Promise<void> => {
    results = undefined;
    const temporary = row.cells.reduce((size, cell) => size + cell.decoded.length * 8, 64) * specs.length;
    budget.hold(temporary);
    try {
      for (let i = 0; i < specs.length; i++) {
        budget.work();
        const spec = specs[i]!, state = states[i]!;
        const value = spec.input ? spec.input(row, column) : 1;
        if (value === "" || value === null) { state.empty++; continue; }
        if (typeof value !== "string" && typeof value !== "number" && typeof value !== "bigint" && typeof value !== "boolean") throw new XanError("aggregate requires a scalar value");
        if (spec.name === "count" || spec.name === "count_empty") {
          if (truthy(value)) state.count++; else state.empty++;
          continue;
        }
        state.count++;
        if (["first", "last", "lex_first", "lex_last"].includes(spec.name)) {
          const slot = spec.name === "first" || spec.name === "lex_first" ? "first" : "last";
          const previous = state[slot];
          if (previous !== undefined && (spec.name === "first" || spec.name === "lex_first" && String(previous) <= String(value) || spec.name === "lex_last" && String(previous) >= String(value))) continue;
          const size = typeof value === "string" ? value.length * 2 : 8;
          hold(state, size);
          if (previous !== undefined) { const old = typeof previous === "string" ? previous.length * 2 : 8; state.held -= old; budget.release(old); }
          state[slot] = value;
        } else if (spec.name === "cardinality" || spec.name === "mode") {
          const key = String(value), count = state.frequencies.get(key) ?? 0;
          if (!count) hold(state, key.length * 2 + 64);
          state.frequencies.set(key, count + 1);
        } else {
          const number = typeof value === "number" || typeof value === "bigint" ? value : typeof value === "string" ? decimalValue(value, budget) : undefined;
          if (number === undefined) throw new XanError(`${spec.name} requires numeric values`);
          if (spec.name === "sum") state.sum = arithmetic(state.sum, number, '+');
          else if (spec.name === "min") { if (number < state.min) state.min = number; }
          else if (spec.name === "max") { if (number > state.max) state.max = number; }
          else {
            const floating = Number(number);
            const delta = floating - state.mean; state.mean += delta / state.count; state.m2 += delta * (floating - state.mean);
            if (spec.name === "median") { hold(state, 8); state.values.push(floating); }
          }
        }
        const checkpoint = budget.checkpoint(); if (checkpoint) await checkpoint;
      }
    } finally { budget.release(temporary); }
  };
  const finish = async (states: State[]): Promise<string[]> => {
    results = [];
    for (let i = 0; i < specs.length; i++) {
      const name = specs[i]!.name, state = states[i]!;
      budget.work();
      let value: Value;
      if (name === "count") value = BigInt(state.count);
      else if (name === "count_empty") value = BigInt(state.empty);
      else if (name === "sum") value = state.sum;
      else if (name === "cardinality") value = BigInt(state.frequencies.size);
      else if (!state.count) value = "";
      else if (name === "first" || name === "lex_first") value = state.first!;
      else if (name === "last" || name === "lex_last") value = state.last!;
      else if (name === "mode") {
        value = ""; let maximum = 0;
        for (const [key, count] of state.frequencies) { budget.work(); if (count > maximum) { maximum = count; value = key; } }
      } else if (name === "median") {
        await boundedSort(state.values, 8, budget, (a, b) => { budget.work(); return a - b; });
        const mid = Math.floor(state.values.length / 2);
        value = state.values.length % 2 ? state.values[mid]! : state.values[mid - 1]! / 2 + state.values[mid]! / 2;
      } else if (name === "min") value = state.min;
      else if (name === "max") value = state.max;
      else if (name === "var" || name === "variance") value = Math.max(0, state.m2 / state.count);
      else if (name === "stddev") value = Math.sqrt(Math.max(0, state.m2 / state.count));
      else value = state.mean;
      results.push(typeof value === "number" ? numericResult(value) : value);
    }
    return projections.map(projection => String(projection.evaluate(header!)));
  };
  const names = selected.map(index => args.noHeaders ? String(index) : header!.cells[index]!.decoded.view());
  const groups = new Map<string, { keys: Uint8Array[]; states: State[] }>();
  let held = 0;
  try {
    if (options.has("along-rows")) {
      if (!args.noHeaders) yield* textRow([...(header?.cells.map(cell => cell.decoded.view()) ?? []), ...projections.map(p => p.name)], writer, budget);
      for await (const row of rows) {
        const states = create();
        try {
          for (const column of selected) await add(states, row, column);
          yield* textRow([...row.cells.map(cell => cell.decoded.view()), ...await finish(states)], writer, budget);
        } finally { release(states); row.free(); }
      }
      return;
    }
    if (options.has("along-cols")) {
      for (const column of selected) groups.set(String(column), { keys: [], states: create() });
      yield* textRow(names, writer, budget);
    } else {
      if (args.command !== "groupby") groups.set("", { keys: [], states: create() });
      yield* textRow([...(args.command === "groupby" ? names : []), ...projections.map(p => p.name)], writer, budget);
    }
    for await (const row of rows) {
      try {
        if (options.has("along-cols")) {
          for (const column of selected) await add(groups.get(String(column))!.states, row, column);
        } else if (options.has("along-matrix")) {
          for (const column of selected) await add(groups.get("")!.states, row, column);
        } else if (args.command === "groupby") {
          const size = selected.reduce((size, index) => size + row.cells[index]!.decoded.length * 4 + 64, 64);
          budget.hold(size);
          let identity = "";
          for (const index of selected) {
            const bytes = row.cells[index]!.decoded.view(); identity += `${bytes.length}:`;
            for (const byte of bytes) { budget.work(); identity += String.fromCharCode(byte); }
            const checkpoint = budget.checkpoint(); if (checkpoint) await checkpoint;
          }
          let group = groups.get(identity);
          if (!group) {
            held += size;
            group = { keys: selected.map(index => row.cells[index]!.decoded.view().slice()), states: create() };
            groups.set(identity, group);
          } else budget.release(size);
          await add(group.states, row);
        } else await add(groups.get("")!.states, row);
      } finally { row.free(); }
    }
    if (options.has("along-cols")) {
      const values: string[] = [];
      for (const group of groups.values()) values.push(...await finish(group.states));
      yield* textRow(values, writer, budget);
    } else for (const group of groups.values()) yield* textRow([...group.keys, ...await finish(group.states)], writer, budget);
  } finally {
    for (const group of groups.values()) release(group.states);
    budget.release(held + selected.length * 8);
    await rows.return(undefined);
  }
}
