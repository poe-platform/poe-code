import { resolveFuseParent, resolveFusePath } from "@poe-code/safe-fs/runtime-core";
import { getCommandArguments, writeText, type CommandContext, type CommandDefinition, type VirtualShellPlugin } from "safe-bash-contracts";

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
  if (!["trash-put", "trash-list", "trash-restore"].includes(name)) throw new TypeError("Unknown trash command");
  const backend = options.backend ?? filesystemBackend;
  const limits = {maxItems: 10000, maxOutputBytes: 16 * 1024 * 1024, ...options.limits};
  for (const value of Object.values(limits)) if (!Number.isSafeInteger(value) || value < 1) throw new RangeError("Invalid trash limit");
  return {name, async execute(context) {
    try {
      context.signal.throwIfAborted();
      const raw = getCommandArguments(context).args;
      const args: string[] = [];
      const directories: string[] = [];
      let force = false, verbose = false, endOfOptions = false;
      let information: "help" | "version" | undefined;
      const absolute = (path: string) => path.startsWith("/") ? path : `${context.cwd.endsWith("/") ? context.cwd : `${context.cwd}/`}${path}`;
      for (let i = 0; i < raw.length; i++) {
        const arg = raw[i]!;
        if (!endOfOptions && arg === "--" && (name !== "trash-restore" || i === 0)) { endOfOptions = true; continue; }
        if (endOfOptions || name === "trash-restore" || arg === "-" || !arg.startsWith("-")) {
          args.push(arg);
        } else if (arg === "--help") information = "help";
        else if (arg === "--version") information = "version";
        else if (arg === "--trash-dir" || arg.startsWith("--trash-dir=")) {
          const directory = arg === "--trash-dir" ? raw[++i] : arg.slice("--trash-dir=".length);
          if (!directory || directory.includes("\0")) throw new Error("--trash-dir requires a nonempty directory");
          directories.push(absolute(directory));
        } else if (name === "trash-put" && arg === "--verbose") verbose = true;
        else if (name === "trash-put" && arg === "--force") force = true;
        else if (!arg.startsWith("--")) {
          for (const flag of arg.slice(1)) {
            if (flag === "h") information = "help";
            else if (name === "trash-put" && flag === "f") force = true;
            else if (name === "trash-put" && flag === "v") verbose = true;
            else throw new Error(`unrecognized option '-${flag}'`);
          }
        } else throw new Error(`unrecognized option '${arg}'`);
      }
      if (information) {
        const text = information === "version" ? `${name} (safe-bash)\n`
          : `Usage: ${name} [OPTION]...${name === "trash-put" ? " PATH..." : ""}\n`
            + "  -h, --help             show help and exit\n  --version              show implementation information\n"
            + "  --trash-dir=TRASHDIR   select a trash directory through the backend\n"
            + (name === "trash-put" ? "  -f, --force            ignore missing files\n  -v, --verbose          explain successful trash operations\n  --                     treat remaining arguments as paths\n"
              : "                         may be repeated to list multiple directories\n");
        await writeText(context.stdout, text);
        return {exitCode: 0};
      }
      if (name === "trash-put") {
        if ((!args.length && !force) || args.length > limits.maxItems) throw new Error("expected PATH... within item limit");
        if (args.some(arg => !arg || arg.includes("\0"))) throw new Error("invalid path");
        let bytes = 0, exitCode = 0;
        for (const arg of args) {
          context.signal.throwIfAborted();
          let line = "";
          try {
            await backend.put(absolute(arg), context, directories.at(-1));
            if (verbose) line = `${name}: trashed '${arg}'\n`;
          } catch (error) {
            context.signal.throwIfAborted();
            if (force && typeof error === "object" && error !== null && "code" in error && error.code === "ENOENT") continue;
            exitCode = 1;
            line = `${name}: ${error instanceof Error ? error.message : "operation failed"}\n`;
          }
          if (line) {
            bytes += new TextEncoder().encode(line).length;
            if (bytes > limits.maxOutputBytes) throw new Error("trash output exceeds output limit");
            await writeText(context.stderr, line);
          }
        }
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
        const item = args[0];
        if (args.length !== 1 || !item || item.includes("/") || item.includes("\0") || item === "." || item === "..") throw new Error("usage: trash-restore ITEM");
        await backend.restore(item, context);
      }
      return {exitCode: 0};
    } catch (error) {
      context.signal.throwIfAborted();
      await writeText(context.stderr, `${name}: ${error instanceof Error ? error.message : "operation failed"}\n`);
      return {exitCode: 1};
    }
  }};
}
export function createTrashCommands(options: TrashCommandsOptions = {}): readonly CommandDefinition[] {
  return ["trash-put", "trash-list", "trash-restore"].map(name => createTrashCommand(options, name));
}
export function trashCommands(options: TrashCommandsOptions = {}): VirtualShellPlugin {
  const commands = createTrashCommands(options);
  return {name: "trash-commands", setup(host) {
    if (!options.replace) for (const command of commands) if (host.commands.has(command.name)) throw new Error(`Command already registered: ${command.name}`);
    for (const command of commands) host.commands.register(command, {replace: options.replace ?? false});
  }};
}
