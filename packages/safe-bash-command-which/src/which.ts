import { accessFusePath, statFusePath } from "@poe-code/safe-fs/runtime-core";
import { escapeText } from "safe-bash-contracts/escaping";
import {
  ACCESS_MODES, isAbsolutePath, isFsError, normalizePath, readBytes, validatePath, writeBytes,
  type ByteSink, type CommandContext, type CommandDefinition, type CommandResult,
} from "safe-bash-contracts";
import { settings, type WhichCommandsOptions, type WhichLimits } from "./options.js";

const USAGE = "usage: which [-ais] [options] program ...\n";
const HELP = `Usage: which [options] [--] program ...
Search the virtual PATH for executable commands.
  -a, --all             Print every match
  -s                    Return status without output
  -i, --read-alias      Read alias definitions from stdin
      --read-functions  Read shell function definitions from stdin
      --skip-alias      Ignore --read-alias
      --skip-functions  Ignore --read-functions
      --skip-dot        Skip relative PATH entries
      --skip-tilde      Skip tilde entries and executables under HOME
      --show-dot        Show dot-prefixed matches relative to cwd
      --show-tilde      Show matches under HOME with ~ (except EUID/UID 0)
      --tty-only        Apply later dot/tilde options only on a terminal
      --help            Display this help
  -v, -V, --version     Display version information
`;
const encoder = new TextEncoder();

class Diagnostic extends Error {}

class Invocation {
  private hasNul = false;
  private probes = 0;
  private outputBytes = 0;
  private all = false;
  private quiet = false;
  private readAlias = false;
  private readFunctions = false;
  private skipDot = false;
  private skipTilde = false;
  private showDot = false;
  private showTilde = false;
  private information: string | undefined;
  private home = "";
  private readonly functions = new Map<string, string>();
  private readonly releases: (() => void)[] = [];
  private cwd = "";
  private cwdBytes = 0;

  constructor(private readonly context: CommandContext, private readonly limits: WhichLimits) {}

  private check(): void {
    this.context.signal.throwIfAborted();
    this.context.checkBudget?.();
  }

  private limit(key: keyof WhichLimits): never {
    throw new Diagnostic(`which: ${key} limit exceeded\n`);
  }

  private add(current: number, increment: number, maximum: number, key: keyof WhichLimits): number {
    if (increment > maximum - current) this.limit(key);
    return current + increment;
  }

  private bytes(text: string, maximum: number, key: keyof WhichLimits, start = 0, end = text.length): number {
    this.check();
    if (end - start > maximum) this.limit(key);
    let count = 0;
    let checkpoint = start;
    for (let cursor = start; cursor < end; cursor++) {
      if (cursor >= checkpoint) {
        this.check();
        checkpoint = cursor + 4096;
      }
      const code = text.charCodeAt(cursor);
      let width = code < 0x80 ? 1 : code < 0x800 ? 2 : 3;
      if (code === 0) this.hasNul = true;
      if (code >= 0xd800 && code <= 0xdbff && cursor + 1 < end) {
        const next = text.charCodeAt(cursor + 1);
        if (next >= 0xdc00 && next <= 0xdfff) {
          width = 4;
          cursor++;
        }
      }
      count = this.add(count, width, maximum, key);
    }
    this.check();
    return count;
  }

  private parse(): number {
    const args = this.context.args;
    let skipAlias = false;
    let skipFunctions = false;
    let ttyOnly = false;
    let operand = 0;
    for (; operand < args.length; operand++) {
      this.check();
      const argument = args[operand]!;
      if (argument === "--") {
        operand++;
        break;
      }
      if (argument === "-" || !argument.startsWith("-")) break;
      if (argument.startsWith("--")) {
        switch (argument) {
          case "--all": this.all = true; break;
          case "--read-alias": this.readAlias = true; break;
          case "--read-functions": this.readFunctions = true; break;
          case "--skip-alias": skipAlias = true; break;
          case "--skip-functions": skipFunctions = true; break;
          case "--skip-dot": this.skipDot = !ttyOnly; break;
          case "--skip-tilde": this.skipTilde = !ttyOnly; break;
          case "--show-dot": this.showDot = !ttyOnly; break;
          case "--show-tilde": this.showTilde = !ttyOnly && Number(this.context.env.EUID ?? this.context.env.UID ?? "1000") !== 0; break;
          case "--tty-only": ttyOnly = !this.context.shellPredicates?.terminal(1); break;
          case "--help": this.information = HELP; return args.length;
          case "--version": this.information = "which (Safe Bash; GNU which 2.21 options)\n"; return args.length;
          default: throw new Diagnostic(`which: unrecognized option '${argument}'\n${USAGE}`);
        }
        continue;
      }
      for (let cursor = 1; cursor < argument.length; cursor++) {
        if ((cursor - 1) % 4096 === 0) this.check();
        const flag = argument.charAt(cursor);
        if (flag === "a") this.all = true;
        else if (flag === "s") this.quiet = true;
        else if (flag === "i") this.readAlias = true;
        else if (flag === "v" || flag === "V") {
          this.information = "which (Safe Bash; GNU which 2.21 options)\n";
          return args.length;
        }
        else throw new Diagnostic(`which: illegal option -- ${String.fromCodePoint(argument.codePointAt(cursor)!)}\n${USAGE}`);
      }
    }
    this.check();
    this.readAlias &&= !skipAlias;
    this.readFunctions &&= !skipFunctions;
    if (operand === args.length) throw new Diagnostic(USAGE);
    return operand;
  }

  private async output(text: string): Promise<void> {
    if (this.quiet) return;
    this.outputBytes += this.bytes(text, this.limits.maxOutputBytes - this.outputBytes, "maxOutputBytes");
    await this.write(this.context.stdout, text);
  }

  private async definitions(): Promise<{ name: string; line: string; value: string }[]> {
    let input = "";
    let inputBytes = 0;
    const decoder = new TextDecoder();
    for await (const chunk of readBytes(this.context.stdin, this.context.signal)) {
      this.check();
      inputBytes = this.add(inputBytes, chunk.byteLength, this.limits.maxInputBytes, "maxInputBytes");
      this.context.inputBudget?.check(inputBytes);
      if (this.context.memoryBudget) this.releases.push(this.context.memoryBudget.reserve(chunk.byteLength * 4));
      input += decoder.decode(chunk, { stream: true });
    }
    input += decoder.decode();
    this.check();
    if (input.includes("\0")) throw new Diagnostic("which: invalid input: NUL byte\n");
    const aliases: { name: string; line: string; value: string }[] = [];
    const lines = input.split("\n");
    let processingAliases = this.readAlias;
    for (let index = 0; index < lines.length; index++) {
      this.check();
      const line = lines[index]!;
      let header = line.trimEnd();
      if (header.startsWith("declare -")) header = header.slice(header.indexOf(" ", 9) + 1);
      if (this.readFunctions && (header.endsWith(" ()") || header.endsWith(" () {"))) {
        processingAliases = false;
        const name = header.slice(0, header.indexOf(" "));
        let definition = `${header}\n`;
        while (++index < lines.length) {
          this.check();
          const body = lines[index]!;
          definition += body + (index < lines.length - 1 ? "\n" : "");
          if (body === "}") break;
        }
        if (!this.functions.has(name)) this.functions.set(name, definition);
      } else if (processingAliases && !line.startsWith("declare -")) {
        let value = line.trimStart();
        if (value.startsWith("alias ") || value.startsWith("alias\t")) value = value.slice(5).trimStart();
        let end = 0;
        while (end < value.length && !"= \t".includes(value.charAt(end))) end++;
        const name = value.slice(0, end);
        if (!name) continue;
        value = value.slice(end).trimStart();
        if (value.startsWith("=")) value = value.slice(1).trimStart();
        if (value.startsWith("'") || value.startsWith('"')) {
          const quote = value.charAt(0);
          value = value.slice(1);
          if (value.endsWith(quote)) value = value.slice(0, -1);
        }
        aliases.push({ name, value, line: line + (index < lines.length - 1 ? "\n" : "") });
      }
    }
    return aliases;
  }

  private async find(name: string, path: string | undefined, indent = ""): Promise<boolean> {
    this.check();
    if (!name) return false;
    const slash = name.includes("/");
    const definition = !slash ? this.functions.get(name) : undefined;
    let found = definition !== undefined;
    if (definition !== undefined) {
      const lines = definition.split("\n");
      for (let index = 0; index < lines.length; index++) {
        if (index < lines.length - 1) await this.output(`${indent}${lines[index]}\n`);
        else if (lines[index]) await this.output(`${indent}${lines[index]}`);
      }
      if (!this.all) return true;
    }
    if (path === undefined) return found;
    const nameBytes = this.bytes(name, this.limits.maxArgumentBytes, "maxArgumentBytes");
    if (slash) return await this.probe(name, nameBytes, undefined, 0, 0, indent) || found;
    let start = 0;
    for (let cursor = 0; cursor <= path.length; cursor++) {
      if (cursor % 4096 === 0) this.check();
      if (cursor === path.length || path.charAt(cursor) === ":") {
        if (await this.probe(name, nameBytes, path, start, cursor, indent)) {
          found = true;
          if (!this.all) break;
        }
        start = cursor + 1;
      }
    }
    return found;
  }

  private async write(sink: ByteSink, text: string): Promise<void> {
    this.check();
    const bytes = encoder.encode(text);
    this.check();
    try {
      await writeBytes(sink, bytes, this.context.signal);
    } catch (error) {
      this.check();
      throw error;
    }
    this.check();
  }

  private async probe(name: string, nameBytes: number, path?: string, start = 0, end = 0, indent = ""): Promise<boolean> {
    this.check();
    this.probes = this.add(this.probes, 1, this.limits.maxProbes, "maxProbes");
    let displayBytes = nameBytes;
    if (path !== undefined) {
      const componentBytes = start === end ? 1 : this.bytes(path, this.limits.maxPathBytes, "maxPathBytes", start, end);
      displayBytes = this.add(componentBytes, 1, this.limits.maxPathBytes, "maxPathBytes");
      displayBytes = this.add(displayBytes, nameBytes, this.limits.maxPathBytes, "maxPathBytes");
    } else if (displayBytes > this.limits.maxPathBytes) this.limit("maxPathBytes");
    this.check();
    let display = path === undefined ? name : `${start === end ? "." : path.slice(start, end)}/${name}`;
    const startsWithDot = display.startsWith(".");
    if (display.startsWith("~") && this.skipTilde) return false;
    if (display.startsWith("~/") && this.home) {
      displayBytes = this.add(this.bytes(this.home, this.limits.maxPathBytes, "maxPathBytes"), displayBytes - 2, this.limits.maxPathBytes, "maxPathBytes");
      display = this.home + display.slice(2);
    }
    if (this.skipDot && !isAbsolutePath(display)) return false;
    if (!isAbsolutePath(display)) {
      const prefixBytes = this.cwd === "/" ? 0 : this.cwdBytes;
      const lookupPrefixBytes = this.add(prefixBytes, 1, this.limits.maxPathBytes, "maxPathBytes");
      this.add(lookupPrefixBytes, displayBytes, this.limits.maxPathBytes, "maxPathBytes");
    }
    const lookup = isAbsolutePath(display) ? display : `${this.cwd === "/" ? "" : this.cwd}/${display}`;
    validatePath(lookup);
    const normalized = normalizePath(lookup);
    const inHome = this.home !== "" && normalized.startsWith(this.home);
    if (this.skipTilde && inHome) return false;
    this.check();
    if (display.endsWith("/") || display.endsWith("/.") || display.endsWith("/..")) return false;
    if (!this.context.commandDiscovery?.isExecutable(lookup)) {
      try {
        this.check();
        const stat = await statFusePath(this.context.fs, lookup, { signal: this.context.signal });
        this.check();
        if (stat.type !== "file") return false;
        this.check();
        await accessFusePath(this.context.fs, lookup, ACCESS_MODES.X_OK, { signal: this.context.signal });
        this.check();
      } catch (error) {
        this.check();
        if (isFsError(error)) return false;
        throw new Diagnostic(`which: ${display}: filesystem operation failed\n`);
      }
    }
    this.check();
    const cwd = normalizePath(this.cwd);
    const cwdPrefix = cwd === "/" ? "/" : `${cwd}/`;
    if (this.showDot && startsWithDot && normalized.startsWith(cwdPrefix)) display = `./${normalized.slice(cwdPrefix.length)}`;
    else if (this.showTilde && inHome) display = `~/${normalized.slice(this.home.length)}`;
    await this.output(`${indent}${display}\n`);
    this.check();
    return true;
  }

  private async search(): Promise<CommandResult> {
    this.check();
    const { args } = this.context;
    if (args.length > this.limits.maxArguments) this.limit("maxArguments");
    const path = this.context.env.PATH ?? this.context.commandDiscovery?.defaultPath;
    this.cwd = this.context.cwd;
    let argumentBytes = 0;
    for (const argument of args) {
      this.check();
      argumentBytes += this.bytes(argument, this.limits.maxArgumentBytes - argumentBytes, "maxArgumentBytes");
    }
    if (this.hasNul) throw new Diagnostic("which: invalid argument: NUL byte\n");
    const firstOperand = this.parse();
    if (this.information !== undefined) {
      this.quiet = false;
      await this.output(this.information);
      return { exitCode: 0 };
    }
    if (path !== undefined) {
      this.bytes(path, this.limits.maxPathEnvBytes, "maxPathEnvBytes");
      let components = 1;
      for (let cursor = 0; cursor < path.length; cursor++) {
        if (cursor % 4096 === 0) this.check();
        if (path.charAt(cursor) === ":") components = this.add(components, 1, this.limits.maxPathComponents, "maxPathComponents");
      }
    }
    this.cwdBytes = this.bytes(this.cwd, this.limits.maxPathBytes, "maxPathBytes");
    if (this.hasNul) throw new Diagnostic("which: invalid argument: NUL byte\n");
    if (!isAbsolutePath(this.cwd)) throw new Diagnostic("which: cwd must be an absolute virtual path\n");
    validatePath(this.cwd);
    this.check();
    const home = this.context.env.HOME;
    if (home && isAbsolutePath(home) && (this.showTilde || this.skipTilde || path?.includes("~") || args.some(name => name.startsWith("~/")))) {
      this.bytes(home, this.limits.maxPathBytes, "maxPathBytes");
      if (this.hasNul) throw new Diagnostic("which: invalid HOME: NUL byte\n");
      validatePath(home);
      this.home = normalizePath(home);
      if (!this.home.endsWith("/")) this.home += "/";
    }
    const aliases = this.readAlias || this.readFunctions ? await this.definitions() : [];
    const consumed = new Set<number>();
    for (const alias of aliases) {
      this.check();
      const operand = args.findIndex((name, index) => index >= firstOperand && !consumed.has(index) && name === alias.name);
      if (operand < 0) continue;
      await this.output(alias.line);
      if (!this.all) consumed.add(operand);
      let cursor = 0;
      while (cursor < alias.value.length) {
        this.check();
        while (" \t".includes(alias.value.charAt(cursor)) && cursor < alias.value.length) cursor++;
        const start = cursor;
        while (cursor < alias.value.length && !" \t|&".includes(alias.value.charAt(cursor))) cursor++;
        const command = alias.value.slice(start, cursor);
        if (command === alias.name) consumed.add(operand);
        await this.find(command, path, "\t");
        while (cursor < alias.value.length) {
          if (cursor % 4096 === 0) this.check();
          if ("|&".includes(alias.value.charAt(cursor))) {
            if (alias.value.charAt(cursor) !== alias.value.charAt(cursor + 1)) break;
            cursor++;
          }
          cursor++;
        }
        cursor++;
      }
    }
    let everyFound = true;
    for (let operand = firstOperand; operand < args.length; operand++) {
      this.check();
      if (!consumed.has(operand) && !await this.find(args[operand]!, path)) everyFound = false;
    }
    this.check();
    return { exitCode: everyFound ? 0 : 1 };
  }

  async execute(): Promise<CommandResult> {
    this.check();
    try {
      const result = await this.search();
      this.check();
      return result;
    } catch (error) {
      this.check();
      if (!(error instanceof Diagnostic)) throw error;
      this.bytes(error.message, this.limits.maxPathBytes + 256, "maxPathBytes");
      const message = escapeText(error.message, "diagnostic");
      await this.write(this.context.stderr, message);
      this.check();
      return { exitCode: 1 };
    } finally {
      for (const release of this.releases) release();
    }
  }
}

export function createWhichCommand(options: WhichCommandsOptions = {}): CommandDefinition {
  const limits = settings(options);
  return Object.freeze({
    name: "which",
    execute(context: CommandContext) { return new Invocation(context, limits).execute(); },
  });
}
