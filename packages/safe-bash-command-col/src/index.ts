import type { CommandDefinition, VirtualShellPlugin } from "safe-bash-contracts";
import { portableWidth } from "safe-bash-command-fold";
import { options as parseOptions, diagnostic, UsageError, type ParsedOptions } from "safe-bash-io-engine/internal";
import { command, settings, type StreamInspectionCommandsOptions, type StreamInspectionLimits } from "safe-bash-text-stream-engine/stream-inspection/shared";

export type ColCommandsOptions = StreamInspectionCommandsOptions;
export type ColLimits = StreamInspectionLimits;

export function createColCommand(options: ColCommandsOptions = {}): CommandDefinition {
  const limits = settings(options);
  return command("col", limits, async session => {
    const encoder = new TextEncoder();
    let tabOption: "h" | "x" | undefined;
    let bufferLines = 32;
    let parsed: ParsedOptions;
    let optionFailure = false;
    try {
      parsed = parseOptions(session.context.args, "bfhxpHVl:", {
        "no-backspaces": "b", fine: "f", tabs: "h", spaces: "x", pass: "p", lines: "l", help: "H", version: "V",
      }, false, undefined, undefined, (flag, value) => {
        if (flag === "H" || flag === "V") throw flag;
        if (flag === "h" || flag === "x") {
          if (tabOption !== undefined && tabOption !== flag) {
            optionFailure = true;
            throw new UsageError("mutually exclusive arguments: --tabs --spaces");
          }
          tabOption = flag;
        }
        if (flag === "l") {
          let start = 0;
          while (start < value!.length && " \t\n\r\v\f".includes(value![start]!)) start++;
          const trimmed = value!.slice(start);
          const digits = trimmed.startsWith("+") ? trimmed.slice(1) : trimmed;
          bufferLines = Number(digits);
          if (!digits || [...digits].some(char => char < "0" || char > "9") || !Number.isInteger(bufferLines) || bufferLines > 0xffffffff) {
            optionFailure = true;
            throw new UsageError(`bad -l argument: '${value}'`);
          }
        }
      });
      if (parsed.operands.length) throw new UsageError("bad usage");
    } catch (error) {
      if (error === "H" || error === "V") {
        await session.output(encoder.encode(error === "H"
          ? "\nUsage:\n col [options]\n\nFilter out reverse line feeds from standard input.\n\nOptions:\n -b, --no-backspaces    do not output backspaces\n -f, --fine             permit forward half line feeds\n -p, --pass             pass unknown control sequences\n -h, --tabs             convert spaces to tabs\n -x, --spaces           convert tabs to spaces\n -l, --lines NUM        buffer at least NUM lines\n -H, --help             display this help\n -V, --version          display version\n\nFor more details see col(1).\n"
          : "col from util-linux 2.39.3\n"));
        return;
      }
      if (!(error instanceof UsageError)) throw error;
      const message = error.message.replace("does not take an argument", "doesn't allow an argument");
      await diagnostic(session.context, new UsageError(message + (optionFailure ? "" : "\nTry 'col --help' for more information.")));
      session.failed = true;
      return;
    }
    const locale = session.context.env.LC_ALL || session.context.env.LC_CTYPE || session.context.env.LANG || "C.UTF-8";
    const charset = locale.toUpperCase().split("@")[0]!;
    const utf8 = charset.endsWith("UTF-8") || charset.endsWith("UTF8");
    if (!utf8 && charset !== "C" && charset !== "POSIX") {
      throw new UsageError(`unsupported character locale: ${locale}; expected C, POSIX, or UTF-8`);
    }
    const tabs = tabOption !== "x";
    const noBackspaces = parsed.flags.has("b");
    const fine = parsed.flags.has("f");
    const rows = new Map<number, Map<number, { text: string; width: number; alternate: boolean }[]>>();
    let row = 0, column = 0, lastLine = -Infinity, firstLine = 0, maxMotion = 0, retained = 0, escape = false, alternate = false;
    let lastWidth = 1;
    let flushedHalfLines = 0, warned = false;
    const scale = fine ? 1 : 2;
    const advance = async (distance: number) => {
      const fullLines = fine ? Math.floor(distance / 2) : distance;
      for (let index = 0; index < fullLines; index++) {
        const step = session.step(); if (step) await step;
        await session.output(Uint8Array.of(10));
      }
      if (fine && distance % 2) await session.output(encoder.encode(fullLines ? "\x1b9" : "\x1b9\r"));
    };
    let outputLine = 0, outputAlternate = false, started = false;
    const flush = async (before: number) => {
      if (!started) { outputLine = firstLine; started = true; }
      for (const [lineNumber, line] of [...rows].sort((a, b) => a[0] - b[0])) {
        if (lineNumber >= before) break;
        const step = session.step(); if (step) await step;
        await advance(lineNumber - outputLine);
        outputLine = lineNumber;
        let outputColumn = 0;
        for (const cells of line.values()) for (const cell of cells) retained -= encoder.encode(cell.text).length;
        for (const [position, cells] of [...line].sort((a, b) => a[0] - b[0])) {
          if (noBackspaces && position < outputColumn) break;
          while (outputColumn < position) {
            const step = session.step(); if (step) await step;
            const nextTab = outputColumn + 8 - outputColumn % 8;
            const useTab = tabs && nextTab <= position && nextTab > outputColumn + 1;
            await session.output(Uint8Array.of(useTab ? 9 : 32));
            outputColumn = useTab ? nextTab : outputColumn + 1;
          }
          for (let index = 0; index < cells.length; index++) {
            const cell = cells[index]!;
            if (index) await session.output(encoder.encode("\b".repeat(Math.max(0, cells[index - 1]!.width))));
            if (cell.alternate !== outputAlternate) {
              await session.output(Uint8Array.of(cell.alternate ? 14 : 15));
              outputAlternate = cell.alternate;
            }
            const bytes = encoder.encode(cell.text);
            await session.output(bytes);
          }
          // Keep the existing column-zero boundary; native unsigned wraparound
          // can otherwise request enormous padding after a leading control.
          outputColumn = Math.max(0, outputColumn + cells.at(-1)!.width);
        }
        rows.delete(lineNumber);
      }
    };
    const consume = async (text: string) => {
      for (const character of text) {
        const step = session.step(); if (step) await step;
        if (escape) {
          escape = false;
          if (character === "7" || character === "\x07") row -= 2;
          else if (character === "8" || character === "\x08") row--;
          else if (character === "9" || character === "\x09") { row++; maxMotion = Math.max(maxMotion, row); lastLine = Math.max(lastLine, Math.ceil(row / 2)); }
          continue;
        }
        if (character === "\x1b") { escape = true; continue; }
        if (character === "\n") { row += 2; column = 0; maxMotion = Math.max(maxMotion, row); lastLine = Math.max(lastLine, Math.ceil(row / 2)); continue; }
        if (character === "\v") { row -= 2; continue; }
        if (character === "\r") { column = 0; continue; }
        if (character === "\b") { if (column > 0) column = Math.max(0, column - lastWidth); continue; }
        if (character === "\t") { column += 8 - column % 8; continue; }
        if (character === " ") { column++; continue; }
        if (character === "\x0e" || character === "\x0f") { alternate = character === "\x0e"; continue; }
        const codePoint = character.codePointAt(0)!;
        const width = portableWidth(codePoint);
        // C.UTF-8 iswspace excludes nonbreaking spaces. Whitespace moves the
        // cursor without retaining a cell, even when passing unknown controls.
        if (character === "\f" || codePoint === 0x2028 || codePoint === 0x2029) continue;
        if (codePoint === 0x1680 || codePoint >= 0x2000 && codePoint <= 0x200a && codePoint !== 0x2007
          || codePoint === 0x205f || codePoint === 0x3000) {
          column += Math.max(0, width);
          continue;
        }
        if ((width < 0 || character === "\0") && !parsed.flags.has("p")) continue;
        session.check(column + 1, limits.maxRecordBytes, "column");
        let position = fine ? row : Math.ceil(row / 2);
        const floor = firstLine + flushedHalfLines / scale;
        if (flushedHalfLines && position < floor) {
          if (!warned) {
            await session.context.stderr.write(encoder.encode(`col: warning: can't back up ${row < 0 ? "past first line" : "-- line already flushed"}.\n`));
            warned = true;
          }
          row += (floor - position) * scale;
          position = floor;
        }
        firstLine = Math.min(firstLine, position);
        // Native col batches flushing with a 32-half-line margin and only
        // advances the retained window when it encounters a stored character.
        if (position * scale - flushedHalfLines >= bufferLines * 2 + 32) {
          flushedHalfLines = position * scale - bufferLines * 2;
          await flush(firstLine + flushedHalfLines / scale);
        }
        let line = rows.get(position);
        if (!line) { line = new Map(); rows.set(position, line); }
        const cell = { text: character, width, alternate };
        const previous = line.get(column);
        if (noBackspaces && previous) {
          for (const old of previous) retained -= encoder.encode(old.text).length;
        }
        retained += encoder.encode(character).length;
        session.check(retained, limits.maxRecordBytes, "record");
        if (noBackspaces || !previous) line.set(column, [cell]);
        else previous.push(cell);
        lastWidth = cell.width;
        column += Math.max(0, cell.width);
        lastLine = Math.max(lastLine, position + 1);
      }
    };
    const decoder = utf8 ? new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }) : undefined;
    await session.files(["-"], async source => {
      for await (const bytes of source) {
        if (decoder) await consume(decoder.decode(bytes, { stream: true }));
        else {
          // util-linux feeds each undecodable C-locale byte back through the
          // cursor machinery as four ASCII characters. Bound that expansion.
          for (let offset = 0; offset < bytes.length; offset += 4096) {
            let text = "";
            for (const byte of bytes.subarray(offset, offset + 4096)) {
              text += byte < 128 ? String.fromCharCode(byte) : `\\x${byte.toString(16)}`;
            }
            await consume(text);
          }
        }
      }
      if (decoder) await consume(decoder.decode());
    });
    if (maxMotion === 0 && column === 0) return;
    lastLine = Math.max(lastLine, firstLine + 1);
    await flush(Infinity);
    if (outputAlternate) await session.output(Uint8Array.of(15));
    if (fine) {
      let trailing = maxMotion - Math.max(0, outputLine);
      if (maxMotion % 2) trailing++;
      else if (!trailing) trailing = 2;
      await advance(trailing);
    } else await advance(Math.max(1, lastLine - Math.max(0, outputLine)));
  });
}

export function createColCommands(options: ColCommandsOptions = {}): readonly CommandDefinition[] {
  return [createColCommand(options)];
}
export function colCommands(options: ColCommandsOptions = {}): VirtualShellPlugin {
  return { name: "col-commands", setup(host) {
    for (const command of createColCommands(options)) host.commands.register(command, { replace: options.replace ?? false });
  } };
}
