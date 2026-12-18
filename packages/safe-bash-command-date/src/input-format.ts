import { monthNames, weekdayNames, TimeZone } from "safe-bash-calendar-engine/time-env/calendar";
import { CommandFailure } from "safe-bash-calendar-engine/time-env/shared";

export function parseFormattedDate(input: string, format: string, zone: TimeZone, now: () => bigint, checkBudget?: () => void): bigint {
  checkBudget?.();
  const fields = { ...zone.fields(now()) };
  let position = 0, meridiem: number | undefined, twelveHour = false;
  let sourceZone = zone;
  const invalid = (): never => { throw new CommandFailure(`input does not match date format: ${format}`); };
  const whitespace = (): void => {
    while (position < input.length && input[position]!.trim() === "") { checkBudget?.(); position++; }
  };
  const number = (width: number, min: number, max: number): number => {
    whitespace();
    const start = position;
    while (position - start < width && input[position] !== undefined && input[position]! >= "0" && input[position]! <= "9") position++;
    const value = Number(input.slice(start, position));
    if (position === start || value < min || value > max) invalid();
    return value;
  };
  const name = (names: readonly string[]): number => {
    const rest = input.slice(position).toLowerCase();
    for (const [index, value] of names.entries()) {
      for (const candidate of [value.toLowerCase(), value.slice(0, 3).toLowerCase()]) {
        if (rest.startsWith(candidate)) { position += candidate.length; return index; }
      }
    }
    return invalid();
  };
  const parse = (pattern: string): void => {
    for (let index = 0; index < pattern.length; index++) {
      checkBudget?.();
      const character = pattern[index]!;
      if (character.trim() === "") { whitespace(); continue; }
      if (character !== "%") {
        if (input[position++] !== character) invalid();
        continue;
      }
      const directive = pattern[++index];
      switch (directive) {
        case "%": if (input[position++] !== "%") invalid(); break;
        case "n": case "t": whitespace(); break;
        case "Y": fields.year = number(4, 0, 9999); break;
        case "y": {
          const year = number(2, 0, 99);
          fields.year = year + (year <= 68 ? 2000 : 1900);
          break;
        }
        case "m": fields.month = number(2, 1, 12); break;
        case "b": case "B": case "h": fields.month = name(monthNames) + 1; break;
        case "a": case "A": name(weekdayNames); break;
        case "d": case "e": fields.day = number(2, 1, 31); break;
        case "H": fields.hour = number(2, 0, 23); break;
        case "I": fields.hour = number(2, 1, 12); twelveHour = true; break;
        case "M": fields.minute = number(2, 0, 59); break;
        case "S": fields.second = number(2, 0, 59); break;
        case "p": meridiem = name(["AM", "PM"]); break;
        case "z": {
          const sign = input[position++];
          if (sign !== "+" && sign !== "-") invalid();
          const hour = number(2, 0, 23);
          if (input[position] === ":") position++;
          const minute = number(2, 0, 59);
          sourceZone = new TimeZone(`${sign}${String(hour).padStart(2, "0")}:${String(minute).padStart(2, "0")}`, true);
          break;
        }
        case "F": parse("%Y-%m-%d"); break;
        case "D": case "x": parse("%m/%d/%y"); break;
        case "R": parse("%H:%M"); break;
        case "T": case "X": parse("%H:%M:%S"); break;
        case "r": parse("%I:%M:%S %p"); break;
        case "c": parse("%a %b %e %T %Y"); break;
        default: throw new CommandFailure(`unsupported input format directive: %${directive ?? ""}`);
      }
    }
  };
  parse(format);
  if (position !== input.length) invalid();
  if (twelveHour && meridiem !== undefined) fields.hour = fields.hour % 12 + meridiem * 12;
  return sourceZone.instant(fields, 0n, "compatible");
}
