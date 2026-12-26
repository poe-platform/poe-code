import { commandRuntimeIdentity, getCommandArguments, isFsError, type CommandDefinition, type VirtualShellPlugin } from "safe-bash-contracts";
import { InputByteBudget, collectBytes, writeBytes } from "safe-bash-contracts/io";
import { yieldTurn } from "safe-bash-contracts/yield";
import { BytePath } from "@poe-code/safe-fs/contracts";
import { readFuseFile } from "@poe-code/safe-fs/runtime-core";
import packageMetadata from "../package.json" with { type: "json" };

export interface WdiffLimits { readonly maxInputBytes: number; readonly maxMatrixCells: number }
export interface WdiffCommandsOptions { readonly limits?: Partial<WdiffLimits>; readonly replace?: boolean }

interface Word { text: string; key: string; space: string }
function spaceByte(byte: number): boolean {
  return byte === 32 || (byte >= 9 && byte <= 13);
}

async function readWords(bytes: Uint8Array, signal: AbortSignal, ignoreCase: boolean) {
  let count = 0; let inWord = false;
  // One code unit per byte keeps invalid UTF-8 and distinct byte words intact.
  let text = "";
  let folded = "";
  for (let start = 0; start < bytes.length; start += 16384) {
    const chunk = bytes.subarray(start, start + 16384);
    for (let offset = 0; offset < chunk.length; offset++) {
      const next = !spaceByte(chunk[offset]!);
      if (next && !inWord) count++;
      inWord = next;
    }
    text += String.fromCharCode(...chunk);
    // C-locale case folding must not reinterpret non-ASCII bytes as Unicode.
    if (ignoreCase) folded += String.fromCharCode(...chunk.map(byte => byte >= 65 && byte <= 90 ? byte + 32 : byte));
    await yieldTurn(signal);
  }
  return { text, key: ignoreCase ? folded : text, count };
}

async function words({ text, key }: Awaited<ReturnType<typeof readWords>>, signal: AbortSignal) {
  const result: Word[] = [];
  let offset = 0;
  while (offset < text.length) {
    const start = offset;
    while (offset < text.length && spaceByte(text.charCodeAt(offset))) {
      if (++offset % 16384 === 0) await yieldTurn(signal);
    }
    const space = text.slice(start, offset);
    const first = offset;
    while (offset < text.length && !spaceByte(text.charCodeAt(offset))) {
      if (++offset % 16384 === 0) await yieldTurn(signal);
    }
    if (first === offset) return { words: result, trailing: space };
    result.push({ space, text: text.slice(first, offset), key: key.slice(first, offset) });
  }
  return { words: result, trailing: "" };
}

export function createWdiffCommand(options: WdiffCommandsOptions = {}): CommandDefinition {
  const maxInputBytes = InputByteBudget.limit(options.limits?.maxInputBytes ?? 8 * 1024 * 1024);
  const maxMatrixCells = InputByteBudget.limit(options.limits?.maxMatrixCells ?? 4_000_000);
  return {
    name: "wdiff", runtimeIdentity: commandRuntimeIdentity,
    async execute(context) {
      const budget = new InputByteBudget(maxInputBytes, context.inputBudget);
      return budget.run(context, async context => {
        const argumentValues = getCommandArguments(context);
        const args = argumentValues.args;
        const operands: (Uint8Array | null)[] = [];
        const hidden = new Set<string>();
        const markers: Record<string, string> = {};
        let diffInput = false; let printer = false; let less = false; let avoidWraps = false;
        let ignoreCase = false; let statistics = false;
        let terminal: boolean | undefined;
        let information = ""; let optionsEnded = false; let error = "";
        const longOptions: Record<string, string> = {
          "diff-input": "d", statistics: "s", "ignore-case": "i", "no-deleted": "1", "no-inserted": "2", "no-common": "3",
          "start-delete": "w", "end-delete": "x", "start-insert": "y", "end-insert": "z",
          "avoid-wraps": "n", printer: "p", "less-mode": "l", terminal: "t", "auto-pager": "a",
          help: "h", version: "v", copyright: "C",
        };
        for (let index = 0; index < args.length && !information && !error; index++) {
          const arg = args[index]!;
          if (optionsEnded || arg === "-" || !arg.startsWith("-")) {
            const bytes = argumentValues.bytes(index)!;
            operands.push(bytes.length === 1 && bytes[0] === 45 ? null : bytes);
            continue;
          }
          if (arg === "--") { optionsEnded = true; continue; }
          const equals = arg.indexOf("=");
          const long = arg.startsWith("--");
          let name = arg.slice(2, equals < 0 ? undefined : equals);
          if (long && !Object.hasOwn(longOptions, name)) {
            const matches = Object.keys(longOptions).filter(option => option.startsWith(name));
            if (matches.length > 1) { error = `option is ambiguous: ${arg}`; break; }
            if (matches.length === 1) name = matches[0]!;
          }
          const flags = long ? (Object.hasOwn(longOptions, name) ? longOptions[name]! : "?") : arg.slice(1);
          for (let offset = 0; offset < flags.length; offset++) {
            const flag = flags[offset]!;
            if ("wxyz".includes(flag)) {
              // Recognized option prefixes are ASCII, so their offsets are byte offsets.
              const valueOffset = long ? (equals < 0 ? undefined : equals + 1)
                : (offset + 1 < flags.length ? offset + 2 : undefined);
              const bytes = valueOffset === undefined ? argumentValues.bytes(++index)
                : argumentValues.bytes(index)!.subarray(valueOffset);
              if (bytes === undefined) error = `option requires an argument: ${arg}`;
              else {
                // Match the byte-preserving representation used for file contents.
                markers[flag] = "";
                for (let start = 0; start < bytes.length; start += 16384) {
                  markers[flag] += String.fromCharCode(...bytes.subarray(start, start + 16384));
                  await yieldTurn(context.signal);
                }
              }
              break;
            }
            if (long && equals >= 0) { error = `option does not take an argument: ${arg}`; break; }
            if ("123".includes(flag)) hidden.add(flag);
            else if (flag === "i") ignoreCase = true;
            else if (flag === "d") diffInput = true;
            else if (flag === "s") statistics = true;
            else if (flag === "n") avoidWraps = true;
            else if (flag === "p") printer = true;
            else if (flag === "l") { printer = true; less = true; terminal ??= false; }
            else if (flag === "t" || flag === "K") terminal ??= true;
            else if (flag === "h" || flag === "v" || flag === "C") { information = flag; break; }
            // Command output is a stream, so auto-pager never launches a host process.
            else if (flag !== "a") { error = `unrecognized option: ${arg}`; break; }
          }
        }
        if (error) {
          await writeBytes(context.stderr, new TextEncoder().encode(`wdiff: ${error}\n`), context.signal);
          return { exitCode: 2 };
        }
        if (information) {
          await writeBytes(context.stdout, new TextEncoder().encode(
            information === "v" ? `wdiff (Safe Bash) ${packageMetadata.version}\n` :
            information === "C" ? "Copyright (c) 2026 Poe Platform\nMIT License.\n" :
            "Usage: wdiff [OPTION]... OLD NEW\nCompare whitespace-delimited words.\n" +
            "  -i, --ignore-case  Ignore ASCII letter case.\n" +
            "  -s, --statistics  Report word counts and percentages.\n" +
            "  -d, --diff-input [FILE]    read a unified diff (default: stdin)\n" +
            "  -1, --no-deleted    -2, --no-inserted    -3, --no-common\n" +
            "  -w, --start-delete STR    -x, --end-delete STR\n" +
            "  -y, --start-insert STR    -z, --end-insert STR\n" +
            "  -n, --avoid-wraps    -p, --printer    -l, --less-mode\n" +
            "  -t, --terminal (-K)    -a, --auto-pager (streamed output)\n" +
            "  -h, --help         Display this help and exit.\n" +
            "  -v, --version      Display the program version and exit.\n" +
            "  -C, --copyright    Display copyright and exit.\n"), context.signal);
          return { exitCode: 0 };
        }
        // No host termcap database is available in the portable command runtime.
        // ANSI terminals use underline/standout; dumb terminals retain text markers.
        let termStartDelete = ""; let termEndDelete = ""; let termStartInsert = ""; let termEndInsert = "";
        if (terminal) {
          const term = context.env.TERM;
          if (term !== "dumb" && term !== "ansi" && term !== "vt100" &&
              !["xterm", "screen", "tmux"].some(name => term === name || term?.startsWith(name + "-"))) {
            await writeBytes(context.stderr, new TextEncoder().encode(term
              ? `wdiff: unsupported terminal type: ${term}\n`
              : "wdiff: select a terminal through the TERM environment variable\n"), context.signal);
            return { exitCode: 2 };
          }
          if (term !== "dumb") {
            termStartDelete = "\x1b[4m"; termEndDelete = "\x1b[24m";
            termStartInsert = "\x1b[7m"; termEndInsert = "\x1b[27m";
          }
        }
        const deleteStart = markers.w ?? (printer || termStartDelete ? "" : "[-");
        const deleteEnd = markers.x ?? (printer || termEndDelete ? "" : "-]");
        const insertStart = markers.y ?? (printer || termStartInsert ? "" : "{+");
        const insertEnd = markers.z ?? (printer || termEndInsert ? "" : "+}");
        if (diffInput ? operands.length > 1 : operands.length !== 2 || operands.filter(name => name === null).length > 1) {
          await writeBytes(context.stderr, new TextEncoder().encode(diffInput
            ? "wdiff: expected at most one unified diff file\n"
            : "wdiff: expected two files (at most one stdin operand)\n"), context.signal);
          return { exitCode: 2 };
        }
        const inputs: Awaited<ReturnType<typeof readWords>>[] = [];
        for (const name of diffInput ? [operands[0]?.length ? operands[0] : null] : operands) {
          let bytes: Uint8Array;
          try {
            if (name === null) bytes = await collectBytes(context.stdin, { signal: context.signal });
            else {
              const prefix = name[0] === 47 || !name.length ? new Uint8Array() : new TextEncoder().encode(context.cwd + "/");
              const path = new Uint8Array(prefix.length + name.length);
              path.set(prefix); path.set(name, prefix.length);
              bytes = await readFuseFile(context.fs, new BytePath(path), { signal: context.signal, maxBytes: maxInputBytes });
            }
          } catch (error) {
            context.signal.throwIfAborted();
            budget.assertOpen();
            if (!isFsError(error) || ["EFBIG", "ENOMEM", "ECANCELED"].includes(error.code)) throw error;
            await writeBytes(context.stderr, new TextEncoder().encode("wdiff: "), context.signal);
            await writeBytes(context.stderr, name ?? Uint8Array.of(45), context.signal);
            await writeBytes(context.stderr, new TextEncoder().encode(`: ${error.message}\n`), context.signal);
            return { exitCode: 2 };
          }
          if (diffInput) {
            // GNU wdiff routes lines by their first byte, including file headers.
            // Keep both sides in memory: no temporary files or host diff process.
            const old = new Uint8Array(bytes.length); const next = new Uint8Array(bytes.length);
            let oldLength = 0; let nextLength = 0; let lineStart = true; let target = 3;
            for (let offset = 0; offset < bytes.length; offset++) {
              if (offset % 16384 === 0) await yieldTurn(context.signal);
              const byte = bytes[offset]!;
              if (lineStart) {
                lineStart = false;
                target = byte === 45 ? 1 : byte === 43 ? 2 : 3;
                if (byte === 45 || byte === 43 || byte === 32) continue;
              }
              if (target & 1) old[oldLength++] = byte;
              if (target & 2) next[nextLength++] = byte;
              lineStart = byte === 10 || byte === 13;
            }
            inputs.push(await readWords(old.subarray(0, oldLength), context.signal, ignoreCase));
            inputs.push(await readWords(next.subarray(0, nextLength), context.signal, ignoreCase));
          } else inputs.push(await readWords(bytes, context.signal, ignoreCase));
        }
        const width = inputs[1]!.count + 1;
        const cells = (inputs[0]!.count + 1) * width;
        if (!Number.isSafeInteger(cells) || cells > maxMatrixCells) throw new RangeError("wdiff: matrix cell limit exceeded");
        const old = await words(inputs[0]!, context.signal);
        const next = await words(inputs[1]!, context.signal);
        const a = old.words; const b = next.words;
        context.checkBudget?.();
        // One LCS row plus one insertion bit per word pair preserves deletion-first ties.
        const decisionBytes = Math.ceil(a.length * b.length / 8);
        const release = context.memoryBudget?.reserve(decisionBytes + width * Uint32Array.BYTES_PER_ELEMENT);
        try {
          const insert = new Uint8Array(decisionBytes);
          const row = new Uint32Array(width);
          let operations = 0;
          for (let i = a.length - 1; i >= 0; i--) {
            let diagonal = 0;
            for (let j = b.length - 1; j >= 0; j--) {
              const below = row[j]!;
              if (a[i]!.key === b[j]!.key) row[j] = diagonal + 1;
              else if (row[j + 1]! > below) {
                row[j] = row[j + 1]!;
                const cell = i * b.length + j;
                insert[Math.floor(cell / 8)]! |= 1 << (cell & 7);
              }
              diagonal = below;
              if (++operations % 32768 === 0) {
                await yieldTurn(context.signal);
                context.checkBudget?.();
              }
            }
            if (i % 32 === 0) {
              await yieldTurn(context.signal);
              context.checkBudget?.();
            }
          }
          let output = "";
          const separator = "\n" + "=".repeat(70) + "\n";
          const emphasis = !(hidden.has("3") && (hidden.has("1") || hidden.has("2")));
          const appendChange = async (group: Word[], deleted: boolean): Promise<void> => {
            if (!group.length) return;
            const start = emphasis ? (deleted ? deleteStart : insertStart) : "";
            const end = emphasis ? (deleted ? deleteEnd : insertEnd) : "";
            const termStart = emphasis ? (deleted ? termStartDelete : termStartInsert) : "";
            const termEnd = emphasis ? (deleted ? termEndDelete : termEndInsert) : "";
            output += group[0]!.space + termStart + start;
            for (let index = 0; index < group.length; index++) {
              const word = group[index]!;
              for (const [text, whitespace] of [[index ? word.space : "", true], [word.text, false]] as const) {
                // Word text contains no whitespace or newlines. Preserve work checkpoints.
                if (!whitespace && !(emphasis && printer)) {
                  for (let offset = 0; offset < text.length; offset++) {
                    if (++operations % 16384 === 0) {
                      await yieldTurn(context.signal);
                      context.checkBudget?.();
                    }
                  }
                  output += text;
                  continue;
                }
                for (let offset = 0; offset < text.length; offset++) {
                  const char = text[offset]!;
                  if (char === "\n") output += (avoidWraps ? end : "") + termEnd + char + termStart + (avoidWraps ? start : "");
                  else if (emphasis && printer && (!whitespace || less)) {
                    output += deleted ? (char === "_" && !whitespace ? "_" : "_\b" + char) : char + "\b" + char;
                  } else output += char;
                  if (++operations % 16384 === 0) {
                    await yieldTurn(context.signal);
                    context.checkBudget?.();
                  }
                }
              }
            }
            output += end + termEnd;
          };
          let i = 0; let j = 0; let changed = false;
          let changedLeft = 0; let changedRight = 0;
          while (i < a.length || j < b.length) {
            if (++operations % 16384 === 0) {
              await yieldTurn(context.signal);
              context.checkBudget?.();
            }
            if (i < a.length && j < b.length && a[i]!.key === b[j]!.key) {
              if (!hidden.has("3")) {
                const word = hidden.has("2") && !hidden.has("1") ? a[i]! : b[j]!;
                output += word.space + word.text;
              }
              i++; j++; continue;
            }
            changed = true;
            const removed: Word[] = []; const added: Word[] = [];
            while ((i < a.length || j < b.length) && !(i < a.length && j < b.length && a[i]!.key === b[j]!.key)) {
              if (++operations % 16384 === 0) {
                await yieldTurn(context.signal);
                context.checkBudget?.();
              }
              const cell = i * b.length + j;
              if (i < a.length && (j === b.length || !(insert[Math.floor(cell / 8)]! & (1 << (cell & 7))))) removed.push(a[i++]!);
              else added.push(b[j++]!);
            }
            if (removed.length && added.length) {
              changedLeft += removed.length;
              changedRight += added.length;
            }
            if (hidden.has("3") ? !(hidden.has("1") && hidden.has("2")) : hidden.has("1") && hidden.has("2")) output += separator;
            if (!hidden.has("1")) await appendChange(removed, true);
            if (!hidden.has("2")) await appendChange(added, false);
            await yieldTurn(context.signal);
            context.checkBudget?.();
          }
          if (hidden.has("3")) {
            if (!hidden.has("1") || !hidden.has("2")) output += separator;
          } else output += hidden.has("2") && !hidden.has("1") ? old.trailing : next.trailing;
          const outputBytes = new Uint8Array(output.length);
          for (let offset = 0; offset < output.length; offset++) {
            outputBytes[offset] = output.charCodeAt(offset);
            if (++operations % 16384 === 0) {
              await yieldTurn(context.signal);
              context.checkBudget?.();
            }
          }
          context.checkBudget?.();
          await writeBytes(context.stdout, outputBytes, context.signal);
          if (statistics) {
            const common = row[0]!;
            for (const [side, total, changedWords, label] of [
              [0, a.length, changedLeft, "deleted"], [1, b.length, changedRight, "inserted"],
            ] as const) {
              const name = diffInput || operands[side] === null ? new TextEncoder().encode("(null)") : operands[side]!;
              let summary = `: ${total} ${total === 1 ? "word" : "words"}`;
              if (total) {
                for (const [count, category] of [[common, "common"], [total - common - changedWords, label], [changedWords, "changed"]] as const) {
                  const percent = count * 100 / total;
                  // GNU printf rounds exact halves to the nearest even integer.
                  const rounded = percent % 1 === 0.5 ? 2 * Math.round(percent / 2) : Math.round(percent);
                  summary += `  ${count} ${rounded}% ${category}`;
                }
              }
              context.checkBudget?.();
              await writeBytes(context.stdout, name, context.signal);
              await writeBytes(context.stdout, new TextEncoder().encode(summary + "\n"), context.signal);
            }
          }
          return { exitCode: changed ? 1 : 0 };
        } finally { release?.(); }
      });
    },
  };
}

export function createWdiffCommands(options: WdiffCommandsOptions = {}): readonly CommandDefinition[] { return [createWdiffCommand(options)]; }
export function wdiffCommands(options: WdiffCommandsOptions = {}): VirtualShellPlugin {
  const commands = createWdiffCommands(options);
  return { name: "wdiff", setup(host) { for (const command of commands) host.commands.register(command, { replace: options.replace ?? false }); } };
}
