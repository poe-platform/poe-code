import { joinValues, valueCharacters, type Value } from './value.js';

export function formatTime(format: Value, elapsed: number): Value {
  if (!format.length) return '';
  const units = valueCharacters(format), output: Value[] = [];
  for (let index = 0; index < units.length; index++) {
    let character = units[index]!;
    if (character !== '%' || index === units.length - 1) { output.push(character); continue; }
    character = units[++index]!;
    if (character === '%') { output.push('%'); continue; }
    // Virtual commands have no separately attributable process CPU usage.
    if (character === 'P') { output.push('0.00'); continue; }
    let precision = 3;
    if (typeof character === 'string' && character >= '0' && character <= '9') {
      precision = Math.min(Number(character), 3); character = units[++index]!;
    }
    const long = character === 'l';
    if (long) character = units[++index]!;
    if (character === 'R' || character === 'U' || character === 'S') {
      const rounded = Number((character === 'R' ? elapsed : 0).toFixed(precision));
      output.push(long ? `${Math.floor(rounded / 60)}m${(rounded % 60).toFixed(precision)}s` : rounded.toFixed(precision));
    } else return joinValues(['TIMEFORMAT: `', character ?? '\0', "': invalid format character\n"]);
  }
  output.push('\n'); return joinValues(output);
}
