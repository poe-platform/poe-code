import { isArrayVariable, readElement, type ArrayVariable, type Variables } from './variable.js';
import { indexValue, joinValues, valueFromBytes, valueBytes, type Value } from './value.js';

export function callerContext(args: readonly Value[], variables: Variables, namerefs: readonly string[], work: (amount: number) => void): { status: number; output?: Value; error?: Value } {
  if (args[1] === '--help') return { status: 2, output: "caller: caller [expr]\n    Return the context of the current subroutine call.\n    \n    Without EXPR, returns \"$line $filename\".  With EXPR, returns\n    \"$line $subroutine $filename\"; this extra information can be used to\n    provide a stack trace.\n    \n    The value of EXPR indicates how many call frames to go back before the\n    current one; the top frame is frame 0.\n    \n    Exit Status:\n    Returns 0 unless the shell is not executing a shell function or EXPR\n    is invalid.\n" };
  const array = (name: string): ArrayVariable | undefined => {
    const visited = new Set<string>();
    while (namerefs.includes(name)) {
      work(name.length + 1);
      if (visited.has(name)) return;
      visited.add(name);
      const target = Object.hasOwn(variables, name) ? variables[name] : undefined;
      if (typeof target !== 'string') return;
      name = target;
    }
    const value = Object.hasOwn(variables, name) ? variables[name] : undefined;
    return isArrayVariable(value) && value.kind === 'indexed' ? value : undefined;
  };
  const lines = array('BASH_LINENO'), sources = array('BASH_SOURCE');
  if (!lines?.elements.length || !sources?.elements.length) return { status: 1 };
  const index = args[1] === '--' ? 2 : 1, operand = args[index];
  if (operand === undefined) return { status: 0, output: joinValues([readElement(lines, '0', work) ?? 'NULL', ' ', readElement(sources, '1', work) ?? 'NULL', '\n']) };
  work(operand.length + 1);
  const bytes = valueBytes(operand);
  if (index === 1 && operand.length > 1 && indexValue(operand, '-') === 0)
    return { status: 2, error: joinValues(['caller: ', valueFromBytes(bytes.subarray(0, 2)), ': invalid option\ncaller: usage: caller [expr]\n']) };
  let start = 0, end = bytes.length;
  while (start < end && [9, 10, 11, 12, 13, 32].includes(bytes[start]!)) start++;
  while (end > start && (bytes[end - 1] === 9 || bytes[end - 1] === 32)) end--;
  const negative = bytes[start] === 45;
  if (negative || bytes[start] === 43) start++;
  let depth = 0n, valid = start < end;
  for (let offset = start; offset < end; offset++) {
    const byte = bytes[offset]!;
    if (byte < 48 || byte > 57) { valid = false; break; }
    depth = depth * 10n + BigInt(byte - 48);
    if (depth > (negative ? 9223372036854775808n : 9223372036854775807n)) { valid = false; break; }
  }
  if (!valid) return { status: 2, error: joinValues(['caller: ', operand, indexValue(operand, '0x') === 0 ? ': invalid hex number' : ': invalid number', '\ncaller: usage: caller [expr]\n']) };
  if (negative && depth !== 0n) return { status: 1 };
  const names = array('FUNCNAME');
  if (!names) return { status: 1 };
  const line = readElement(lines, String(depth), work), name = readElement(names, String(depth + 1n), work), source = readElement(sources, String(depth + 1n), work);
  return line === undefined || name === undefined || source === undefined ? { status: 1 } : { status: 0, output: joinValues([line, ' ', name, ' ', source, '\n']) };
}
