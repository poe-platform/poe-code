import { valueBytes, joinValues, type Value } from './value.js';
import { convertCaseChunk } from 'safe-bash-byte-codec-engine/case';
import { decodeEscapeChunk } from 'safe-bash-byte-codec-engine/escapes';
import { RustQuoter } from 'safe-bash-command-printf/printf-quote';
import { modifyCase } from './pattern.js';

export function transformParameter(value: Value, operator: '@Q' | '@E' | '@U' | '@u' | '@L', unicode: boolean, work: (amount: number) => void): Value {
  if (unicode && typeof value !== 'string' && (operator === '@U' || operator === '@u' || operator === '@L')) {
    return modifyCase(value, null, operator === '@u' ? '^' : operator === '@U' ? '^^' : ',,', unicode, work);
  }
  work(value.length + 1);
  const input = valueBytes(value);
  const quoter = operator === '@Q' ? new RustQuoter(unicode, 'single') : undefined;
  try {
    if (quoter) for (let offset = 0; offset < input.length;) {
      const read = quoter.scan(input.subarray(offset));
      work(read); offset += read;
    }
    const chunks: Value[] = [];
    let offset = 0;
    do {
      const rest = input.subarray(offset);
      const chunk = quoter ? quoter.render(rest)
        : operator === '@E' ? decodeEscapeChunk(rest, { unicode, shell: 'parameter' })
        : operator === '@u' && offset > 0 ? { read: Math.min(rest.length, 1024), bytes: rest.subarray(0, 1024) }
        : convertCaseChunk(rest, operator !== '@L', unicode, operator === '@u');
      work(chunk.read + chunk.bytes.length);
      chunks.push(Array.from(chunk.bytes));
      offset += chunk.read;
      if ('stop' in chunk && chunk.stop) break;
    } while (offset < input.length);
    return joinValues(chunks);
  } finally { quoter?.close(); }
}
