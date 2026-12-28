import { equalValues, valueBytes, type Value } from './value.js';

export interface ArrayVariable {
  kind: 'indexed' | 'associative';
  elements: [Value, Value][];
  unassigned?: true;
  callStack?: true;
  argumentStack?: { count: boolean; values: Value[] | null; read?: true };
  nullElements?: Value[];
  buckets?: number;
}
export type Variable = Value | ArrayVariable | { kind: 'random'; value: string; unassigned?: true; integer?: false } | { kind: 'seconds'; value: string; unassigned?: true; integer?: false } | { kind: 'srandom'; value?: Value; unassigned?: true; integer?: false } | { kind: 'epoch-seconds'; value?: string; unassigned?: true } | { kind: 'epoch-realtime'; value?: string; unassigned?: true } | { kind: 'shell-name'; value: Value; unassigned?: true } | { kind: 'unset' } | { kind: 'pid'; value: string; pid: string; exported?: string; unassigned?: true } | { kind: 'command'; value: Value; current: Value; unassigned?: true } | { kind: 'line'; value: string; unassigned?: true } | { kind: 'subshell'; value: string; level: number; unassigned?: true };
export type Variables = Record<string, Variable>;

/** Object keys retain byte names in a namespace shell source cannot spell. */
export function variableKey(name: Value): string {
  return typeof name === 'string' ? name : '\0' + JSON.stringify(name);
}

export function variableSpelling(key: string): Value {
  return key.startsWith('\0') ? JSON.parse(key.slice(1)) as Value : key;
}
export interface VariableState {
  random: { seed: number; last: number };
  seconds: { origin: number; initial: string };
}

export function isArrayVariable(value: Variable | undefined): value is ArrayVariable {
  return value !== undefined && typeof value === 'object' && !Array.isArray(value) && (value.kind === 'indexed' || value.kind === 'associative');
}

/** Bash's FNV-1 byte hash on the signed-char platforms used by the shell contract. */
export function associativeHash(key: Value): number {
  let hash = 2166136261;
  for (const byte of valueBytes(key)) hash = Math.imul(hash, 16777619) ^ (byte < 128 ? byte : byte - 256);
  return hash >>> 0;
}

function nextRandom(random: { seed: number; last: number }): string {
  let value: number;
  do {
    random.seed = ((random.seed || 123459876) * 16807) % 2147483647;
    value = ((random.seed >>> 16) ^ (random.seed & 65535)) & 32767;
  } while (value === random.last);
  random.last = value;
  return String(value);
}

/** Sampling updates the cached binding before an execution boundary can be exposed. */
export function sampleDynamic(variable: Extract<Variable, { kind: 'random' | 'srandom' | 'seconds' | 'epoch-seconds' | 'epoch-realtime' }>, environment?: VariableState): string {
  if (variable.kind === 'epoch-seconds') return variable.value = String(Math.floor(Date.now() / 1000));
  if (variable.kind === 'epoch-realtime') {
    const origin = performance.timeOrigin, milliseconds = Math.floor(origin);
    const microseconds = BigInt(milliseconds) * 1000n + BigInt(Math.floor((origin - milliseconds + performance.now()) * 1000));
    return variable.value = String(microseconds / 1000000n) + '.' + String(microseconds % 1000000n).padStart(6, '0');
  }
  delete variable.integer;
  return variable.value = variable.kind === 'seconds' ? String(BigInt.asIntN(64, BigInt(environment!.seconds.initial) + BigInt(Math.floor(Date.now() / 1000) - environment!.seconds.origin)))
    : variable.kind === 'random' ? nextRandom(environment!.random) : String(crypto.getRandomValues(new Uint32Array(1))[0]!);
}

export function orderedElements(value: Variable | undefined, work: (amount: number) => void, environment?: VariableState): [Value, Value][] {
  if (value !== undefined && typeof value === 'object' && !Array.isArray(value) && (value.kind === 'random' || value.kind === 'srandom' || value.kind === 'seconds' || value.kind === 'epoch-seconds' || value.kind === 'epoch-realtime')) { const sampled = sampleDynamic(value, environment); return value.unassigned ? [] : [['0', sampled]]; }
  if (value === undefined || typeof value === 'object' && !Array.isArray(value) && (value.kind === 'unset' || value.unassigned)) return [];
  if (typeof value === 'string' || Array.isArray(value)) return [['0', value]];
  if (value.kind === 'pid') return [['0', value.value = value.pid]];
  if (value.kind === 'subshell') return [['0', value.value = String(value.level)]];
  if (value.kind === 'command') return [['0', value.value = value.current]];
  if (value.kind === 'shell-name') return [['0', value.value]];
  if (value.kind === 'line') return [['0', value.value]];
  if (value.argumentStack?.values !== null && value.argumentStack && !value.argumentStack.read) {
    const initial = value.argumentStack.values;
    work(initial.reduce((size, value) => size + value.length + 1, 1));
    const prefix = value.argumentStack.count ? [String(initial.length)] : initial.toReversed();
    value.elements = [...prefix, ...value.elements.map(([, entry]) => entry)].map((entry, index) => [String(index), entry]);
    value.argumentStack.read = true;
  }
  work(value.elements.length);
  const elements = [...value.elements];
  if (value.kind === 'indexed') elements.sort(([left], [right]) => {
    work(1); return BigInt(left as string) < BigInt(right as string) ? -1 : BigInt(left as string) > BigInt(right as string) ? 1 : 0;
  });
  return elements;
}

export function readElement(array: ArrayVariable, key: Value, work: (amount: number) => void): Value | undefined {
  if (array.unassigned) return undefined;
  if (array.nullElements?.some(entry => { work(entry.length + key.length + 1); return equalValues(entry, key); })) return undefined;
  for (const [name, value] of array.argumentStack ? orderedElements(array, work) : array.elements) {
    work(name.length + key.length + 1);
    if (equalValues(name, key)) return value;
  }
  return undefined;
}

export function readVariable(variables: Variables, name: string, work: (amount: number) => void, namerefs: readonly string[] = [], environment?: VariableState): Value | undefined {
  if (namerefs.includes(name)) {
    const visited = new Set<string>();
    while (namerefs.includes(name)) {
      work(name.length + 1);
      if (visited.has(name)) return undefined;
      visited.add(name);
      const target = Object.hasOwn(variables, name) ? variables[name] : undefined;
      if (typeof target !== 'string' && !Array.isArray(target)) return undefined;
      name = variableKey(target);
    }
  }
  if (!Object.hasOwn(variables, name)) return undefined;
  const value = variables[name]!;
  if (typeof value === 'object' && !Array.isArray(value) && (value.kind === 'random' || value.kind === 'srandom' || value.kind === 'seconds' || value.kind === 'epoch-seconds' || value.kind === 'epoch-realtime')) { const sampled = sampleDynamic(value, environment); return value.unassigned ? undefined : sampled; }
  return typeof value === 'string' || Array.isArray(value) ? value : value.kind === 'unset' || value.unassigned ? undefined : value.kind === 'pid' ? value.value = value.pid : value.kind === 'subshell' ? value.value = String(value.level) : value.kind === 'command' ? value.value = value.current : value.kind === 'shell-name' || value.kind === 'line' ? value.value : readElement(value, '0', work);
}

export function writeElement(variables: Variables, name: string, key: Value, value: Value, kind: ArrayVariable['kind'], work: (amount: number) => void, environment?: VariableState): void {
  let previous = Object.hasOwn(variables, name) ? variables[name] : undefined;
  if (previous !== undefined && typeof previous === 'object' && !Array.isArray(previous) && (previous.kind === 'random' || previous.kind === 'srandom' || previous.kind === 'seconds' || previous.kind === 'epoch-seconds' || previous.kind === 'epoch-realtime')) previous = sampleDynamic(previous, environment);
  const array = isArrayVariable(previous) ? previous : undefined;
  if (array?.callStack) return;
  work((array?.elements.length ?? 0) + key.length + value.length + 1);
  let elements: [Value, Value][] = array ? [...array.elements] : typeof previous === 'string' || Array.isArray(previous) ? [['0', previous]] : previous?.kind === 'pid' ? [['0', previous.value = previous.pid]] : previous?.kind === 'subshell' ? [['0', previous.value = String(previous.level)]] : previous?.kind === 'command' ? [['0', previous.value = previous.current]] : previous?.kind === 'shell-name' || previous?.kind === 'line' ? [['0', previous.value]] : [];
  let index = -1;
  for (let offset = 0; offset < elements.length; offset++) {
    const current = elements[offset]![0]; work(current.length + key.length + 1);
    if (equalValues(current, key)) { index = offset; break; }
  }
  kind = array?.kind ?? kind;
  let buckets = array?.buckets ?? (array || previous === undefined ? 1024 : 128);
  if (index === -1 && kind === 'associative') {
    if (elements.length >= buckets * 2 && buckets <= 268435456) {
      buckets *= 4;
      const entries = elements.map((entry, index) => {
        work(entry[0].length + 1); return { entry, index, bucket: associativeHash(entry[0]) & (buckets - 1) };
      });
      entries.sort((left, right) => { work(1); return left.bucket - right.bucket || right.index - left.index; });
      elements = entries.map(({ entry }) => entry);
    }
    work(key.length + 1);
    const bucket = associativeHash(key) & (buckets - 1);
    const position = elements.findIndex(([current]) => {
      work(current.length + 1); return (associativeHash(current) & (buckets - 1)) >= bucket;
    });
    elements.splice(position === -1 ? elements.length : position, 0, [key, value]);
  } else if (index === -1) elements.push([key, value]);
  else elements[index] = [key, value];
  const nullElements = array?.nullElements?.filter(entry => !equalValues(entry, key));
  Object.defineProperty(variables, name, { value: { kind, elements, ...(nullElements?.length ? { nullElements } : {}), ...(kind === 'associative' && buckets !== 1024 ? { buckets } : {}) }, enumerable: true, writable: true, configurable: true });
}

export function decimalInteger(value: Value, work: (amount: number) => void): bigint | null {
  work(value.length + 1);
  if (typeof value !== 'string') return null;
  let start = 0, end = value.length, seed = 0n;
  while (start < end && (value.charCodeAt(start) === 32 || value.charCodeAt(start) >= 9 && value.charCodeAt(start) <= 13)) start++;
  while (end > start && (value.charCodeAt(end - 1) === 32 || value.charCodeAt(end - 1) === 9)) end--;
  const negative = value[start] === '-';
  if (negative || value[start] === '+') start++;
  if (start === end) return null;
  for (let index = start; index < end; index++) {
    const digit = value.charCodeAt(index) - 48;
    if (digit < 0 || digit > 9) return null;
    seed = seed * 10n + BigInt(digit);
    if (seed > (negative ? 9223372036854775808n : 9223372036854775807n)) return null;
  }
  if (negative) seed = -seed;
  return seed;
}

export function writeVariable(variables: Variables, name: string, value: Variable, work: (amount: number) => void, environment?: VariableState): void {
  const previous = Object.hasOwn(variables, name) ? variables[name] : undefined;
  if (previous !== undefined && typeof previous === 'object' && !Array.isArray(previous) && previous.kind === 'random' && (typeof value === 'string' || Array.isArray(value))) {
    const seed = decimalInteger(value, work);
    if (seed === null || typeof value !== 'string') return;
    environment!.random.seed = Number(BigInt.asUintN(32, seed)); environment!.random.last = 0; previous.value = value; delete previous.unassigned;
    return;
  }
  if (previous !== undefined && typeof previous === 'object' && !Array.isArray(previous) && previous.kind === 'seconds' && (typeof value === 'string' || Array.isArray(value))) {
    environment!.seconds = { origin: Math.floor(Date.now() / 1000), initial: String(decimalInteger(value, work) ?? 0n) };
    previous.value = environment!.seconds.initial; delete previous.unassigned; return;
  }
  if (previous !== undefined && typeof previous === 'object' && !Array.isArray(previous) && previous.kind === 'srandom' && (typeof value === 'string' || Array.isArray(value))) {
    previous.value = value; delete previous.unassigned; return;
  }
  if (previous !== undefined && typeof previous === 'object' && !Array.isArray(previous) && (previous.kind === 'epoch-seconds' || previous.kind === 'epoch-realtime') && (typeof value === 'string' || Array.isArray(value))) {
    delete previous.unassigned; return;
  }
  if (isArrayVariable(previous) && previous.callStack) return;
  if (previous !== undefined && typeof previous === 'object' && !Array.isArray(previous) && previous.kind === 'shell-name' && (typeof value === 'string' || Array.isArray(value))) value = { kind: 'shell-name', value };
  if (previous !== undefined && typeof previous === 'object' && !Array.isArray(previous) && (previous.kind === 'command' || previous.kind === 'line' || previous.kind === 'pid') && (typeof value === 'string' || Array.isArray(value))) {
    delete previous.unassigned;
    if (previous.kind === 'pid') delete previous.exported;
    if (previous.kind === 'command') previous.value = value;
    return;
  }
  if (previous !== undefined && typeof previous === 'object' && !Array.isArray(previous) && previous.kind === 'subshell' && (typeof value === 'string' || Array.isArray(value))) {
    const bytes = valueBytes(value); work(bytes.length + 1);
    let start = 0, end = bytes.length, parsed = 0n, valid = true;
    while (start < end && (bytes[start] === 32 || bytes[start]! >= 9 && bytes[start]! <= 13)) start++;
    while (end > start && (bytes[end - 1] === 32 || bytes[end - 1]! >= 9 && bytes[end - 1]! <= 13)) end--;
    const negative = bytes[start] === 45;
    if (negative || bytes[start] === 43) start++;
    if (start === end) valid = false;
    for (let index = start; index < end; index++) {
      const digit = bytes[index]! - 48;
      if (digit < 0 || digit > 9) { valid = false; break; }
      parsed = parsed * 10n + BigInt(digit);
      if (parsed > (negative ? 9223372036854775808n : 9223372036854775807n)) { valid = false; break; }
    }
    value = { kind: 'subshell', value: previous.value, level: Number(valid ? BigInt.asIntN(32, negative ? -parsed : parsed) : 0) };
  }
  if ((typeof value === 'string' || Array.isArray(value)) && isArrayVariable(previous)) writeElement(variables, name, '0', value, previous.kind, work, environment);
  else Object.defineProperty(variables, name, { value, enumerable: true, writable: true, configurable: true });
}

export function removeElement(variables: Variables, name: string, key: Value, work: (amount: number) => void): void {
  const value = Object.hasOwn(variables, name) ? variables[name] : undefined;
  if (value === undefined) return;
  if (!isArrayVariable(value)) { if (key === '0' || key === '@' || key === '*') delete variables[name]; return; }
  work(value.elements.length);
  const clear = value.kind === 'indexed' && (key === '@' || key === '*');
  const elements = value.elements.filter(([current]) => { work(current.length + key.length + 1); return !clear && !equalValues(current, key); });
  const nullElements = value.nullElements?.filter(entry => elements.some(([key]) => equalValues(entry, key)));
  const replacement = { ...value, elements };
  if (nullElements?.length) replacement.nullElements = nullElements; else delete replacement.nullElements;
  Object.defineProperty(variables, name, { value: replacement, enumerable: true, writable: true, configurable: true });
}
