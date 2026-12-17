import { escapeText } from 'safe-bash-contracts/escaping';
import type { ByteSource } from 'safe-bash-contracts/io';
import type { Arguments } from './argv.js';
import { unsigned } from './argv.js';
import { Budget } from './budget.js';
import type { RecordRow } from './csv.js';
import { boundedSort } from './sort.js';
import { cellText, compareBytes, textRow, decimalNumber, emitted } from './cells.js';
import { parseSelection, resolveSelection } from './selector.js';
import { StatisticsSketch } from './statistics-sketch.js';
import type { Writer } from './writer.js';

export async function* summarize(args: Arguments, rows: AsyncGenerator<RecordRow>, first: RecordRow | undefined, selected: number[], budget: Budget, writer: Writer): ByteSource {
  const options = args.options!;
  const frequency = args.command === 'freq';
  const report = options.has('report');
  const quartiles = options.has('quartiles') || options.has('all') && !frequency || report;
  const cardinality = options.has('cardinality') || options.has('all') && !frequency || report;
  const approximate = options.has('approx');
  const groupColumns = options.has('groupby') ? await resolveSelection(await parseSelection(options.get('groupby')!, budget), first?.cells.map(cell => cell.decoded.view()) ?? [], args.noHeaders, budget) : [];
  if (groupColumns.length && !options.has('select')) selected = selected.filter(index => !groupColumns.includes(index));
  let held = 0;
  const hold = (size: number): void => { budget.hold(size); held += size; };
  const release = (size: number): void => { budget.release(size); held -= size; };
  const createStates = () => {
    hold(selected.length * (256 + (approximate ? 1024 + 2048 * 8 : 0)));
    return selected.map(() => ({ count: 0, empty: 0, numeric: 0, sum: 0, mean: 0, m2: 0,
      min: Infinity, max: -Infinity, minLength: Infinity, maxLength: 0,
      first: undefined as Uint8Array | undefined, last: undefined as Uint8Array | undefined,
      types: new Set<string>(), frequencies: new Map<string, { bytes: Uint8Array; count: number }>(),
      numbers: [] as number[], sketch: approximate ? new StatisticsSketch(budget) : undefined }));
  };
  const groups = new Map<string, { keys: Uint8Array[]; states: ReturnType<typeof createStates> }>();
  if (!groupColumns.length) groups.set('', { keys: [], states: createStates() });
  try {
    for await (const row of rows) {
      try {
        let identity = '';
        const keySize = groupColumns.reduce((size, column) => size + row.cells[column]!.decoded.length * 4 + 64, 0);
        hold(keySize);
        for (const column of groupColumns) {
          const bytes = row.cells[column]!.decoded.view(); identity += `${bytes.length}:`;
          for (const byte of bytes) { budget.work(); identity += String.fromCharCode(byte); }
          const checkpoint = budget.checkpoint(); if (checkpoint) await checkpoint;
        }
        let group = groups.get(identity);
        if (!group) { group = { keys: groupColumns.map(column => row.cells[column]!.decoded.view().slice()), states: createStates() }; groups.set(identity, group); }
        else release(keySize);
        for (let j = 0; j < selected.length; j++) {
          budget.work();
          const state = group.states[j]!, bytes = row.cells[selected[j]!]!.decoded.view();
          state.minLength = Math.min(state.minLength, bytes.length); state.maxLength = Math.max(state.maxLength, bytes.length);
          if ((frequency && (!options.has('no-extra') || bytes.length)) || cardinality && bytes.length) {
            const size = bytes.length * 4 + 64;
            hold(size);
            let key = '';
            for (let i = 0; i < bytes.length; i++) { budget.work(); key += String.fromCharCode(bytes[i]!); if ((i & 1023) === 0) { const c = budget.checkpoint(); if (c) await c; } }
            const existing = state.frequencies.get(key);
            if (existing) { existing.count++; release(size); }
            else state.frequencies.set(key, { bytes: bytes.slice(), count: 1 });
          }
          if (frequency) continue;
          if (!bytes.length) { state.empty++; state.types.add('empty'); }
          else {
            state.count++;
            state.sketch?.addBytes(bytes);
            if (!state.first || await compareBytes(bytes, state.first, budget) < 0) {
              hold(bytes.length); if (state.first) release(state.first.length); state.first = bytes.slice();
            }
            if (!state.last || await compareBytes(bytes, state.last, budget) > 0) {
              hold(bytes.length); if (state.last) release(state.last.length); state.last = bytes.slice();
            }
          }
          budget.hold(bytes.length * 4);
          try {
            const text = cellText(bytes, budget), parsed = decimalNumber(text, budget);
            const numeric = parsed !== undefined, value = parsed ?? 0;
            if (numeric) {
              state.types.add(Number.isInteger(value) && !text.includes('.') && !text.toLowerCase().includes('e') ? 'int' : 'float');
              state.sum += value; state.min = Math.min(state.min, value); state.max = Math.max(state.max, value);
              state.sketch?.addNumber(value);
            } else if (text) state.types.add('string');
            if (numeric || (!bytes.length && options.has('nulls'))) {
              state.numeric++;
              const delta = value - state.mean; state.mean += delta / state.numeric; state.m2 += delta * (value - state.mean);
              if (quartiles) { hold(8); state.numbers.push(value); }
            }
          } finally { budget.release(bytes.length * 4); }
          const checkpoint = budget.checkpoint(); if (checkpoint) await checkpoint;
        }
      } finally { row.free(); }
    }
    const labels = frequency ? ['field', 'value', 'count'] : ['field', 'count', 'count_empty', 'type', 'types', 'sum', 'mean',
      ...(quartiles ? ['q1', 'median', 'q3', 'log_dist'] : []), 'variance', 'stddev', 'min', 'max',
      ...(approximate ? ['approx_cardinality', 'approx_q1', 'approx_median', 'approx_q3'] : []),
      ...(cardinality ? ['cardinality', 'mode', 'tied_for_mode'] : []), 'lex_first', 'lex_last', 'min_length', 'max_length'];
    if (!report) yield* textRow([...groupColumns.map(index => args.noHeaders ? String(index) : first!.cells[index]!.decoded.view()), ...labels], writer, budget);
    for (const group of groups.values()) for (let j = 0; j < selected.length; j++) {
      const state = group.states[j]!;
      const name = args.noHeaders ? String(selected[j]) : first!.cells[selected[j]!]!.decoded.view();
      if (frequency) {
        const limit = options.has('all') ? 0n : await unsigned(options.get('limit') ?? '10', '--limit', budget);
        budget.hold(state.frequencies.size * 32);
        try {
          const entries = [...state.frequencies.values()];
          await boundedSort(entries, 32, budget, async (a, b) => b.count - a.count || await compareBytes(a.bytes, b.bytes, budget));
          let remaining = 0;
          for (let i = 0; i < entries.length; i++) {
            budget.work(); const entry = entries[i]!;
            if (limit && BigInt(i) >= limit) { remaining += entry.count; continue; }
            yield* textRow([name, entry.bytes.length ? entry.bytes : '<empty>', String(entry.count)], writer, budget);
          }
          if (remaining && !options.has('no-extra')) yield* textRow([name, '<rest>', String(remaining)], writer, budget);
        } finally { budget.release(state.frequencies.size * 32); }
        continue;
      }
      const types = ['string', 'float', 'int', 'empty'].filter(type => state.types.has(type));
      const type = state.types.has('string') ? (state.types.has('int') || state.types.has('float') ? 'mixed' : 'string') : state.types.has('float') ? 'float' : state.types.has('int') ? 'int' : state.types.has('empty') ? 'empty' : '';
      const variance = state.numeric ? Math.max(0, state.m2 / state.numeric) : 0;
      const number = (value: number): string => state.numeric ? String(value) : '';
      const values: (string | Uint8Array)[] = [name, String(state.count), String(state.empty), type, types.join('|'), String(state.sum), number(state.mean)];
      if (quartiles) {
        await boundedSort(state.numbers, 8, budget, (a, b) => { budget.work(); return a - b; });
        const numbers = state.numbers;
        if (numbers.length < 2) values.push('', '', '', '');
        else {
          for (const p of [0.25, 0.5, 0.75]) {
            const index = (numbers.length - 1) * p, lower = Math.floor(index), fraction = index - lower;
            values.push(String(numbers[lower]! * (1 - fraction) + numbers[Math.ceil(index)]! * fraction));
          }
          const bins = new Array<number>(Math.min(10, numbers.length - 1)).fill(0);
          const min = numbers[0]!, width = numbers.at(-1)! - min;
          for (const n of numbers) { budget.work(); const index = width ? Math.min(bins.length - 1, Math.floor((n - min) / width * bins.length)) : 0; bins[index]!++; }
          const max = Math.log1p(Math.max(...bins));
          values.push(bins.map(n => n ? '▁▂▃▄▅▆▇'[Math.min(6, Math.floor(Math.log1p(n) / max * 7))]! : ' ').join(''));
        }
      }
      values.push(number(variance), number(Math.sqrt(variance)), Number.isFinite(state.min) ? String(state.min) : '', Number.isFinite(state.max) ? String(state.max) : '');
      if (state.sketch) values.push(...await state.sketch.results());
      if (cardinality) {
        let maximum = 0, tied = 0, mode: Uint8Array | string = '';
        for (const entry of state.frequencies.values()) {
          budget.work();
          if (entry.count > maximum) { maximum = entry.count; tied = 1; mode = entry.bytes; }
          else if (entry.count === maximum) tied++;
          const checkpoint = budget.checkpoint(); if (checkpoint) await checkpoint;
        }
        values.push(String(state.frequencies.size), mode, tied ? String(tied) : '');
      }
      values.push(state.first ?? '', state.last ?? '', Number.isFinite(state.minLength) ? String(state.minLength) : '', state.count + state.empty ? String(state.maxLength) : '');
      if (report) {
        const size = values.reduce<number>((sum, value) => sum + value.length * 16 + 128, 0);
        budget.hold(size);
        try {
          const text = values.map(value => escapeText(typeof value === 'string' ? value : cellText(value, budget), 'diagnostic'));
          yield* emitted(await writer.text(`${text[0]}\n${'─'.repeat(Math.min(72, Math.max(3, text[0]!.length)))}\n`), budget);
          for (let i = 1; i < labels.length; i++) yield* emitted(await writer.text(`${labels[i]!.padEnd(18)} ${text[i]}\n`), budget);
          yield* emitted(await writer.text('\n'), budget);
        } finally { budget.release(size); }
      } else yield* textRow([...group.keys, ...values], writer, budget);
    }
  } finally { budget.release(held + groupColumns.length * 8); }
}
