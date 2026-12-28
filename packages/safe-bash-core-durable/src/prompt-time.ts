import { printfTime } from 'safe-bash-command-printf/printf-time';
import { modifyCase } from './pattern.js';
import { promptMonths } from './prompt-months.js';
import { joinValues, valueBytes, valueFromBytes, type Value } from './value.js';

/** Prompt dates use libc strftime directives, including literal unknown bytes. */
export async function promptTime(format: Value, seconds: bigint, env: Record<string, string>, signal: AbortSignal, work: (amount: number) => void): Promise<Value> {
  const input = valueBytes(format), output: Value[] = [];
  let size = 0, overflow = false;
  // Bash's prompt date buffer holds 127 bytes plus its terminator.
  const reserve = (bytes: number): boolean => {
    if (overflow || bytes > 127 - size) { overflow = true; return false; }
    work(bytes); size += bytes; return true;
  };
  const append = (value: Value): void => { if (reserve(valueBytes(value).length)) output.push(value); };
  const pad = (count: number, fill: string): void => { if (count > 0 && reserve(count)) output.push(fill.repeat(count)); };
  for (let offset = 0; offset < input.length;) {
    work(1); signal.throwIfAborted();
    const start = offset;
    if (input[offset++] !== 37) {
      while (offset < input.length && input[offset] !== 37) { work(1); offset++; }
      if (offset - start > 127 - size) return '';
      append(valueFromBytes(input.subarray(start, offset))); continue;
    }
    let padding = '', upper = false, swap = false;
    while (offset < input.length && '-_0^#'.includes(String.fromCharCode(input[offset]!))) {
      work(1);
      if (input[offset] === 48 || input[offset] === 45 || input[offset] === 95) padding = String.fromCharCode(input[offset]!);
      else if (input[offset] === 94) upper = true;
      else swap = true;
      offset++;
    }
    const flagsEnd = offset;
    let width = 0;
    while (offset < input.length && input[offset]! >= 48 && input[offset]! <= 57) {
      work(1); width = Math.min(128, width * 10 + input[offset++]! - 48);
    }
    const hasWidth = offset > flagsEnd;
    const modifier = input[offset] === 69 || input[offset] === 79 ? String.fromCharCode(input[offset++]!) : '';
    const code = offset < input.length ? String.fromCharCode(input[offset++]!) : '';
    const supported = code.length > 0 && 'aAbBcCdeDFgGhHIjklmMnpPrRsStTuUVwWxXyYzZ'.includes(code) &&
      (!modifier || (modifier === 'E' ? 'cCnpPrRstTuxXyYzZ' : 'bBCdegGhHIjklmMnpPrRsStTuUVwWyzZ').includes(code));
    if (width > 127 - size) return '';
    if (supported) {
      const numeric = 'CdegGHIjklmMSuUVwWyY'.includes(code);
      const retained = modifier && (modifier === 'E' ? 'cCxXyY' : 'CdeHImMSuUVwWy').includes(code);
      let value: Value;
      const locale = env.LC_ALL || env.LC_TIME || env.LANG || 'C';
      const [base, variant] = locale.split('@'), key = base!.split('.')[0]! + (variant ? '@' + variant : '');
      const months = modifier === 'O' && 'bBh'.includes(code) && Object.hasOwn(promptMonths, key) ? promptMonths[key]![code === 'B' ? 'B' : 'b'] : undefined;
      if (months) value = months[Number(await printfTime('%m', seconds, env, signal)) - 1]!;
      else value = await printfTime(code === 'F' ? '%-Y-%m-%d' : `%${numeric ? padding : ''}${retained ? modifier : ''}${code === 'P' ? 'p' : code}`, seconds, env, signal);
      if (code === 'z') {
        if (value) {
          const zone = value, digits = String(Number(zone.slice(1)));
          if (hasWidth) pad(width - 1, padding === '0' ? '0' : ' ');
          append(zone[0]!);
          pad((padding === '-' ? width : Math.max(width, 4)) - digits.length, padding === '_' || padding === '-' ? ' ' : '0');
          append(digits);
        }
      } else {
        const lower = code === 'P' || swap && 'pZ'.includes(code);
        if (lower || upper || swap && 'aAbBh'.includes(code)) {
          // libc strftime maps individual bytes, even for UTF-8 month names.
          value = modifyCase(value, null, lower ? ',,' : '^^', false, work);
        }
        const fill = padding === '0' || !padding && numeric && !'ekl'.includes(code) && typeof value === 'string' && [...value].every(unit => '0123456789+- '.includes(unit)) ? '0' : ' ';
        const length = valueBytes(value).length;
        if (fill === '0' && numeric && typeof value === 'string' && (value[0] === '-' || value[0] === '+')) { append(value[0]); pad(width - length, fill); append(value.slice(1)); }
        else { pad(width - length, fill); append(value); }
      }
    } else {
      const bytes = input.slice(start, offset);
      if (upper) for (let index = 0; index < bytes.length; index++) if (bytes[index]! >= 97 && bytes[index]! <= 122) bytes[index]! -= 32;
      const value = code === '%' ? '%' : valueFromBytes(bytes);
      pad(width - (code === '%' ? 1 : offset - start), padding === '0' ? '0' : ' ');
      append(value);
    }
    if (overflow) return '';
    work(offset - flagsEnd);
  }
  return joinValues(output);
}
