import { yieldTurn } from "safe-bash-contracts/yield";
import {
  readBytes,
  commandRuntimeIdentity,
  getEnvironmentValue,
  shellValueByteLength,
  shellValueByteSlice,
  writeBytes,
  writeText,
  type ShellValue,
  type CommandContext,
  type CommandDefinition,
  type CommandResult,
  type VirtualShellPlugin,
} from "safe-bash-contracts";

export interface EnvsubstLimits {
  readonly maxInputBytes: number;
  readonly maxOutputBytes: number;
  readonly maxArgumentBytes: number;
}

export interface EnvsubstCommandsOptions {
  readonly replace?: boolean | undefined;
  readonly maxInputBytes?: number | undefined;
  readonly maxOutputBytes?: number | undefined;
  readonly limits?: Partial<EnvsubstLimits> | undefined;
}

export type EnvsubstOptions = EnvsubstCommandsOptions;

export function settings(options: EnvsubstCommandsOptions = {}): EnvsubstLimits {
  const limits: EnvsubstLimits = {
    maxInputBytes: options.limits?.maxInputBytes ?? options.maxInputBytes ?? Infinity,
    maxOutputBytes: options.limits?.maxOutputBytes ?? options.maxOutputBytes ?? Infinity,
    maxArgumentBytes: options.limits?.maxArgumentBytes ?? Infinity,
  };
  for (const [name, value] of Object.entries(limits)) {
    if (value !== Infinity && (!Number.isSafeInteger(value) || value < 1)) {
      throw new RangeError(`${name} must be a positive safe integer or Infinity`);
    }
  }
  return limits;
}

const HELP_TEXT = `Usage: envsubst [OPTION] [SHELL-FORMAT]

Substitutes the values of environment variables.

Operation mode:
  -v, --variables             output the variables occurring in SHELL-FORMAT

Informative output:
  -h, --help                  display this help and exit
  -V, --version               output version information and exit

In normal operation mode, standard input is copied to standard output,
with references to environment variables of the form $VARIABLE or \${VARIABLE}
being replaced with the corresponding values.  If a SHELL-FORMAT is given,
only those environment variables that are referenced in SHELL-FORMAT are
substituted; otherwise all environment variables references occurring in
standard input are substituted.

When --variables is used, standard input is ignored, and the output consists
of the environment variables that are referenced in SHELL-FORMAT, one per line.

Report bugs in the bug tracker at <https://savannah.gnu.org/projects/gettext>
or by email to <bug-gettext@gnu.org>.
`;

const VERSION_TEXT = `envsubst (GNU gettext-runtime) 0.22.5
Copyright (C) 2003-2023 Free Software Foundation, Inc.
License GPLv3+: GNU GPL version 3 or later <https://gnu.org/licenses/gpl.html>
This is free software: you are free to change and redistribute it.
There is NO WARRANTY, to the extent permitted by law.
Written by Bruno Haible.
`;

function isIdentStart(byte: number): boolean {
  return (byte >= 65 && byte <= 90) || (byte >= 97 && byte <= 122) || byte === 95;
}

function isIdentPart(byte: number): boolean {
  return isIdentStart(byte) || (byte >= 48 && byte <= 57);
}

const sharedEncoder = new TextEncoder();
const sharedDecoder = new TextDecoder();

export function extractVariablesFromBytes(bytes: Uint8Array, maxOutputBytes = Infinity): string[] {
  const vars: string[] = [];
  for (const name of scanVariables(bytes, maxOutputBytes)) {
    if (name !== undefined) vars.push(name);
  }
  return vars;
}

function* scanVariables(bytes: Uint8Array, maxOutputBytes = Infinity): Generator<string | undefined> {
  let nextCheck = 4096;
  let outputBytes = 0;
  let i = 0;
  while (i < bytes.byteLength) {
    if (i >= nextCheck) { yield; nextCheck += 4096; }
    if (bytes[i] !== 36) { // '$'
      i++;
      continue;
    }
    if (i + 1 >= bytes.byteLength) {
      i++;
      continue;
    }
    const next = bytes[i + 1]!;
    if (next === 123) { // '{'
      let j = i + 2;
      if (j < bytes.byteLength && isIdentStart(bytes[j]!)) {
        j++;
        while (j < bytes.byteLength && isIdentPart(bytes[j]!)) {
          if (j >= nextCheck) { yield; nextCheck += 4096; }
          j++;
        }
        if (j < bytes.byteLength && bytes[j] === 125) { // '}'
          const lineBytes = j - (i + 2) + 1; // ASCII name plus newline.
          if (lineBytes > maxOutputBytes - outputBytes) throw new Error("envsubst: output byte budget exceeded");
          outputBytes += lineBytes;
          yield sharedDecoder.decode(bytes.subarray(i + 2, j));
          i = j + 1;
          continue;
        }
      }
      i = j;
      continue;
    }
    if (isIdentStart(next)) {
      let j = i + 2;
      while (j < bytes.byteLength && isIdentPart(bytes[j]!)) {
        if (j >= nextCheck) { yield; nextCheck += 4096; }
        j++;
      }
      const lineBytes = j - (i + 1) + 1; // ASCII name plus newline.
      if (lineBytes > maxOutputBytes - outputBytes) throw new Error("envsubst: output byte budget exceeded");
      outputBytes += lineBytes;
      yield sharedDecoder.decode(bytes.subarray(i + 1, j));
      i = j;
      continue;
    }
    i++;
  }
  if (i >= nextCheck) yield;
}

export function substituteBytes(input: Uint8Array, env: Readonly<Record<string, string | undefined>>, allowedVars: ReadonlySet<string> | undefined, maxOutputBytes: number): Uint8Array {
  const substitution = new Substitution(env, allowedVars, maxOutputBytes);
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (const chunk of substitution.write(input, true)) {
    if (chunk) { chunks.push(chunk); size += chunk.byteLength; }
  }
  const output = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) { output.set(chunk, offset); offset += chunk.byteLength; }
  return output;
}

class Substitution {
  // Only an unfinished variable reference survives an input chunk.
  private pending = "";
  private output = new Uint8Array(4096);
  private used = 0;
  private totalOut = 0;
  private work = 0;

  constructor(
    private readonly env: Readonly<Record<string, string | undefined>>,
    private readonly allowedVars: ReadonlySet<string> | undefined,
    private readonly maxOutputBytes: number,
  ) {}

  private *append(bytes: Uint8Array): Generator<Uint8Array | undefined> {
    if (bytes.byteLength > this.maxOutputBytes - this.totalOut) {
      throw new Error("envsubst: output byte budget exceeded");
    }
    this.totalOut += bytes.byteLength;
    for (let offset = 0; offset < bytes.byteLength;) {
      if (this.work >= 4096) { yield; this.work = 0; }
      const size = Math.min(bytes.byteLength - offset, this.output.byteLength - this.used, 4096 - this.work);
      this.output.set(size === bytes.byteLength ? bytes : bytes.subarray(offset, offset + size), this.used);
      this.used += size;
      offset += size;
      this.work += size;
      if (this.work >= 4096) { yield; this.work = 0; }
      if (this.used === this.output.byteLength) {
        yield this.output;
        this.output = new Uint8Array(4096);
        this.used = 0;
      }
    }
  }

  private *appendValue(value: ShellValue): Generator<Uint8Array | undefined> {
    const remaining = this.maxOutputBytes - this.totalOut;
    if (typeof value === "string" && remaining !== Infinity) {
      // Admit the whole replacement before encoding or writing any part of it.
      let length = 0;
      for (const character of value) {
        const code = character.codePointAt(0)!;
        const size = code < 0x80 ? 1 : code < 0x800 ? 2 : code < 0x10000 ? 3 : 4;
        length += size;
        if (length > remaining) throw new Error("envsubst: output byte budget exceeded");
        this.work += size;
        if (this.work >= 4096) { yield; this.work = 0; }
      }
    } else if (typeof value !== "string" && shellValueByteLength(value) > remaining) {
      throw new Error("envsubst: output byte budget exceeded");
    }
    const length = typeof value === "string" ? value.length : shellValueByteLength(value);
    for (let offset = 0; offset < length;) {
      // UTF-16 uses at most three UTF-8 bytes per code unit. Leave room for a pair.
      if (this.work > 4090) { yield; this.work = 0; }
      let end = Math.min(length, offset + (typeof value === "string" ? Math.floor((4096 - this.work) / 3) : 4096 - this.work));
      if (typeof value === "string" && end < length) {
        const high = value.charCodeAt(end - 1), low = value.charCodeAt(end);
        if (high >= 0xd800 && high <= 0xdbff && low >= 0xdc00 && low <= 0xdfff) end--;
      }
      const bytes = typeof value === "string"
        ? sharedEncoder.encode(value.slice(offset, end))
        : shellValueByteSlice(value, offset, end);
      this.work += bytes.byteLength;
      yield* this.append(bytes);
      offset = end;
    }
  }

  private replacement(reference: string): Generator<Uint8Array | undefined> | undefined {
    const name = reference.startsWith("${") ? reference.slice(2, -1) : reference.slice(1);
    const value = this.allowedVars !== undefined && !this.allowedVars.has(name)
      ? reference
      : getEnvironmentValue(this.env, name) ?? "";
    if (typeof value === "string" && value.length <= 32
        && value.length < this.output.byteLength - this.used
        && value.length <= this.maxOutputBytes - this.totalOut
        // Leave admission, encoding and copying below every cooperation boundary.
        && this.work + value.length * 4 < 4090) {
      let i = 0;
      for (; i < value.length; i++) {
        const code = value.charCodeAt(i);
        if (code > 127) break;
        this.output[this.used + i] = code;
      }
      if (i === value.length) {
        this.used += i;
        this.totalOut += i;
        this.work += i * (this.maxOutputBytes === Infinity ? 2 : 3);
        return;
      }
    }
    return this.appendValue(value);
  }

  *write(input: Uint8Array, final = false): Generator<Uint8Array | undefined> {
    let i = 0;
    while (i < input.byteLength) {
      if (this.work >= 4096) { yield; this.work = 0; }
      if (this.pending === "") {
        const start = i;
        while (i < input.byteLength && input[i] !== 36 && this.work < 4096) { i++; this.work++; }
        if (start !== i) {
          const length = i - start;
          if (length <= 32 && length < this.output.byteLength - this.used
              && length <= this.maxOutputBytes - this.totalOut && this.work + length < 4096) {
            for (let j = start; j < i; j++) this.output[this.used++] = input[j]!;
            this.totalOut += length;
            this.work += length;
          } else {
            yield* this.append(start === 0 && i === input.byteLength ? input : input.subarray(start, i));
          }
        }
        if (i < input.byteLength && input[i] === 36) { this.pending = "$"; i++; this.work++; }
      } else if (this.pending === "$" || this.pending === "${") {
        const byte = input[i]!;
        if ((this.pending === "$" && byte === 123) || isIdentStart(byte)) {
          this.pending += String.fromCharCode(byte);
          i++;
          this.work++;
        } else {
          yield* this.appendValue(this.pending);
          this.pending = "";
        }
      } else {
        const start = i;
        while (i < input.byteLength && isIdentPart(input[i]!) && this.work < 4096) { i++; this.work++; }
        if (i - start <= 32) {
          for (let j = start; j < i; j++) this.pending += String.fromCharCode(input[j]!);
        } else this.pending += sharedDecoder.decode(input.subarray(start, i));
        if (i === input.byteLength || this.work >= 4096) continue;
        const braced = this.pending.startsWith("${");
        if (braced && input[i] === 125) { this.pending += "}"; i++; this.work++; }
        const replacement = !braced || this.pending.endsWith("}")
          ? this.replacement(this.pending) : this.appendValue(this.pending);
        if (replacement) yield* replacement;
        this.pending = "";
      }
    }
    if (final && this.pending !== "") {
      const replacement = this.pending.length > 1 && !this.pending.startsWith("${")
        ? this.replacement(this.pending) : this.appendValue(this.pending);
      if (replacement) yield* replacement;
      this.pending = "";
    }
    if (this.used > 0) {
      if (this.work + this.used > 4096) { yield; this.work = 0; }
      this.work += this.used;
      yield this.output.slice(0, this.used);
      this.used = 0;
    }
  }
}

export function createEnvsubstCommand(options: EnvsubstCommandsOptions = {}): CommandDefinition {
  const limits = settings(options);
  return {
    name: "envsubst",
    description: "Substitute environment variable values in shell format strings",
    runtimeIdentity: commandRuntimeIdentity,
    async execute(context: CommandContext): Promise<CommandResult> {
      context.signal.throwIfAborted();
      if (limits.maxArgumentBytes !== Infinity) {
        let remaining = limits.maxArgumentBytes;
        for (const arg of context.args) {
          for (const character of arg) {
            const code = character.codePointAt(0)!;
            // String iteration joins surrogate pairs; lone surrogates encode as U+FFFD.
            remaining -= code < 0x80 ? 1 : code < 0x800 ? 2 : code < 0x10000 ? 3 : 4;
            if (remaining < 0) {
              await writeText(context.stderr, "envsubst: argument budget exceeded\n");
              return { exitCode: 1 };
            }
          }
        }
      }

      let variablesMode = false;
      let help = false;
      let version = false;
      const operands: string[] = [];
      let endOfOptions = false;

      for (let i = 0; i < context.args.length; i++) {
        const arg = context.args[i]!;
        if (!endOfOptions && arg === "--") {
          endOfOptions = true;
          continue;
        }
        if (!endOfOptions && arg.startsWith("--")) {
          const equals = arg.indexOf("=");
          const name = equals < 0 ? arg : arg.slice(0, equals);
          const matches = ["--help", "--variables", "--version"].filter(option => option.startsWith(name));
          let diagnostic: string | undefined;
          if (matches.length === 0) diagnostic = `unrecognized option '${arg}'`;
          else if (matches.length > 1) diagnostic = `option '${arg}' is ambiguous; possibilities: ${matches.map(option => `'${option}'`).join(" ")}`;
          else if (equals >= 0) diagnostic = `option '${matches[0]}' doesn't allow an argument`;
          if (diagnostic !== undefined) {
            await writeText(context.stderr, `envsubst: ${diagnostic}\nTry 'envsubst --help' for more information.\n`);
            return { exitCode: 1 };
          }
          if (matches[0] === "--help") help = true;
          else if (matches[0] === "--version") version = true;
          else variablesMode = true;
          continue;
        }
        if (!endOfOptions && arg.startsWith("-") && arg.length > 1) {
          for (const option of arg.slice(1)) {
            if (option === "v") variablesMode = true;
            else if (option === "h") help = true;
            else if (option === "V") version = true;
            else {
              await writeText(context.stderr, `envsubst: invalid option -- '${option}'\nTry 'envsubst --help' for more information.\n`);
              return { exitCode: 1 };
            }
          }
          continue;
        }
        operands.push(arg);
        if (context.env.POSIXLY_CORRECT !== undefined) endOfOptions = true;
      }

      if (version || help) {
        await writeText(context.stdout, version ? VERSION_TEXT : HELP_TEXT);
        return { exitCode: 0 };
      }

      if (operands.length > 1) {
        await writeText(context.stderr, "envsubst: too many arguments\n");
        return { exitCode: 1 };
      }

      try {
        if (variablesMode) {
          if (operands.length === 0) {
            await writeText(context.stderr, "envsubst: missing arguments\n");
            return { exitCode: 1 };
          }
          // Admit the complete listing before writing, preserving the output budget contract.
          const chunks: string[] = [];
          let batch = "";
          for (const name of scanVariables(sharedEncoder.encode(operands[0]!), limits.maxOutputBytes)) {
            if (name === undefined) await yieldTurn(context.signal);
            else {
              batch += `${name}\n`;
              if (batch.length >= 4096) { chunks.push(batch); batch = ""; }
            }
          }
          if (batch) chunks.push(batch);
          for (const chunk of chunks) {
            for (let offset = 0; offset < chunk.length; offset += 4096) {
              await writeBytes(context.stdout, sharedEncoder.encode(chunk.slice(offset, offset + 4096)), context.signal);
              if (offset + 4096 <= chunk.length) await yieldTurn(context.signal);
            }
          }
          return { exitCode: 0 };
        }

        const allowedVars = operands.length === 1 ? new Set<string>() : undefined;
        if (allowedVars) {
          for (const name of scanVariables(sharedEncoder.encode(operands[0]!))) {
            if (name === undefined) await yieldTurn(context.signal);
            else allowedVars.add(name);
          }
        }
        const substitution = new Substitution(context.env, allowedVars, limits.maxOutputBytes);
        let inputBytes = 0;
        for await (const input of readBytes(context.stdin, context.signal)) {
          if (input.byteLength > limits.maxInputBytes - inputBytes) {
            throw new Error("envsubst: input byte budget exceeded");
          }
          inputBytes += input.byteLength;
          for (const output of substitution.write(input)) {
            if (output) await writeBytes(context.stdout, output, context.signal);
            else await yieldTurn(context.signal);
            context.signal.throwIfAborted();
          }
        }
        for (const output of substitution.write(new Uint8Array(), true)) {
          if (output) await writeBytes(context.stdout, output, context.signal);
          else await yieldTurn(context.signal);
          context.signal.throwIfAborted();
        }
        return { exitCode: 0 };
      } catch (err) {
        context.signal.throwIfAborted();
        await writeText(context.stderr, `${err instanceof Error ? err.message : "envsubst: error"}\n`);
        return { exitCode: 1 };
      }
    },
  };
}

export function createEnvsubstCommands(options: EnvsubstCommandsOptions = {}): readonly CommandDefinition[] {
  return Object.freeze([createEnvsubstCommand(options)]);
}

export function envsubstCommands(options: EnvsubstCommandsOptions = {}): VirtualShellPlugin {
  const commands = createEnvsubstCommands(options);
  return {
    name: "envsubst-commands",
    setup(host) {
      if (!options.replace) {
        for (const command of commands) {
          if (host.commands.has(command.name)) {
            throw new Error(`Command already registered: ${command.name}`);
          }
        }
      }
      for (const command of commands) {
        host.commands.register(command, { replace: options.replace ?? false });
      }
    },
  };
}
