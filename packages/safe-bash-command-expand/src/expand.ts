import type { CommandDefinition } from "safe-bash-contracts";
import { decodeFoldUnit, portableWidth } from "safe-bash-command-fold";
import { UsageError } from "safe-bash-io-engine/internal";
import { ByteOutput, command, type Session, type StreamInspectionLimits } from "safe-bash-text-stream-engine/stream-inspection/shared";

async function parseArguments(session: Session) {
  const args = session.context.args;
  const posixlyCorrect = session.context.env.POSIXLY_CORRECT !== undefined;
  const operands: string[] = [];
  let initialOnly = false, ended = false;
  const stops: bigint[] = [];
  let absoluteRepeat = 0n, relativeRepeat = 0n;
  const addTabs = async (specification: string): Promise<void> => {
    let marker = "", numberStart = 0;
    let stop: bigint | undefined;
    const errors: string[] = [];
    for (let index = 0; index <= specification.length; index++) {
      const step = session.step();
      if (step) await step;
      const char = specification[index];
      if (char === undefined || char === "," || char === " " || char === "\t") {
        if (char === undefined && errors.length) break;
        if (stop !== undefined) {
          if (marker === "+" || marker === "/") {
            if (marker === "+" ? relativeRepeat : absoluteRepeat) {
              errors.push(`'${marker}' specifier only allowed with the last value`);
              break;
            }
            if (marker === "+") relativeRepeat = stop; else absoluteRepeat = stop;
          } else {
            stops.push(stop);
          }
          stop = undefined;
        }
      } else if (char === "+" || char === "/") {
        if (stop !== undefined) errors.push(`'${char}' specifier not at start of number: '${specification.slice(index)}'`);
        marker = char;
      } else if (char >= "0" && char <= "9") {
        if (stop === undefined) { stop = 0n; numberStart = index; }
        stop = stop * 10n + BigInt(char);
        if (stop > 18446744073709551615n) {
          while (index + 1 < specification.length) {
            const step = session.step();
            if (step) await step;
            const next = specification[index + 1]!;
            if (next < "0" || next > "9") break;
            index++;
          }
          errors.push(`tab stop is too large '${specification.slice(numberStart, index + 1)}'`);
        }
      } else {
        errors.push(`tab size contains invalid character(s): '${specification.slice(index)}'`);
        break;
      }
    }
    if (errors.length) throw new UsageError(errors.join("\nexpand: "));
  };
  for (let index = 0; index < args.length; index++) {
    const arg = args[index]!;
    if (ended || arg === "-" || !arg.startsWith("-")) {
      operands.push(arg);
      ended ||= posixlyCorrect;
      continue;
    }
    if (arg === "--") { ended = true; continue; }
    if (arg.startsWith("--")) {
      const equal = arg.indexOf("=");
      const name = arg.slice(2, equal < 0 ? undefined : equal);
      const matches = ["initial", "tabs", "help", "version"].filter(option => name.length > 0 && option.startsWith(name));
      if (matches.length !== 1) throw new UsageError(`unrecognized option '${arg}'`);
      const option = matches[0]!;
      if (option === "tabs") {
        const value = equal < 0 ? args[++index] : arg.slice(equal + 1);
        if (value === undefined) throw new UsageError("option '--tabs' requires an argument");
        await addTabs(value);
      } else {
        if (equal >= 0) throw new UsageError(`option '--${option}' does not take an argument`);
        if (option === "initial") initialOnly = true;
        else return { information: option === "version" ? "expand (safe-bash virtual implementation)\n"
          : `Usage: expand [OPTION]... [FILE]...
Convert tabs in each FILE to spaces, writing to standard output.
With no FILE, or when FILE is -, read standard input.

  -i, --initial    do not convert tabs after non blanks
  -t, --tabs=N     have tabs N characters apart, not 8
  -t, --tabs=LIST  use comma or blank separated tab positions
                    A final /N repeats every N columns from the first column.
                    A final +N repeats every N columns from the
                    last specified tab stop.
                    Without /N or +N, tabs beyond a list of two or more
                    positions become one space each.
      --help      display this help and exit
      --version   display implementation information and exit
` };
      }
      continue;
    }
    for (let offset = 1; offset < arg.length; offset++) {
      const option = arg[offset]!;
      if (option === "i") initialOnly = true;
      else if (option === "t") {
        const value = arg.slice(offset + 1) || args[++index];
        if (value === undefined) throw new UsageError("option requires an argument -- 't'");
        await addTabs(value);
        break;
      } else if (option >= "0" && option <= "9") {
        await addTabs(arg.slice(offset));
        break;
      } else throw new UsageError(`invalid option -- '${option}'`);
    }
  }
  // GNU finalizes tab ordering only after all options, including information.
  for (let index = 0; index < stops.length; index++) {
    const step = session.step();
    if (step) await step;
    if (stops[index] === 0n) throw new UsageError("tab size cannot be 0");
    if (stops[index]! <= (stops[index - 1] ?? 0n)) throw new UsageError("tab sizes must be ascending");
  }
  if (absoluteRepeat && relativeRepeat) throw new UsageError("'/' specifier is mutually exclusive with '+'");
  let repeat = absoluteRepeat || relativeRepeat;
  const relative = relativeRepeat !== 0n;
  if (!stops.length && !repeat) repeat = 8n;
  if (stops.length === 1 && !repeat) repeat = stops.pop()!;
  const nextTab = (column: bigint): bigint => {
    let lower = 0, upper = stops.length;
    while (lower < upper) {
      const middle = Math.floor((lower + upper) / 2);
      if (stops[middle]! <= column) lower = middle + 1; else upper = middle;
    }
    if (lower < stops.length) return stops[lower]!;
    if (!repeat) return column + 1n;
    const origin = relative ? stops.at(-1) ?? 0n : 0n;
    return column + repeat - (column - origin) % repeat;
  };
  return { nextTab, initialOnly, operands };
}

export function createExpandWithSettings(limits: StreamInspectionLimits): CommandDefinition {
  return command("expand", limits, async session => {
    const parsed = await parseArguments(session);
    if (parsed.information !== undefined) {
      await session.output(new TextEncoder().encode(parsed.information));
      return;
    }
    const { nextTab, initialOnly } = parsed;
    const env = session.context.env;
    const locale = (env.LC_ALL || env.LC_CTYPE || env.LANG || "C.UTF-8").toUpperCase().split("@")[0]!;
    const utf8 = locale !== "C" && locale !== "POSIX";
    const encoding = locale.slice(locale.lastIndexOf(".") + 1);
    if (utf8 && encoding !== "UTF-8" && encoding !== "UTF8") throw new UsageError("Unavailable locale profile");
    const output = new ByteOutput(session);
    let column = 0, initial = true;
    await session.files(session.names(parsed.operands), async source => {
      // Only incomplete UTF-8 is retained: at most three bytes between iterations.
      const pending: number[] = [];
      for await (const chunk of source) {
        for (let i = 0; i < chunk.length; i++) {
          if (!pending.length && chunk[i]! >= 32 && chunk[i]! < 127
            && chunk[i + 1]! >= 32 && chunk[i + 1]! < 127 && column < Number.MAX_SAFE_INTEGER) {
            // Bound the column advance before copying ordinary ASCII. Keep each
            // byte's work charge and output boundary for cancellation and limits.
            const end = Math.min(chunk.length, i + 4096, i + (Number.MAX_SAFE_INTEGER - column));
            const start = i;
            for (; i < end; i++) {
              const byte = chunk[i]!;
              if (byte < 32 || byte >= 127) break;
              const s = session.step();
              if (s) await s;
              const b = output.byte(byte);
              if (b) await b;
              if (byte !== 32) initial = false;
            }
            column += i - start;
            i--;
            continue;
          }
          const byte = chunk[i]!;
          const s = session.step();
          if (s) await s;
          if (byte < 128 && pending.length) {
            // An ASCII byte terminates any malformed UTF-8 prefix.
            column += pending.length;
            initial = false;
            pending.length = 0;
          }
          if (byte === 9 && (initial || !initialOnly)) {
            const stop = Number(nextTab(BigInt(column)));
            // Keep emitted column counts exact even when the configured budget is unlimited.
            session.check(stop, Number.MAX_SAFE_INTEGER, "output");
            session.check(stop - column, limits.maxOutputBytes, "output");
            while (column < stop) {
              const s2 = session.step();
              if (s2) await s2;
              const b = output.byte(32);
              if (b) await b;
              column++;
            }
          } else {
            const b = output.byte(byte);
            if (b) await b;
            if (byte === 10) { column = 0; initial = true; }
            else {
              if (byte === 8) column = Math.max(0, column - 1);
              else if (utf8 && byte >= 128) {
                pending.push(byte);
                while (pending.length) {
                  const unit = decodeFoldUnit(pending, 0, pending.length, false);
                  if (!unit) break;
                  const width = unit.valid ? portableWidth(unit.cp) : -1;
                  column += width < 0 ? 1 : width;
                  // GNU c32issep excludes nonbreaking spaces from locale blanks.
                  const blank = unit.cp === 0x1680 || unit.cp === 0x205f || unit.cp === 0x3000
                    || (unit.cp >= 0x2000 && unit.cp <= 0x200a && unit.cp !== 0x2007);
                  if (!unit.valid || !blank) initial = false;
                  pending.splice(0, unit.length);
                }
              } else if (byte !== 0) column++;
              session.check(column, Number.MAX_SAFE_INTEGER, "column");
              if ((!utf8 || byte < 128) && byte !== 32 && byte !== 9) initial = false;
            }
          }
        }
        await output.flush();
      }
      // GNU decodes each file separately, but retains its display column.
      column += pending.length;
      if (pending.length) initial = false;
      session.check(column, Number.MAX_SAFE_INTEGER, "column");
    });
    await output.flush();
  });
}
