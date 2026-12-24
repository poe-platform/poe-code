import { equalValues, type Value } from './value.js';

export interface ArrayVariable {
  kind: 'indexed' | 'associative';
  elements: [Value, Value][];
  unassigned?: true;
}
export type Variable = Value | ArrayVariable | { kind: 'unset' };
export type Variables = Record<string, Variable>;

export function isArrayVariable(value: Variable | undefined): value is ArrayVariable {
  return value !== undefined && typeof value === 'object' && !Array.isArray(value) && value.kind !== 'unset';
}

export function orderedElements(value: Variable | undefined, work: (amount: number) => void): [Value, Value][] {
  if (value === undefined || typeof value === 'object' && !Array.isArray(value) && value.kind === 'unset') return [];
  if (typeof value === 'string' || Array.isArray(value)) return [['0', value]];
  work(value.elements.length);
  const elements = [...value.elements];
  if (value.kind === 'indexed') elements.sort(([left], [right]) => {
    work(1); return BigInt(left as string) < BigInt(right as string) ? -1 : BigInt(left as string) > BigInt(right as string) ? 1 : 0;
  });
  return elements;
}

export function readElement(array: ArrayVariable, key: Value, work: (amount: number) => void): Value | undefined {
  for (const [name, value] of array.elements) {
    work(name.length + key.length + 1);
    if (equalValues(name, key)) return value;
  }
  return undefined;
}

export function readVariable(variables: Variables, name: string, work: (amount: number) => void): Value | undefined {
  if (!Object.hasOwn(variables, name)) return undefined;
  const value = variables[name]!;
  return typeof value === 'string' || Array.isArray(value) ? value : value.kind === 'unset' ? undefined : readElement(value, '0', work);
}

export function writeElement(variables: Variables, name: string, key: Value, value: Value, kind: ArrayVariable['kind'], work: (amount: number) => void): void {
  const previous = Object.hasOwn(variables, name) ? variables[name] : undefined;
  const array = isArrayVariable(previous) ? previous : undefined;
  work((array?.elements.length ?? 0) + key.length + value.length + 1);
  const elements: [Value, Value][] = array ? [...array.elements] : typeof previous === 'string' || Array.isArray(previous) ? [['0', previous]] : [];
  let index = -1;
  for (let offset = 0; offset < elements.length; offset++) {
    const current = elements[offset]![0]; work(current.length + key.length + 1);
    if (equalValues(current, key)) { index = offset; break; }
  }
  if (index === -1) elements.push([key, value]); else elements[index] = [key, value];
  Object.defineProperty(variables, name, { value: { kind: array?.kind ?? kind, elements }, enumerable: true, writable: true, configurable: true });
}

export function writeVariable(variables: Variables, name: string, value: Variable, work: (amount: number) => void): void {
  const previous = Object.hasOwn(variables, name) ? variables[name] : undefined;
  if ((typeof value === 'string' || Array.isArray(value)) && isArrayVariable(previous)) writeElement(variables, name, '0', value, previous.kind, work);
  else Object.defineProperty(variables, name, { value, enumerable: true, writable: true, configurable: true });
}

export function removeElement(variables: Variables, name: string, key: Value, work: (amount: number) => void): void {
  const value = Object.hasOwn(variables, name) ? variables[name] : undefined;
  if (value === undefined) return;
  if (!isArrayVariable(value)) { if (key === '0' || key === '@' || key === '*') delete variables[name]; return; }
  work(value.elements.length);
  const clear = value.kind === 'indexed' && (key === '@' || key === '*');
  const elements = value.elements.filter(([current]) => { work(current.length + key.length + 1); return !clear && !equalValues(current, key); });
  Object.defineProperty(variables, name, { value: { ...value, elements }, enumerable: true, writable: true, configurable: true });
}
