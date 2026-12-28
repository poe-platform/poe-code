import { transformParameter } from './transform.js';
import { RustQuoter } from 'safe-bash-command-printf/printf-quote';
import { isArrayVariable, orderedElements, sampleDynamic, type Variable, type VariableState } from './variable.js';
import { joinValues, sliceValue, valueBytes, equalValues, type Value } from './value.js';

// Bash attribute bits: lowercase=1, uppercase=2, capitalization=4.
export const caseAttributes = [null, 'l', 'u', 'lu', 'c', 'cl', 'cu', 'clu'] as const;
export type CaseAttribute = Exclude<typeof caseAttributes[number], null>;

function quoteDeclaration(value: Value, unicode: boolean, style: 'double' | 'key' | 'single', work: (amount: number) => void): Value {
  work(value.length + 1);
  const input = valueBytes(value), chunks: Value[] = [], quoter = new RustQuoter(unicode, style);
  try {
    for (let offset = 0; offset < input.length;) {
      const read = quoter.scan(input.subarray(offset)); work(read); offset += read;
    }
    let offset = 0;
    do {
      const chunk = quoter.render(input.subarray(offset));
      work(chunk.read + chunk.bytes.length); chunks.push(Array.from(chunk.bytes)); offset += chunk.read;
    } while (offset < input.length);
    return joinValues(chunks);
  } finally { quoter.close(); }
}

export function formatDeclaration(name: Value, variable: Variable, exported: boolean, unicode: boolean, format: 'declaration' | 'assignment', work: (amount: number) => void, integer = false, readonly = false, nameref = false, traced = false, environment?: VariableState, caseAttribute: CaseAttribute | null = null): Value {
  work(name.length + 1);
  if (typeof variable === 'object' && !Array.isArray(variable) && format === 'assignment' && (variable.kind === 'random' && variable.value === '' || (variable.kind === 'srandom' || variable.kind === 'epoch-seconds' || variable.kind === 'epoch-realtime') && variable.value === undefined)) return '';
  if (typeof variable === 'object' && !Array.isArray(variable) && (variable.kind === 'random' || variable.kind === 'srandom' || variable.kind === 'seconds') && format === 'declaration') { integer = true; sampleDynamic(variable, environment); }
  if (typeof variable === 'object' && !Array.isArray(variable) && (variable.kind === 'epoch-seconds' || variable.kind === 'epoch-realtime') && format === 'declaration') sampleDynamic(variable, environment);
  const array = isArrayVariable(variable);
  const attributes = (array ? variable.kind === 'indexed' ? 'a' : 'A' : '') + (integer ? 'i' : '') + (nameref ? 'n' : '') + (readonly ? 'r' : '') + (traced ? 't' : '') + (exported ? 'x' : '') + (caseAttribute ?? '');
  const prefix = format === 'declaration' ? joinValues([`declare -${attributes || '-'} `, name]) : name;
  if (typeof variable === 'object' && !Array.isArray(variable) && (variable.kind === 'unset' || variable.unassigned)) return format === 'declaration' ? joinValues([prefix, '\n']) : '';
  if (!array) {
    const value = typeof variable === 'object' && !Array.isArray(variable) && (variable.kind === 'random' || variable.kind === 'srandom' || variable.kind === 'seconds' || variable.kind === 'epoch-seconds' || variable.kind === 'epoch-realtime') ? variable.value ?? '' : typeof variable === 'object' && !Array.isArray(variable) && (variable.kind === 'shell-name' || variable.kind === 'command' || variable.kind === 'line' || variable.kind === 'subshell' || variable.kind === 'pid') ? variable.kind === 'pid' ? variable.value = variable.pid : variable.kind === 'subshell' ? variable.value = String(variable.level) : variable.kind === 'command' ? variable.value = variable.current : variable.value : variable as Value;
    const output = format === 'declaration' ? quoteDeclaration(value, unicode, 'double', work) : !value.length || equalValues(value, quoteDeclaration(value, unicode, 'key', work)) ? value : quoteDeclaration(value, unicode, 'single', work);
    return joinValues([prefix, '=', output, '\n']);
  }
  const elements = orderedElements(variable, work, environment).map(([key, value]) =>
    joinValues(['[', variable.kind === 'indexed' ? key : quoteDeclaration(key, unicode, 'key', work), ']=', variable.nullElements?.some(entry => { work(entry.length + key.length + 1); return equalValues(entry, key); }) ? '' : quoteDeclaration(value, unicode, 'double', work)]));
  return joinValues([prefix, '=(', joinValues(elements, ' '), variable.kind === 'associative' && elements.length ? ' )\n' : ')\n']);
}

export function formatAssignmentTransform(name: Value, values: Value[], declaration: { attributes: string; vector: boolean; keys?: Value[] }, unicode: boolean, work: (amount: number) => void): Value[] {
  const { attributes, vector, keys } = declaration;
  if (name === '@' || name === '*') return ['set --', ...values.map(value => transformParameter(value, '@Q', unicode, work))];
  const prefix = attributes ? joinValues([`declare -${attributes} `, name]) : name;
  work(prefix.length + values.length + 1);
  if (keys) {
    const variable: Variable = { kind: attributes.startsWith('a') ? 'indexed' : 'associative', elements: keys.map((key, index) => [key, values[index]!]) };
    const line = formatDeclaration(name, variable, attributes.includes('x'), unicode, 'declaration', work, attributes.includes('i'), attributes.includes('r'), false, attributes.includes('t'), undefined, attributes.includes('l') ? 'l' : attributes.includes('u') ? 'u' : attributes.includes('c') ? 'c' : null);
    return [joinValues([prefix, '=']), sliceValue(line, prefix.length + 1, -1)];
  }
  if (vector) return [prefix];
  return [values.length ? joinValues([prefix, '=', transformParameter(values[0]!, '@Q', unicode, work)]) : attributes ? prefix : ''];
}

export function formatArrayTransform(values: Value[], selection: { kind: 'indexed' | 'associative'; keys: Value[] }, operator: '@K' | '@k', unicode: boolean, work: (amount: number) => void): Value[] {
  work(values.length + selection.keys.reduce((size, key) => size + key.length + 1, 0));
  if (operator === '@k') {
    work(values.reduce((size, value) => size + value.length + 1, 0));
    return selection.keys.flatMap((key, index) => [key, values[index]!]);
  }
  const entries = selection.keys.map((key, index) => joinValues([
    selection.kind === 'indexed' ? key : quoteDeclaration(key, unicode, 'key', work),
    ' ', quoteDeclaration(values[index]!, unicode, 'double', work),
  ]));
  return [joinValues([joinValues(entries, ' '), selection.kind === 'associative' ? ' ' : ''])];
}


/** Recognize an array operand after brace expansion, splitting and globbing. */
export function expandedElement(value: Value, name: string): { key: Value; value: Value; append: boolean } | null {
  if (!equalValues(sliceValue(value, 0, name.length + 1), name + '[')) return null;
  let depth = 1, quote = '';
  for (let index = name.length + 1; index < value.length; index++) {
    const character = typeof value === 'string' ? value[index] : String.fromCharCode(value[index]!);
    if (character === '\\' && quote !== "'") { index++; continue; }
    if (quote) { if (character === quote) quote = ''; continue; }
    if (character === '"' || character === "'") { quote = character; continue; }
    if (character === '[') depth++;
    if (character !== ']' || --depth !== 0) continue;
    const append = sliceValue(value, index + 1, index + 2) === '+';
    const equals = index + (append ? 2 : 1);
    if (sliceValue(value, equals, equals + 1) !== '=') return null;
    return { key: sliceValue(value, name.length + 1, index), value: sliceValue(value, equals + 1), append };
  }
  return null;
}
