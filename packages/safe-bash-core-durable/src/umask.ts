import { indexValue, joinValues, sliceValue, valueBytes, type Value } from './value.js';

export function parseUmask(args: readonly Value[], previous: number): { mask: number; output: Value | null; error: Value | null; status: number } {
  let symbolic = false, printable = false, index = 1;
  for (; index < args.length; index++) {
    const arg = args[index]!;
    if (arg === '--') { index++; break; }
    if (arg === '--help') return { mask: previous, output: 'umask: umask [-p] [-S] [mode]\nDisplay or set the file creation mask.\n', error: null, status: 2 };
    if (indexValue(arg, '-') !== 0 || arg === '-') break;
    for (const flag of valueBytes(sliceValue(arg, 1))) {
      if (flag === 83) symbolic = true;
      else if (flag === 112) printable = true;
      else return { mask: previous, output: null, error: joinValues(['umask: ', arg, ': invalid option\n']), status: 2 };
    }
  }
  const operand = args[index];
  let mask = previous;
  if (operand !== undefined) {
    const bytes = valueBytes(operand);
    if (bytes[0] !== undefined && bytes[0] >= 48 && bytes[0] <= 57) {
      mask = 0;
      for (const byte of bytes) {
        if (byte < 48 || byte > 55 || (mask = mask * 8 + byte - 48) > 0o7777) return { mask: previous, output: null, error: joinValues(['umask: ', operand, ': octal number out of range\n']), status: 1 };
      }
      mask &= 0o777;
    } else {
      let allowed = ~previous & 0o777, cursor = 0;
      while (true) {
        let who = 0;
        while (cursor < bytes.length) {
          const byte = bytes[cursor]!;
          if (byte === 117) who |= 0o700;
          else if (byte === 103) who |= 0o070;
          else if (byte === 111) who |= 0o007;
          else if (byte === 97) who |= 0o777;
          else break;
          cursor++;
        }
        who ||= 0o777;
        const operator = bytes[cursor++];
        if (operator !== 43 && operator !== 45 && operator !== 61) return { mask: previous, output: null, error: 'umask: invalid symbolic mode operator\n', status: 1 };
        let bits = 0;
        while (cursor < bytes.length && bytes[cursor] !== 44) {
          const byte = bytes[cursor++]!;
          if (byte === 114) bits |= 0o444;
          else if (byte === 119) bits |= 0o222;
          else if (byte === 120) bits |= 0o111;
          else return { mask: previous, output: null, error: 'umask: invalid symbolic mode character\n', status: 1 };
        }
        bits &= who;
        allowed = operator === 61 ? allowed & ~who | bits : operator === 43 ? allowed | bits : allowed & ~bits;
        if (cursor === bytes.length) break;
        cursor++;
      }
      mask = ~allowed & 0o777;
    }
    if (!symbolic) return { mask, output: null, error: null, status: 0 };
    printable = false;
  }
  const output = symbolic ? ['u', 'g', 'o'].map((who, index) => {
    const bits = (~mask >> (6 - index * 3)) & 7;
    return who + '=' + (bits & 4 ? 'r' : '') + (bits & 2 ? 'w' : '') + (bits & 1 ? 'x' : '');
  }).join(',') : mask.toString(8).padStart(4, '0');
  return { mask, output: (printable ? symbolic ? 'umask -S ' : 'umask ' : '') + output + '\n', error: null, status: 0 };
}
