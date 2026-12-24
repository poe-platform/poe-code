import { convertCaseChunk } from 'safe-bash-byte-codec-engine/case';
import { decodeEscapeChunk } from 'safe-bash-byte-codec-engine/escapes';
import { RustQuoter } from 'safe-bash-command-printf/printf-quote';

export function transformParameter(value: string, operator: '@Q' | '@E' | '@U' | '@u' | '@L', unicode: boolean, work: (amount: number) => void): string {
  work(value.length + 1);
  const input = new TextEncoder().encode(value);
  const quoter = operator === '@Q' ? new RustQuoter(unicode, 'single') : undefined;
  try {
    if (quoter) for (let offset = 0; offset < input.length;) {
      const read = quoter.scan(input.subarray(offset));
      work(read); offset += read;
    }
    const decoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });
    let output = '', offset = 0;
    do {
      const rest = input.subarray(offset);
      const chunk = quoter ? quoter.render(rest)
        : operator === '@E' ? decodeEscapeChunk(rest, { unicode, shell: 'parameter' })
        : operator === '@u' && offset > 0 ? { read: Math.min(rest.length, 1024), bytes: rest.subarray(0, 1024) }
        : convertCaseChunk(rest, operator !== '@L', unicode, operator === '@u');
      work(chunk.read + chunk.bytes.length);
      output += decoder.decode(chunk.bytes, { stream: true });
      offset += chunk.read;
      if ('stop' in chunk && chunk.stop) break;
    } while (offset < input.length);
    return output + decoder.decode();
  } finally { quoter?.close(); }
}
