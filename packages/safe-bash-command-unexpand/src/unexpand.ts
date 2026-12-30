import type { CommandDefinition } from "safe-bash-contracts";
import { integer, UsageError } from "safe-bash-io-engine/internal";
import { gnuInformationSync } from "safe-bash-io-engine/gnu-information";
import { ByteOutput, command, type Session, type StreamFormatLimits } from "safe-bash-text-stream-engine/stream-format/shared";

function parseArguments(session: Session) {
  const stops: number[] = [];
  let absoluteRepeat = 0, relativeRepeat = 0;
  const addTabs = (specification: string): void => {
    const entries = specification.split(/[, \t]+/u);
    let marker = "";
    for (const entry of entries) {
      if (!entry) continue;
      const prefix = entry.match(/^[+/]+/u)?.[0] ?? "";
      if (prefix) marker = prefix.at(-1)!;
      const number = entry.slice(prefix.length);
      if (!number) continue;
      if (!/^[0-9]+$/u.test(number)) throw new UsageError(`tab size contains invalid character(s): '${number}'`);
      const stop = integer(number);
      if (marker === "+") {
        if (relativeRepeat) throw new UsageError("repeating tab stop must be last");
        relativeRepeat = stop;
      } else if (marker === "/") {
        if (absoluteRepeat) throw new UsageError("repeating tab stop must be last");
        absoluteRepeat = stop;
      } else {
        stops.push(stop);
      }
    }
  };
  const args = session.context.args;
  const operands: string[] = [];
  let all = false, firstOnly = false, ended = false, digits = "";
  for (let index = 0; index < args.length; index++) {
    const arg = args[index]!;
    if (ended || arg === "-" || !arg.startsWith("-")) {
      operands.push(arg);
      ended ||= session.context.env.POSIXLY_CORRECT !== undefined;
      continue;
    }
    if (arg === "--") { ended = true; continue; }
    if (arg.startsWith("--")) {
      const equal = arg.indexOf("=");
      const name = arg.slice(2, equal < 0 ? undefined : equal);
      const matches = ["all", "tabs", "first-only", "help", "version"].filter(option => name.length > 0 && option.startsWith(name));
      if (matches.length !== 1) throw new UsageError(`unrecognized option '${arg}'`);
      const option = matches[0]!;
      if (option === "tabs") {
        const value = equal < 0 ? args[++index] : arg.slice(equal + 1);
        if (value === undefined) throw new UsageError("option '--tabs' requires an argument");
        addTabs(value);
        all = true;
      } else {
        if (equal >= 0) throw new UsageError(`option '--${option}' does not take an argument`);
        if (option === "all") all = true;
        else if (option === "first-only") firstOnly = true;
        else return { information: gnuInformationSync("unexpand", [`--${option}`])! };
      }
      continue;
    }
    for (let offset = 1; offset < arg.length; offset++) {
      const option = arg[offset]!;
      if (option === "a") all = true;
      else if (option === "t") {
        const value = arg.slice(offset + 1) || args[++index];
        if (value === undefined) throw new UsageError("option requires an argument -- 't'");
        addTabs(value);
        all = true;
        break;
      } else if (option >= "0" && option <= "9") digits += option;
      else if (option === ",") {
        if (digits) { addTabs(digits); digits = ""; }
      } else throw new UsageError(`invalid option -- '${option}'`);
    }
  }
  // GNU accumulates legacy digits across options and finalizes ordering after information.
  if (digits) addTabs(digits);
  for (let index = 0; index < stops.length; index++) {
    if (stops[index] === 0) throw new UsageError("tab size cannot be 0");
    if (stops[index]! <= (stops[index - 1] ?? 0)) throw new UsageError("tab stops must be ascending");
  }
  if (absoluteRepeat && relativeRepeat) throw new UsageError("'/' specifier is mutually exclusive with '+'");
  let repeat = absoluteRepeat || relativeRepeat;
  const relative = relativeRepeat !== 0;
  if (!stops.length && !repeat) repeat = 8;
  if (stops.length === 1 && !repeat) repeat = stops.pop()!;
  if (!stops.length && repeat > 0 && !relative) {
    return { operands, all: all && !firstOnly, nextTab: (column: number) => {
      const next = column + repeat - (column % repeat);
      if (next > Number.MAX_SAFE_INTEGER) session.check(next, Number.MAX_SAFE_INTEGER, "column");
      return next;
    } };
  }
  return { operands, all: all && !firstOnly, nextTab: (column: number) => {
    let lower = 0, upper = stops.length;
    while (lower < upper) {
      session.charge();
      const middle = Math.floor((lower + upper) / 2);
      if (stops[middle]! <= column) lower = middle + 1; else upper = middle;
    }
    if (lower < stops.length) return stops[lower]!;
    if (!repeat) return undefined;
    const origin = relative ? stops.at(-1) ?? 0 : 0;
    const next = column + repeat - (column - origin) % repeat;
    session.check(next, Number.MAX_SAFE_INTEGER, "column");
    return next;
  } };
}

export function createUnexpandWithSettings(limits: StreamFormatLimits): CommandDefinition {
  return command("unexpand", limits, async session => {
    const parsed = parseArguments(session);
    if (parsed.information !== undefined) {
      await session.text(parsed.information);
      return;
    }
    const { nextTab, all } = parsed;
    const output = new ByteOutput(session);
    let column = 0, initial = true, active = true;
    let pendingStart = 0, pendingCount = 0, pendingTab = false;
    const flushBlanksSlow = async (startPos: number, convertSingle: boolean, firstWait: Promise<void>, stepCharged = false): Promise<void> => {
      await firstWait;
      let position = startPos;
      while (position < column) {
        if (!stepCharged) {
          const s = session.step();
          if (s) await s;
        }
        stepCharged = false;
        const stop = nextTab(position);
        if (stop !== undefined && stop <= column && (stop - position > 1 || convertSingle)) {
          const b = output.byte(9);
          if (b) await b;
          position = stop;
        } else {
          const b = output.byte(32);
          if (b) await b;
          position++;
        }
      }
      pendingCount = 0; pendingTab = false;
    };
    const flushBlanks = (): void | Promise<void> => {
      if (!pendingCount) return;
      let position = pendingStart;
      const convertSingle = initial || pendingCount > 1 || pendingTab;
      while (position < column) {
        const s = session.step();
        if (s) return flushBlanksSlow(position, convertSingle, s, true);
        const stop = nextTab(position);
        if (stop !== undefined && stop <= column && (stop - position > 1 || convertSingle)) {
          position = stop;
          const b = output.byte(9);
          if (b) return flushBlanksSlow(position, convertSingle, b);
        } else {
          position++;
          const b = output.byte(32);
          if (b) return flushBlanksSlow(position, convertSingle, b);
        }
      }
      pendingCount = 0; pendingTab = false;
    };
    await session.files(session.names(parsed.operands), async source => {
      for await (const chunk of source) {
        for (let i = 0; i < chunk.length; i++) {
          const byte = chunk[i]!;
          const s = session.step();
          if (s) await s;
          if (active && (byte === 32 || byte === 9)) {
            const stop = nextTab(column);
            if (stop !== undefined) {
              if (!pendingCount) pendingStart = column;
              pendingCount++;
              pendingTab ||= byte === 9;
              column = byte === 9 ? stop : column + 1;
              session.check(column, Number.MAX_SAFE_INTEGER, "column");
              continue;
            }
            const fb = flushBlanks();
            if (fb) await fb;
            active = false;
          } else if (pendingCount) {
            const fb = flushBlanks();
            if (fb) await fb;
          }
          const b = output.byte(byte);
          if (b) await b;
          if (byte === 10) { column = 0; initial = true; active = true; }
          else if (active) {
            if (byte === 8) column = Math.max(0, column - 1);
            else if (byte !== 0) column++;
            session.check(column, Number.MAX_SAFE_INTEGER, "column");
            initial = false;
            if (!all) active = false;
          }
        }
        await output.flush();
      }
    });
    const fb = flushBlanks();
    if (fb) await fb;
    await output.flush();
  });
}
