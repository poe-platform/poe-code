import { resolveFuseParent, resolveFusePath } from "@poe-code/safe-fs/runtime-core";
import { getCommandArguments, readBytes, normalizePath, writeText, type CommandContext, type CommandDefinition, type VirtualShellPlugin } from "safe-bash-contracts";

export interface TrashItem { readonly item: string; readonly path: string; readonly deletionDate: string }
/** Host operations must be atomic, preserve identity and permissions, and never
 * replace a destination or fall back to destructive removal. */
export interface TrashBackend {
  put(path: string, context: CommandContext, trashDirectory?: string): Promise<void>;
  list(context: CommandContext, trashDirectory?: string): Promise<readonly TrashItem[]>;
  restore(item: string, context: CommandContext): Promise<void>;
}
export interface TrashLimits { readonly maxItems: number; readonly maxOutputBytes: number }
export interface TrashCommandsOptions {
  readonly backend?: TrashBackend;
  readonly replace?: boolean;
  readonly limits?: Partial<TrashLimits>;
}
class UsageError extends Error {}

const filesystemBackend: TrashBackend = {
  async put(path, context, trashDirectory) {
    if (trashDirectory !== undefined) throw new Error("filesystem does not support selecting a trash directory; supply a trash backend");
    if (!context.fs.trashPut) throw new Error("filesystem does not support atomic trash");
    const parent = await resolveFuseParent(context.fs, path, { signal: context.signal });
    let failed = false;
    try { await context.fs.trashPut(parent.ino, parent.name, { signal: context.signal }); }
    catch (error) { failed = true; throw error; }
    finally { await parent.forget().catch(error => { if (!failed) throw error; }); }
  },
  async list(context, trashDirectory) {
    if (trashDirectory !== undefined) throw new Error("filesystem does not support selecting a trash directory; supply a trash backend");
    if (!context.fs.trashList) throw new Error("filesystem does not support atomic trash");
    const directory = await resolveFusePath(context.fs, context.cwd, { signal: context.signal });
    let failed = false;
    try { return await context.fs.trashList(directory.ino, { signal: context.signal }); }
    catch (error) { failed = true; throw error; }
    finally { await directory.forget().catch(error => { if (!failed) throw error; }); }
  },
  async restore(item, context) {
    if (!context.fs.trashRestore) throw new Error("filesystem does not support atomic trash");
    const directory = await resolveFusePath(context.fs, context.cwd, { signal: context.signal });
    let failed = false;
    try { await context.fs.trashRestore(directory.ino, item, { signal: context.signal }); }
    catch (error) { failed = true; throw error; }
    finally { await directory.forget().catch(error => { if (!failed) throw error; }); }
  },
};
export function createTrashCommand(options: TrashCommandsOptions = {}, name = "trash-put"): CommandDefinition {
  if (!["trash", "trash-put", "trash-list", "trash-restore"].includes(name)) throw new TypeError("Unknown trash command");
  const isPut = name === "trash" || name === "trash-put";
  const backend = options.backend ?? filesystemBackend;
  const limits = {maxItems: Infinity, maxOutputBytes: Infinity, ...options.limits};
  for (const value of Object.values(limits)) if (value !== Infinity && (!Number.isSafeInteger(value) || value < 1)) throw new RangeError("Invalid trash limit");
  return {name, async execute(context) {
    try {
      context.signal.throwIfAborted();
      const raw = getCommandArguments(context).args;
      const args: string[] = [];
      const directories: string[] = [];
      let mode: "force" | "interactive" | undefined;
      let verbose = false, endOfOptions = false;
      let sort = "date";
      let information: "help" | "version" | undefined;
      const absolute = (path: string) => path.startsWith("/") ? path : `${context.cwd.endsWith("/") ? context.cwd : `${context.cwd}/`}${path}`;
      for (let i = 0; i < raw.length; i++) {
        const arg = raw[i]!;
        if (!endOfOptions && arg === "--") { endOfOptions = true; continue; }
        if (endOfOptions || arg === "-" || !arg.startsWith("-")) {
          args.push(arg);
        } else if (arg === "--help") information = "help";
        else if (arg === "--version") information = "version";
        else if (name === "trash-restore" && (arg === "--sort" || arg.startsWith("--sort="))) {
          sort = arg === "--sort" ? raw[++i]! : arg.slice(7);
          if (!["date", "path", "none"].includes(sort)) throw new Error("--sort requires date, path or none");
        }
        else if (arg === "--trash-dir" || arg.startsWith("--trash-dir=")) {
          const directory = arg === "--trash-dir" ? raw[++i] : arg.slice("--trash-dir=".length);
          if (!directory || directory.includes("\0")) throw new UsageError("--trash-dir requires a nonempty directory");
          if (name === "trash-restore") throw new Error("restore does not support selecting a trash directory");
          directories.push(absolute(directory));
        } else if (isPut && arg === "--verbose") verbose = true;
        else if (isPut && arg === "--force") mode = "force";
        else if (isPut && (arg === "--directory" || arg === "--recursive")) continue;
        else if (isPut && arg === "--interactive") mode = "interactive";
        else if (!arg.startsWith("--")) {
          for (const flag of arg.slice(1)) {
            if (flag === "h") information = "help";
            else if (isPut && flag === "f") mode = "force";
            else if (isPut && flag === "i") mode = "interactive";
            else if (isPut && flag === "v") verbose = true;
            else if (isPut && "drR".includes(flag)) continue;
            else throw new UsageError(`unrecognized option '-${flag}'`);
          }
        } else throw new UsageError(`unrecognized option '${arg}'`);
      }
      if (information) {
        const text = information === "version" ? `${name} (safe-bash)\n`
          : `Usage: ${name} [OPTION]...${isPut ? " PATH..." : name === "trash-restore" ? " [PATH|ITEM]" : ""}\n`
            + "  -h, --help             show help and exit\n  --version              show implementation information\n"
            + (name === "trash-restore" ? "" : "  --trash-dir=TRASHDIR   select a trash directory through the backend\n")
            + (isPut ? "  -i, --interactive      ask before each disposal\n  -f, --force            ignore missing files\n  -v, --verbose          explain successful trash operations\n  --                     treat remaining arguments as paths\n"
              : name === "trash-restore" ? "  --sort=date|path|none  sort restore candidates (default: date)\n" : "                         may be repeated to list multiple directories\n");
        await writeText(context.stdout, text);
        return {exitCode: 0};
      }
      if (isPut) {
        if (!args.length) throw new UsageError("Please specify the files to trash.");
        if (args.length > limits.maxItems) throw new Error("expected PATH... within item limit");
        if (args.some(arg => !arg || arg.includes("\0"))) throw new Error("invalid path");
        let bytes = 0, exitCode = 0;
        const answers = (async function* () {
          let answer = "", bytes = 0;
          const decoder = new TextDecoder();
          for await (const chunk of readBytes(context.stdin, context.signal)) {
            let start = 0;
            while (start < chunk.length) {
              const end = chunk.indexOf(10, start);
              const part = chunk.subarray(start, end < 0 ? chunk.length : end);
              bytes += part.length;
              if (bytes > limits.maxOutputBytes) throw new Error("trash confirmation exceeds input limit");
              answer += decoder.decode(part, { stream: end < 0 });
              if (end < 0) break;
              yield answer;
              answer = ""; bytes = 0; start = end + 1;
            }
          }
          if (bytes) yield answer + decoder.decode();
        })();
        try {
          for (const arg of args) {
            context.signal.throwIfAborted();
            if (mode === "interactive") {
              const prompt = `${name}: trash '${arg}'? `;
              bytes += new TextEncoder().encode(prompt).length;
              if (bytes > limits.maxOutputBytes) throw new Error("trash output exceeds output limit");
              await writeText(context.stdout, prompt);
              context.signal.throwIfAborted();
              const answer = (await answers.next()).value?.trim().toLowerCase();
              context.signal.throwIfAborted();
              if (answer !== "y" && answer !== "yes") continue;
            }
            let line = "";
            try {
              await backend.put(absolute(arg), context, directories.at(-1));
              if (verbose) line = `${name}: trashed '${arg}'\n`;
            } catch (error) {
              context.signal.throwIfAborted();
              if (mode === "force" && typeof error === "object" && error !== null && "code" in error && error.code === "ENOENT") continue;
              exitCode = 74;
              line = `${name}: ${error instanceof Error ? error.message : "operation failed"}\n`;
            }
            if (line) {
              bytes += new TextEncoder().encode(line).length;
              if (bytes > limits.maxOutputBytes) throw new Error("trash output exceeds output limit");
              await writeText(context.stderr, line);
            }
          }
        } finally { await answers.return(); }
        return {exitCode};
      } else if (name === "trash-list") {
        if (args.length) throw new Error("usage: trash-list");
        if (directories.length > limits.maxItems) throw new Error("trash directories exceed item limit");
        let bytes = 0, count = 0;
        for (const directory of directories.length ? directories : [undefined]) {
          context.signal.throwIfAborted();
          const items = await backend.list(context, directory);
          count += items.length;
          if (count > limits.maxItems) throw new Error("trash listing exceeds item limit");
          for (const item of items) {
            context.signal.throwIfAborted();
            const line = `${item.deletionDate.replace("T", " ")} ${item.path}\n`;
            bytes += new TextEncoder().encode(line).length;
            if (bytes > limits.maxOutputBytes) throw new Error("trash listing exceeds output limit");
            await writeText(context.stdout, line);
          }
        }
      } else {
        const operand = args[0];
        if (args.length > 1 || operand === "" || operand?.includes("\0")) throw new Error("usage: trash-restore [PATH|ITEM]");
        // Keep the existing opaque-ID interface; ./name explicitly selects a path.
        if (operand && !operand.includes("/") && operand !== "." && operand !== "..") {
          await backend.restore(operand, context);
          return { exitCode: 0 };
        }
        const path = normalizePath(absolute(operand ?? "."));
        const listed = await backend.list(context);
        if (listed.length > limits.maxItems) throw new Error("trash listing exceeds item limit");
        const items = listed.filter(item => path === "/" || item.path === path || item.path.startsWith(`${path}/`));
        if (sort !== "none") items.sort((a, b) => {
          const left = sort === "date" ? a.deletionDate : a.path + a.deletionDate;
          const right = sort === "date" ? b.deletionDate : b.path + b.deletionDate;
          return left < right ? -1 : left > right ? 1 : 0;
        });
        let bytes = 0;
        const output = async (text: string) => {
          bytes += new TextEncoder().encode(text).length;
          if (bytes > limits.maxOutputBytes) throw new Error("trash listing exceeds output limit");
          await writeText(context.stdout, text);
        };
        if (!items.length) {
          await output(`No files trashed from current dir ('${context.cwd}')\n`);
          return { exitCode: 0 };
        }
        for (const [index, item] of items.entries()) {
          context.signal.throwIfAborted();
          await output(`${String(index).padStart(4)} ${item.deletionDate} ${item.path}\n`);
        }
        await output(`What file to restore [0..${items.length - 1}]: `);
        let answer = "";
        let inputBytes = 0;
        const decoder = new TextDecoder();
        for await (const chunk of readBytes(context.stdin, context.signal)) {
          const end = chunk.indexOf(10);
          const line = end < 0 ? chunk : chunk.subarray(0, end);
          inputBytes += line.length;
          if (inputBytes > limits.maxOutputBytes) throw new Error("trash selection exceeds input limit");
          answer += decoder.decode(line, { stream: true });
          if (end >= 0) break;
        }
        answer += decoder.decode();
        if (!answer.trim()) {
          await output("No files were restored\n");
          return { exitCode: 0 };
        }
        const selected: number[] = [];
        for (const part of answer.split(",")) {
          const range = part.split("-");
          if (range.length > 2) throw new Error("Invalid entry: expected index or range");
          const indexes = range.map(value => {
            value = value.trim();
            if (!value || [...value].some(c => c < "0" || c > "9")) throw new Error("Invalid entry: not an index");
            const index = Number(value);
            if (!Number.isSafeInteger(index) || index >= items.length) throw new Error("Invalid entry: out of range");
            return index;
          });
          for (let i = indexes[0]!; i <= (indexes[1] ?? indexes[0]!); i++) {
            if (selected.length >= limits.maxItems) throw new Error("trash selection exceeds item limit");
            selected.push(i);
          }
        }
        for (const index of selected) {
          context.signal.throwIfAborted();
          await backend.restore(items[index]!.item, context);
        }
      }
      return {exitCode: 0};
    } catch (error) {
      context.signal.throwIfAborted();
      await writeText(context.stderr, `${name}: ${error instanceof Error ? error.message : "operation failed"}\n`);
      return {exitCode: isPut && error instanceof UsageError ? 2 : 1};
    }
  }};
}
export function createTrashCommands(options: TrashCommandsOptions = {}): readonly CommandDefinition[] {
  return ["trash", "trash-put", "trash-list", "trash-restore"].map(name => createTrashCommand(options, name));
}
export function trashCommands(options: TrashCommandsOptions = {}): VirtualShellPlugin {
  const commands = createTrashCommands(options);
  return {name: "trash-commands", setup(host) {
    if (!options.replace) for (const command of commands) if (host.commands.has(command.name)) throw new Error(`Command already registered: ${command.name}`);
    for (const command of commands) host.commands.register(command, {replace: options.replace ?? false});
  }};
}
