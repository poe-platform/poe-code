import type { CommandDefinition, VirtualShellPlugin } from "safe-bash-contracts";
import { portableWidth } from "safe-bash-command-fold";
import { options as parseOptions, UsageError } from "safe-bash-io-engine/internal";
import { command, settings, type StreamInspectionCommandsOptions, type StreamInspectionLimits } from "safe-bash-text-stream-engine/stream-inspection/shared";

export type ColrmCommandsOptions = StreamInspectionCommandsOptions;
export type ColrmLimits = StreamInspectionLimits;

function columnOperand(text: string): bigint {
  let index = 0;
  while (index < text.length && " \t\n\v\f\r".includes(text[index]!)) index++;
  if (text[index] === "+") index++;
  if (index === text.length) throw new UsageError(`invalid number '${text}'`);
  let column = 0n;
  for (; index < text.length; index++) {
    const digit = text.charCodeAt(index) - 48;
    if (digit < 0 || digit > 9) throw new UsageError(`invalid number '${text}'`);
    column = column * 10n + BigInt(digit);
    if (column > 18446744073709551615n) throw new UsageError(`invalid number '${text}'`);
  }
  return column;
}

export function createColrmCommand(options: ColrmCommandsOptions = {}): CommandDefinition {
  const limits = settings(options);
  return command("colrm", limits, async session => {
    const encoder = new TextEncoder();
    let parsed;
    try {
      parsed = parseOptions(session.context.args, "hV", { help: "h", version: "V" },
        false, undefined, undefined, flag => { throw flag; });
    } catch (flag) {
      if (flag !== "h" && flag !== "V") throw flag;
      await session.output(encoder.encode(flag === "h"
        ? "Usage: colrm [startcol [endcol]]\nRemove inclusive, one-based display columns from standard input.\nOmit endcol to remove through the end of each line.\n  -h, --help\n  -V, --version\n"
        : "colrm (safe-bash virtual implementation)\n"));
      return;
    }
    const start = parsed.operands[0] === undefined ? 0n : columnOperand(parsed.operands[0]);
    const end = parsed.operands[1] === undefined ? 0n : columnOperand(parsed.operands[1]);
    const capacity = Math.min(16384, limits.maxChunkBytes);
    let pending = "", pendingBytes = 0, outputBytes = 0;
    const flush = () => {
      const bytes = encoder.encode(pending);
      pending = ""; pendingBytes = 0;
      return session.buffered.write(bytes);
    };
    const append = (text: string, size: number) => {
      pending += text; pendingBytes += size;
      if (pendingBytes >= capacity) return flush();
    };
    const output = (text: string): void | Promise<void> => {
      // Each fragment is one code point or ASCII padding. Admit and charge it
      // exactly as Session.output does, but encode only bounded batches.
      const point = text.codePointAt(0)!;
      const size = point < 0x80 ? text.length : point < 0x800 ? 2 : point < 0x10000 ? 3 : 4;
      session.check(outputBytes + size, limits.maxOutputBytes, "output");
      outputBytes += size;
      if (size > capacity) return (async () => {
        if (pendingBytes) await flush();
        const bytes = encoder.encode(text);
        for (let offset = 0; offset < bytes.length; offset += capacity) {
          const step = session.step(); if (step) await step;
          await session.buffered.write(bytes.subarray(offset, offset + capacity));
        }
      })();
      const step = session.step();
      if (step) return step.then(() => append(text, size));
      return append(text, size);
    };
    let column = 0n, cutting = false, finished = false;
    const consume = async (text: string) => {
      for (const character of text) {
        const step = session.step(); if (step) await step;
        let retained = "";
        if (character === "\n") {
          column = 0n; cutting = false; finished = false;
          retained = character;
        } else if (finished) {
          // Reversed ranges can generate arbitrarily much padding: admit and
          // checkpoint each space without allocating the whole expansion.
          while (column > end) {
            const write = output(" "); if (write) await write;
            column--;
          }
          retained = character;
        } else {
          const width = character === "\t" ? 8n - column % 8n
            : character === "\b" ? (column > 0n ? -1n : 0n) : BigInt(Math.max(0, portableWidth(character.codePointAt(0)!)));
          const previous = column;
          column += width;
          if (!cutting && column < start) retained = character;
          else {
            if (!cutting) {
              cutting = true;
              if (width > 1n && previous < start - 1n) retained = " ".repeat(Number(start - 1n - previous));
            }
            if (end !== 0n && column >= end) finished = true;
          }
        }
        if (retained) { const write = output(retained); if (write) await write; }
      }
    };
    const decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
    await session.files(["-"], async source => {
      try {
        for await (const bytes of source) {
          if (start === 0n) await session.output(bytes);
          else {
            for (let offset = 0; offset < bytes.length;) {
              // ASCII runs cannot contain a later decoding error. Feed non-ASCII
              // bytes individually so a fatal error preserves preceding output.
              let end = offset + 1;
              if (bytes[offset]! < 128) while (end < bytes.length && bytes[end]! < 128) end++;
              const text = decoder.decode(bytes.subarray(offset, end), { stream: true });
              if (text) await consume(text);
              offset = end;
            }
            // Publish before asking for another input chunk, preserving backpressure.
            if (pendingBytes) await flush();
          }
        }
        if (start !== 0n) await consume(decoder.decode());
      } finally {
        // Accepted output survives malformed input and exhausted budgets.
        if (pendingBytes && !session.signal.aborted) await flush();
      }
    });
  });
}

export function createColrmCommands(options: ColrmCommandsOptions = {}): readonly CommandDefinition[] {
  return [createColrmCommand(options)];
}
export function colrmCommands(options: ColrmCommandsOptions = {}): VirtualShellPlugin {
  return { name: "colrm-commands", setup(host) {
    for (const command of createColrmCommands(options)) host.commands.register(command, { replace: options.replace ?? false });
  } };
}
