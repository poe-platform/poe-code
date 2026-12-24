import { RustQuoter } from 'safe-bash-command-printf/printf-quote';
import { isArrayVariable, orderedElements, type Variable } from './variable.js';
import { joinValues, valueBytes, type Value } from './value.js';

export function formatDeclaration(name: string, variable: Variable, exported: boolean, unicode: boolean, work: (amount: number) => void): Value {
  const quote = (value: Value, style: 'double' | 'key'): Value => {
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
  };
  work(name.length + 1);
  const array = isArrayVariable(variable);
  const attributes = (array ? variable.kind === 'indexed' ? 'a' : 'A' : '') + (exported ? 'x' : '');
  const prefix = `declare -${attributes || '-'} ${name}`;
  if (typeof variable === 'object' && !Array.isArray(variable) && (variable.kind === 'unset' || variable.unassigned)) return prefix + '\n';
  if (!array) return joinValues([prefix, '=', quote(variable as Value, 'double'), '\n']);
  const elements = orderedElements(variable, work).map(([key, value]) =>
    joinValues(['[', variable.kind === 'indexed' ? key : quote(key, 'key'), ']=', quote(value, 'double')]));
  return joinValues([prefix, '=(', joinValues(elements, ' '), variable.kind === 'associative' && elements.length ? ' )\n' : ')\n']);
}
