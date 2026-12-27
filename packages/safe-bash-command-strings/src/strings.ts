import packageMetadata from "../package.json" with { type: "json" };
import type { ByteSource, CommandDefinition } from "safe-bash-contracts";
import { UsageError, value } from "safe-bash-io-engine/internal";
import { numericOptions } from "safe-bash-text-stream-engine/stream-inspection/numeric-options";
import { command, RecordBuffer, type StreamInspectionLimits } from "safe-bash-text-stream-engine/stream-inspection/shared";
import { dataFiles } from "./data-files.js";
import { objectTargets } from "./object.js";
import { responseArguments } from "./response-files.js";

function minimumLength(specification: string): number {
  // GNU strings uses strtoul with base zero and excludes UINT_MAX itself.
  const match = /^[\t-\r ]*\+?(0[xX][0-9a-fA-F]+|0[0-7]*|[1-9][0-9]*)$/u.exec(specification);
  if (!match || match[0] !== specification) throw new UsageError(`invalid number '${specification}'`);
  const digits = match[1]!;
  const radix = digits.startsWith("0x") || digits.startsWith("0X") ? 16 : digits.startsWith("0") ? 8 : 10;
  const minimum = Number.parseInt(digits, radix);
  if (minimum < 1 || minimum >= 4294967295) throw new UsageError(`invalid number '${specification}'`);
  return minimum;
}

export function createStringsWithSettings(limits: StreamInspectionLimits): CommandDefinition {
  return command("strings", limits, async session => {
    let radix: string | undefined;
    let data = false;
    const args = await responseArguments(session);
    const information = { text: "" };
    let parsed: ReturnType<typeof numericOptions>;
    try {
      parsed = numericOptions(args, "adfohHvVn:s:t:we:U:T:", {
        all: "a", "print-file-name": "f", bytes: "n", "output-separator": "s", radix: "t", "include-all-whitespace": "w",
        encoding: "e", unicode: "U", data: "d", target: "T", help: "h", version: "v",
      }, undefined, (key, specification) => {
        if (key === "h" || key === "H" || key === "v" || key === "V") {
          information.text = key === "h" || key === "H" ? `Usage: strings [OPTION]... [FILE]...
Print printable character sequences from files or standard input.
  -a, --all                   scan the whole file (default)
  -d, --data                  scan loaded object data sections
  -f, --print-file-name       print each file name
  -n, --bytes=NUMBER          minimum sequence length (default 4)
  -t, --radix={o,d,x}         print offsets in octal, decimal or hex
  -o                         print octal offsets
  -s, --output-separator=STR  separate sequences with STR
  -w, --include-all-whitespace  include all whitespace
  -e, --encoding={s,S,b,l,B,L}  select character encoding
  -U, --unicode={default,invalid,locale,hex,escape,highlight}
  -T, --target=TARGET         select object format
  -h, -H, --help              display this help and exit
  -v, -V, --version           display version and exit
  @FILE                      read options and file names from FILE
Supported targets:
${objectTargets.map(target => `  ${target}`).join("\n")}
` : `strings (safe-bash) ${packageMetadata.version}\n`;
          throw information;
        }
        if (key === "a" || key === "d") data = key === "d";
        if (key === "o") radix = "o";
        if (key === "t") {
          if (specification === undefined || !["d", "o", "x"].includes(specification)) throw new UsageError(`invalid radix '${specification}'`);
          radix = specification;
        }
      });
    } catch (error) {
      if (error !== information) throw error;
      await session.output(new TextEncoder().encode(information.text));
      return;
    }
    const target = value(parsed, "T");
    if (target !== undefined && !objectTargets.includes(target)) throw new UsageError(`unsupported target '${target}'`);
    let encoding = value(parsed, "e") ?? "s";
    if (!["s", "S", "l", "b", "L", "B"].includes(encoding)) throw new UsageError(`invalid encoding '${encoding}'`);
    const modes: Readonly<Record<string, string>> = { d: "default", i: "invalid", l: "locale", x: "hex", e: "escape", h: "highlight" };
    const selection = value(parsed, "U") ?? "default";
    const unicode = modes[selection] ?? selection;
    if (!["default", "invalid", "locale", "hex", "escape", "highlight"].includes(unicode)) throw new UsageError(`invalid Unicode option '${selection}'`);
    const highlight = unicode === "highlight" && session.context.shellPredicates?.terminal(1);
    if (unicode !== "default") encoding = "S";
    const width = encoding === "l" || encoding === "b" ? 2 : encoding === "L" || encoding === "B" ? 4 : 1;
    const separator = new TextEncoder().encode(value(parsed, "s") ?? "\n");
    let minimum = 4;
    for (const specification of parsed.values.get("n") ?? []) minimum = minimumLength(specification);
    if (parsed.legacyValue !== undefined) minimum = minimumLength(parsed.legacyValue);
    const files = parsed.operands.filter(name => name !== "-");
    if (parsed.operands.length && !files.length) throw new UsageError("missing file operand after '-' (use no operands for stdin)");
    const encoder = new TextEncoder();
    const scan = async (source: ByteSource, name: string, regionOffset = 0) => {
      // Finite budgets retain the original write boundaries and partial output.
      const batch = limits.maxSteps === Infinity && limits.maxOutputBytes === Infinity && limits.maxRecordBytes === Infinity
        ? new Uint8Array(Math.min(16384, limits.maxChunkBytes)) : undefined;
      let batchSize = 0;
      const drain = async () => {
        const size = batchSize;
        batchSize = 0;
        if (size) await session.output(batch!.subarray(0, size));
      };
      const write = (bytes: Uint8Array): void | Promise<void> => {
        if (!bytes.length) return;
        if (!batch) return session.output(bytes);
        if (bytes.length <= batch.length - batchSize) {
          batch.set(bytes, batchSize);
          batchSize += bytes.length;
          return;
        }
        return drain().then(() => {
          if (bytes.length >= batch.length) return session.output(bytes);
          else { batch.set(bytes); batchSize = bytes.length; }
        });
      };
      const record = new RecordBuffer(session);
      let offset = 0, start = 0, characters = 0, recordBytes = 0;
      let emitting = false;
      const unit: number[] = [];
      const utf8: number[] = [];
      let utf8Width = 0;
      const output = (): void | Promise<void> => {
        let pending: void | Promise<void> = undefined;
        if (!emitting) {
          const label = parsed.flags.has("f") ? `${name === "-" ? "{standard input}" : name}: ` : "";
          const location = radix === undefined ? "" : `${start.toString(radix === "x" ? 16 : radix === "o" ? 8 : 10).padStart(7, " ")} `;
          if (label || location) pending = write(encoder.encode(label + location));
          emitting = true;
        }
        const bytes = record.view();
        const result = pending ? pending.then(() => write(bytes)) : write(bytes);
        record.clear();
        return result;
      };
      const flush = (): void | Promise<void> => {
        let result: void | Promise<void> = undefined;
        if (characters >= minimum) {
          const pending = output();
          result = pending ? pending.then(() => write(separator)) : write(separator);
        }
        record.clear();
        characters = 0;
        recordBytes = 0;
        emitting = false;
        return result;
      };
      const append = (bytes: readonly number[], position: number) => {
        if (!characters) start = regionOffset + position;
        recordBytes += bytes.length;
        session.check(recordBytes, limits.maxRecordBytes, "record");
        for (const byte of bytes) record.push(byte);
        characters++;
      };
      const single = async (byte: number, position: number) => {
        if (!utf8.length) {
          utf8Width = byte >= 0xc0 && byte < 0xe0 ? 2 : byte >= 0xe0 && byte < 0xf0 ? 3 : byte >= 0xf0 && byte < 0xf8 ? 4 : 0;
          if (!utf8Width) { await flush(); return; }
        } else if (byte < 0x80 || byte >= 0xc0) {
          utf8.length = 0;
          await flush();
          await single(byte, position);
          return;
        }
        utf8.push(byte);
        if (utf8.length < utf8Width) return;
        if (unicode === "invalid") await flush();
        else if (unicode === "locale") append(utf8, position - utf8.length + 1);
        else {
          let text: string;
          if (unicode === "hex") text = `<0x${utf8.map(value => value.toString(16).padStart(2, "0")).join("")}>`;
          else {
            // GNU strings 2.44 retains its historical four-byte escape calculation.
            let code = utf8[0]! & (utf8Width === 2 ? 31 : 15);
            for (const continuation of utf8.slice(1)) code = code * 64 + (continuation & 63);
            if (utf8Width === 4) code = ((utf8[0]! & 7) << 22) | ((utf8[1]! & 63) << 14) | ((utf8[2]! & 63) << 6) | (utf8[3]! & 63);
            text = `\\u${code.toString(16).padStart(utf8Width === 4 ? 6 : 4, "0")}`;
            if (highlight) text = `\x1b[31;47m${text}\x1b[0m`;
          }
          append([...new TextEncoder().encode(text)], position - utf8.length + 1);
        }
        utf8.length = 0;
      };
      for await (const chunk of source) {
        for (let index = 0; index < chunk.length; index++) {
          const byte = chunk[index]!;
          const s = session.step();
          if (s) await s;
          if (width === 1) {
            if (unicode !== "default" && byte >= 128) await single(byte, offset);
            else {
              if (utf8.length) { utf8.length = 0; await flush(); }
              if (byte === 9 || byte >= 32 && (byte <= 126 || encoding === "S" && byte >= 128) || parsed.flags.has("w") && byte >= 10 && byte <= 13) {
                if (batch && emitting && record.size === 0 && unicode === "default") {
                  // Once the minimum prefix is emitted, retain printable input as
                  // bounded spans. Keep every byte's cooperative checkpoint.
                  let end = index + 1;
                  const maximum = Math.min(chunk.length, index + 16384);
                  while (end < maximum) {
                    const next = chunk[end]!;
                    if (!(next === 9 || next >= 32 && (next <= 126 || encoding === "S" && next >= 128)
                      || parsed.flags.has("w") && next >= 10 && next <= 13)) break;
                    const step = session.step();
                    if (step) await step;
                    end++;
                  }
                  const size = end - index;
                  characters += size;
                  recordBytes += size;
                  offset += size;
                  const pending = write(chunk.subarray(index, end));
                  if (pending) await pending;
                  index = end - 1;
                  continue;
                }
                if (!characters) start = regionOffset + offset;
                session.check(++recordBytes, limits.maxRecordBytes, "record");
                record.push(byte);
                characters++;
              } else if (characters) {
                const pending = flush();
                if (pending) await pending;
              }
            }
          } else {
            unit.push(byte);
            if (unit.length === width) {
              const little = encoding === "l" || encoding === "L";
              let code = 0;
              for (let index = 0; index < width; index++) code = code * 256 + unit[little ? width - index - 1 : index]!;
              if (code === 9 || code >= 32 && code <= 126 || parsed.flags.has("w") && code >= 10 && code <= 13) {
                append([code], offset - width + 1);
                unit.length = 0;
              } else {
                if (characters) await flush();
                // GNU strings retries one byte after a non-graphic wide unit.
                unit.shift();
              }
            }
          }
          if (characters >= minimum && (!emitting || record.size >= 16384)) {
            const pending = output();
            if (pending) await pending;
          }
          offset++;
        }
        if (characters >= minimum && record.size) await output();
        await drain();
      }
      await flush();
      await drain();
    };
    const names = session.names(files);
    if (data && files.length) await dataFiles(session, parsed.operands, target, scan);
    else await session.files(names, scan);
  });
}
