import type { ByteSource } from 'safe-bash-contracts/io';
import type { Arguments } from './argv.js';
import { unsigned } from './argv.js';
import { Budget, Bytes, XanError } from './budget.js';
import { cellText, emitted, textRow } from './cells.js';
import type { RecordRow, Scanner } from './csv.js';
import type { InputScope } from './io.js';
import { parseSelection, resolveSelection } from './selector.js';
import { SearchMatcher, byteString, type SearchPattern } from './search-matcher.js';
import type { Writer } from './writer.js';

async function validate(args: Arguments, budget: Budget): Promise<void> {
  const options = args.options!;
  const modes = ['exact', 'regex', 'empty', 'non-empty', 'url-prefix', 'levenshtein', 'damerau-levenshtein'];
  const actions = ['replace', 'replacement-column', 'highlight', 'count', 'flag', 'breakdown', 'unique-matches'];
  const action = actions.some(name => options.has(name));
  if (modes.filter(name => options.has(name)).length > 1) throw new XanError('conflicting search modes');
  if (actions.filter(name => options.has(name)).length > 1) throw new XanError('conflicting search actions');
  if (action && ['before-context', 'after-context', 'every-column', 'invert-match'].some(name => options.has(name))) throw new XanError('search actions cannot use context, --every-column or --invert-match');
  if (options.has('keep-unmatched') && !action) throw new XanError('--keep-unmatched requires a search action');
  if (options.has('overlapping') && !['count', 'breakdown', 'unique-matches'].some(name => options.has(name))) throw new XanError('--overlapping requires --count, --breakdown or --unique-matches');
  if (options.has('ignore-case') && options.has('url-prefix')) throw new XanError('--url-prefix cannot use --ignore-case');
  if (options.has('limit') && await unsigned(options.get('limit')!, '--limit', budget) === 0n) throw new XanError('--limit must be positive');
  const noPattern = options.has('empty') || options.has('non-empty');
  if (noPattern && (options.has('patterns') || options.has('pattern-file') || args.patterns?.length)) throw new XanError('empty/non-empty search does not accept patterns');
  if (options.has('patterns') && options.has('pattern-file') || (options.has('patterns') || options.has('pattern-file')) && args.patterns?.length) throw new XanError('conflicting pattern sources');
  if (options.has('patterns') && options.get('patterns') === '-' && args.inputs.includes('-')) throw new XanError('stdin may appear only once');
  for (const name of ['pattern-column', 'replacement-column', 'name-column']) {
    if (options.has(name) && (!options.has('patterns') || name !== 'pattern-column' && !options.has('pattern-column'))) throw new XanError(`--${name} requires --patterns and a pattern column`);
  }
  for (const name of ['levenshtein', 'damerau-levenshtein']) if (options.has(name)) {
    const distance = await unsigned(options.get(name)!, `--${name}`, budget);
    if (distance === 0n || distance > 5n) throw new XanError(`--${name} must be between 1 and 5`);
  }
  for (const name of ['before-context', 'after-context']) if (options.has(name)) budget.bound('maxLastRows', Number(await unsigned(options.get(name)!, `--${name}`, budget)));
}

async function patterns(args: Arguments, scope: InputScope, budget: Budget): Promise<SearchPattern[]> {
  const options = args.options!, result: SearchPattern[] = [];
  const add = (text: string, name = text, replacement?: string): void => {
    budget.add('maxSelectorNodes', 1);
    const size = (text.length + name.length + (replacement?.length ?? 0)) * 2 + 64;
    budget.hold(size); scope.own(() => budget.release(size));
    result.push({ text, name, ...(replacement !== undefined ? { replacement } : {}) });
  };
  if (options.has('patterns')) {
    budget.bound('maxInputFiles', args.inputs.length + 1);
    const scanner = scope.open(options.get('patterns')!, args);
    try {
      if (options.has('pattern-column')) {
        const header = await scanner.next();
        try {
          const columns: number[] = [];
          for (const name of ['pattern-column', 'name-column', 'replacement-column']) {
            if (!options.has(name)) { columns.push(-1); continue; }
            const selection = await resolveSelection(await parseSelection(options.get(name)!, budget), header?.cells.map(cell => cell.decoded.view()) ?? [], false, budget);
            if (selection.length !== 1) throw new XanError(`--${name} must select one column`);
            columns.push(selection[0]!);
          }
          for (let row = await scanner.next(); row; row = await scanner.next()) {
            try {
              if (row.width !== header?.width) throw new XanError('inconsistent pattern CSV field count');
              const text = cellText(row.cells[columns[0]!]!.decoded.view(), budget);
              add(text, columns[1]! < 0 ? text : cellText(row.cells[columns[1]!]!.decoded.view(), budget), columns[2]! < 0 ? undefined : cellText(row.cells[columns[2]!]!.decoded.view(), budget));
            } finally { row.free(); }
          }
        } finally { header?.free(); }
      } else {
        const bytes = new Bytes(budget);
        try {
          for await (const chunk of scanner.raw()) for (const byte of chunk) {
            if (byte === 10) {
              if (bytes.at(bytes.length - 1) === 13) bytes.pop();
              add(cellText(bytes.view(), budget)); bytes.free();
            } else { const pending = bytes.push(byte); if (pending) await pending; }
            const pending = budget.checkpoint(); if (pending) await pending;
          }
          if (bytes.length) add(cellText(bytes.view(), budget));
        } finally { bytes.free(); }
      }
    } finally { await scanner.close(); }
  } else if (options.has('pattern-file')) {
    budget.bound('maxInputFiles', args.inputs.length + 1);
    const text = await scope.expression(options.get('pattern-file')!);
    add(options.has('regex') ? text : text.trim());
  } else if (args.operand !== undefined) {
    add(args.operand);
    for (const text of args.patterns ?? []) add(text);
  }
  return result;
}

export async function prepareSearchRows(args: Arguments, scope: InputScope, budget: Budget, writer: Writer): Promise<ByteSource> {
  await validate(args, budget);
  const queries = await patterns(args, scope, budget);
  const matcher = new SearchMatcher(args, queries, budget);
  scope.own(() => matcher.close());
  await matcher.prepare();
  const scanner = scope.open(args.inputs[0]!, args);
  const first = await scanner.next();
  if (first) scope.own(first.free);
  const selected = await resolveSelection(await parseSelection(args.selection, budget), first?.cells.map(cell => cell.decoded.view()) ?? [], args.noHeaders, budget);
  return searchRows(args, scanner, first, selected, queries, matcher, budget, writer);
}

async function* searchRows(args: Arguments, scanner: Scanner, first: RecordRow | undefined, selected: number[], queries: SearchPattern[], matcher: SearchMatcher, budget: Budget, writer: Writer): ByteSource {
  const options = args.options!;
  const names = [...new Set(queries.map(query => query.name))];
  const before = Number(options.get('before-context') ?? 0), after = Number(options.get('after-context') ?? 0);
  const limit = options.has('limit') ? await unsigned(options.get('limit')!, '--limit', budget) : undefined;
  const buffer: RecordRow[] = [];
  let following = 0, matches = 0n;
  const added = options.get('count') ?? options.get('flag') ?? options.get('unique-matches');
  if (!args.noHeaders && first) yield* textRow([...first.cells.map(cell => cell.decoded.view()), ...(added !== undefined ? [added] : options.has('breakdown') ? names : [])], writer, budget);
  try {
    for (let row = args.noHeaders ? first : await scanner.next(); row; row = await scanner.next()) {
      let retained = false;
      let held = 0;
      const hold = (bytes: number): void => { budget.hold(bytes); held += bytes; };
      try {
        if (row.width !== first?.width) throw new XanError(`CSV error: record ${row.number}: inconsistent field count`);
        hold(row.width * 32 + queries.length * 32);
        const output: (Uint8Array | string)[] = row.cells.map(cell => cell.decoded.view());
        const counts = queries.map(() => 0);
        let matching = options.has('every-column'), total = 0;
        const replacing = options.has('replace') || options.has('replacement-column') || options.has('highlight');
        for (const column of selected) {
          const bytes = row.cells[column]!.decoded.view();
          let found = false, cursor = 0, changed = '';
          if (replacing) hold(bytes.length * 2);
          const text = replacing ? await byteString(bytes, budget) : '';
          for await (const match of matcher.matches(bytes, options.has('overlapping'))) {
            found = true; total++; counts[match.pattern] = (counts[match.pattern] ?? 0) + 1;
            if (replacing) {
              const tag = options.get('highlight-tag') ?? 'em';
              const replacement = options.has('highlight') ? `<${tag}>` : options.get('replace') ?? queries[match.pattern]?.replacement ?? '';
              const encoded = await budget.encode(replacement);
              let value: string;
              try { value = await byteString(encoded, budget); }
              finally { budget.release(encoded.length); }
              let fragment: string;
              if (options.has('highlight')) {
                const closing = await budget.encode(`</${tag}>`);
                try { fragment = value + text.slice(match.start, match.end) + await byteString(closing, budget); }
                finally { budget.release(closing.length); }
              } else fragment = matcher.replacement(match, text, value);
              const prefix = text.slice(cursor, match.start);
              hold((prefix.length + fragment.length) * 2);
              changed += prefix + fragment; cursor = match.end;
            } else if (!['count', 'breakdown', 'unique-matches'].some(name => options.has(name))) break;
          }
          matching = options.has('every-column') ? matching && found : matching || found;
          if (replacing && found) {
            hold((text.length - cursor) * 2); changed += text.slice(cursor);
            hold(changed.length);
            const value = new Uint8Array(changed.length);
            for (let i = 0; i < changed.length; i++) { budget.work(); value[i] = changed.charCodeAt(i); const pending = budget.checkpoint(); if (pending) await pending; }
            output[column] = value;
          }
        }
        if (options.has('invert-match')) matching = !matching;
        if (options.has('count')) output.push(String(total));
        if (options.has('flag')) output.push(String(matching));
        if (options.has('breakdown') || options.has('unique-matches')) {
          const grouped = new Map(names.map(name => [name, 0]));
          queries.forEach((query, index) => { budget.work(); grouped.set(query.name, grouped.get(query.name)! + counts[index]!); });
          if (options.has('breakdown')) for (const count of grouped.values()) output.push(String(count));
          else {
            const found = [...grouped].filter(([, count]) => count > 0).map(([name]) => name);
            output.push(!found.length ? '' : options.has('sep') ? found.join(options.get('sep')) : JSON.stringify(found));
          }
        }
        if (matching) {
          for (const previous of buffer) yield* emitted(await writer.row(previous.cells), budget);
          for (const previous of buffer) { previous.free(); budget.release(32); }
          buffer.length = 0;
          yield* textRow(output, writer, budget);
          following = after;
          matches++;
          if (limit !== undefined && matches >= limit) break;
        } else if (options.has('flag') || options.has('keep-unmatched')) yield* textRow(output, writer, budget);
        else if (following > 0) { yield* emitted(await writer.row(row.cells), budget); following--; }
        else if (before > 0) {
          if (buffer.length === before) { buffer.shift()!.free(); budget.release(32); }
          budget.hold(32); buffer.push(row); retained = true;
        }
      } finally { budget.release(held); if (!retained) row.free(); }
    }
  } finally { for (const row of buffer) { row.free(); budget.release(32); } }
}
