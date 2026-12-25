import { identifier } from './parse.js';
import { indexValue, joinValues, sliceValue, valueBytes, type Value } from './value.js';

export interface MapfileOptions {
  builtin: 'mapfile' | 'readarray';
  name: string;
  fd: number;
  strip: boolean;
  delimiter: number;
  count: number;
  skip: number;
  origin: number;
  preserve: boolean;
  callback: Value | null;
  quantum: number;
}

export function mapfileOptions(args: Value[], fds: Readonly<Record<string, string>>): MapfileOptions | { error: Value; status: number } | 'help' {
  const builtin = args[0] as MapfileOptions['builtin'];
  const result: MapfileOptions = { builtin, name: 'MAPFILE', fd: 0, strip: false, delimiter: 10, count: 0, skip: 0, origin: 0, preserve: false, callback: null, quantum: 5000 };
  let index = 1;
  for (; index < args.length; index++) {
    const arg = args[index]!;
    if (arg === '--help') return 'help';
    if (arg === '--') { index++; break; }
    if (indexValue(arg, '-') !== 0 || arg === '-') break;
    for (let offset = 1; offset < arg.length; offset++) {
      const option = sliceValue(arg, offset, offset + 1);
      if (option === 't') { result.strip = true; continue; }
      if (typeof option !== 'string' || !'dnsOCcu'.includes(option)) return { error: joinValues([builtin, ': -', option, ': invalid option\n']), status: 2 };
      const value = offset + 1 < arg.length ? sliceValue(arg, offset + 1) : args[++index];
      if (value === undefined) return { error: `${builtin}: -${option}: option requires an argument\n`, status: 2 };
      if (option === 'C') result.callback = value;
      else if (option === 'd') result.delimiter = valueBytes(value)[0] ?? 0;
      else {
        const text = typeof value === 'string' ? value : '';
        let start = 0, end = text.length;
        while (start < end && ' \t\r\n\v\f'.includes(text[start]!)) start++;
        while (end > start && ' \t\r\n\v\f'.includes(text[end - 1]!)) end--;
        const token = text.slice(start, end), digits = token.startsWith('+') || token.startsWith('-') ? token.slice(1) : token;
        const number = Number(token);
        if (!digits.length || ![...digits].every(char => char >= '0' && char <= '9') || !Number.isSafeInteger(number) || number < 0 || number > (option === 'u' ? 2147483647 : 4294967295) || option === 'c' && number === 0) {
          const label = option === 'u' ? 'file descriptor' : option === 'O' ? 'array origin' : option === 'c' ? 'callback quantum' : 'line count';
          return { error: joinValues([builtin, ': ', value, `: invalid ${label}\n`]), status: 1 };
        }
        if (option === 'u') {
          if (!Object.hasOwn(fds, String(number))) return { error: joinValues([builtin, ': ', value, ': invalid file descriptor\n']), status: 1 };
          result.fd = number;
        } else if (option === 'n') result.count = number;
        else if (option === 's') result.skip = number;
        else if (option === 'c') result.quantum = number;
        else { result.origin = number; result.preserve = true; }
      }
      break;
    }
  }
  const name = args[index] ?? 'MAPFILE';
  if (typeof name !== 'string' || !identifier(name)) return { error: joinValues([builtin, ': ', name, ': not a valid identifier\n']), status: 1 };
  result.name = name;
  return result;
}
