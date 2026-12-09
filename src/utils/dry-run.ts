import { basename } from "node:path";
import { createTwoFilesPatch } from "diff";
import chalk from "chalk";
import { posixPath, type FuseFileSystem, type FuseInode, type FuseFileHandle, type FsOptions } from "@poe-code/safe-fs/contracts";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/fs/memory";
import { createOverlayFuseFileSystem } from "@poe-code/safe-fs/fs/overlay";

const REDACTED_PLACEHOLDER = "<redacted>";
const SENSITIVE_KEYS = [
  "apiKey",
  "api_key",
  "apiKeyHelper",
  "ANTHROPIC_API_KEY",
  "ANTHROPIC_CUSTOM_HEADERS",
  "CUSTOM_POE_API_KEY",
  "POE_API_KEY",
  "experimental_bearer_token",
  "bearer_token",
  "access_token",
  "refresh_token",
  "secret",
  "token",
  "password"
];
const AUTH_FILE_SENSITIVE_KEYS = ["key"];
const SECRET_VALUE_PREFIXES = ["sk-poe-", "sk-ant-", "cfut_", "Bearer "];

export type DryRunOperation =
  | {
      type: "writeFile";
      path: string;
      nextContent: string;
      previousContent: string | null;
    }
  | {
      type: "mkdir";
      path: string;
      options?: { recursive?: boolean };
      existing?: boolean;
    }
  | {
      type: "unlink";
      path: string;
    }
  | {
      type: "rm";
      path: string;
      options?: { recursive?: boolean; force?: boolean };
    }
  | {
      type: "copyFile";
      from: string;
      to: string;
    }
  | {
      type: "chmod";
      path: string;
      mode: number;
    }
  | {
      type: "symlink";
      target: string;
      path: string;
    }
  | {
      type: "rename";
      from: string;
      to: string;
    };

export class DryRunRecorder {
  private operations: DryRunOperation[] = [];

  record(operation: DryRunOperation): void {
    this.operations.push(operation);
  }

  // Atomic writers stage content in a temp file and rename it over the target.
  // Pulling the staged write back out lets the rename re-record it against the
  // real target, so the preview diffs the delta instead of the whole file.
  takeStagedWrite(path: string): Extract<DryRunOperation, { type: "writeFile" }> | null {
    for (let index = this.operations.length - 1; index >= 0; index -= 1) {
      const operation = this.operations[index];
      if (operation.type === "writeFile" && operation.path === path) {
        this.operations.splice(index, 1);
        return operation;
      }
    }
    return null;
  }

  drain(): DryRunOperation[] {
    const snapshot = this.operations;
    this.operations = [];
    return snapshot;
  }
}

export function createDryRunFileSystem(
  base: FuseFileSystem,
  recorder: DryRunRecorder
): FuseFileSystem {
  const upper = createMemoryFuseFileSystem();
  const fs = createOverlayFuseFileSystem({ lower: base, upper });
  // Names are diagnostics only. Keep their lineage so retained handles follow
  // preview renames without ever resolving a diagnostic name for authority.
  interface DisplayEntry { parent?: DisplayEntry; name: string }
  const names = new WeakMap<FuseInode, DisplayEntry>();
  names.set(fs.root, { name: "/" });
  const pending = new Map<FuseFileHandle, { entry: DisplayEntry; previousContent: string | null }>();
  const decoder = new TextDecoder("utf-8", { ignoreBOM: true });
  const displayPath = (entry: DisplayEntry): string => entry.parent
    ? posixPath.join(displayPath(entry.parent), entry.name) : entry.name;
  const childName = (parent: FuseInode, name: Uint8Array): DisplayEntry | undefined => {
    const parentName = names.get(parent);
    return parentName ? { parent: parentName, name: decoder.decode(name) } : undefined;
  };
  const remember = (ino: FuseInode, entry: DisplayEntry | undefined): void => {
    if (!entry) return;
    const previous = names.get(ino);
    if (previous) Object.assign(previous, entry);
    else names.set(ino, entry);
  };
  // Read through retained authority. Display paths are never used to acquire files.
  const readText = async (ino: FuseInode, options: FsOptions = {}): Promise<string | null> => {
    options.signal?.throwIfAborted();
    try {
      if ((await fs.getattr(ino, undefined, options)).type !== "file") return null;
      const fh = await fs.open(ino, { ...options, access: "read" });
      try {
        const text = new TextDecoder("utf-8", { ignoreBOM: true });
        let result = "", offset = 0n;
        while (true) {
          const bytes = await fs.read(ino, fh, offset, 65_536, options);
          if (bytes.length === 0) return result + text.decode();
          result += text.decode(bytes, { stream: true });
          offset += BigInt(bytes.length);
        }
      } finally {
        await fs.release(ino, fh);
      }
    } catch {
      options.signal?.throwIfAborted();
      return null;
    }
  };
  const readEntry = async (parent: FuseInode, name: Uint8Array, options: FsOptions = {}): Promise<string | null> => {
    options.signal?.throwIfAborted();
    try {
      const entry = await fs.lookup(parent, name, options);
      try { return await readText(entry.ino, options); }
      finally { await fs.forget(entry.ino, 1); }
    } catch { options.signal?.throwIfAborted(); return null; }
  };
  const beginWrite = async (ino: FuseInode, fh: FuseFileHandle, options: FsOptions = {}): Promise<void> => {
    options.signal?.throwIfAborted();
    const entry = names.get(ino);
    if (entry && !pending.has(fh)) pending.set(fh, { entry, previousContent: await readText(ino, options) });
  };
  let destruction: Promise<void> | undefined;
  return {
    ...fs,
    async lookup(parent, name, options) {
      const entry = await fs.lookup(parent, name, options);
      remember(entry.ino, childName(parent, name));
      return entry;
    },
    async create(parent, name, options) {
      const previousContent = await readEntry(parent, name, options);
      const entry = await fs.create!(parent, name, options);
      const display = childName(parent, name);
      remember(entry.ino, display);
      if (display) pending.set(entry.fh, { entry: display, previousContent });
      return entry;
    },
    async write(ino, fh, offset, bytes, options) {
      await beginWrite(ino, fh, options);
      return fs.write!(ino, fh, offset, bytes, options);
    },
    async append(ino, fh, bytes, options) {
      await beginWrite(ino, fh, options);
      return fs.append!(ino, fh, bytes, options);
    },
    async setattr(ino, changes, fh, options) {
      options?.signal?.throwIfAborted();
      const entry = names.get(ino);
      let previousContent: string | null = null;
      if (entry && changes.size !== undefined) {
        if (fh !== undefined) await beginWrite(ino, fh, options);
        else previousContent = await readText(ino, options);
      }
      const result = await fs.setattr!(ino, changes, fh, options);
      if (entry) {
        const path = displayPath(entry);
        if (changes.mode !== undefined) recorder.record({ type: "chmod", path, mode: changes.mode });
        if (changes.size !== undefined && fh === undefined) recorder.record({ type: "writeFile", path, previousContent, nextContent: await readText(ino) ?? "" });
      }
      return result;
    },
    async release(ino, fh) {
      const change = pending.get(fh);
      pending.delete(fh);
      try {
        if (change) recorder.record({ type: "writeFile", path: displayPath(change.entry), previousContent: change.previousContent, nextContent: await readText(ino) ?? "" });
      } finally {
        await fs.release(ino, fh);
      }
    },
    async mkdir(parent, name, mode, options) {
      const result = await fs.mkdir!(parent, name, mode, options);
      const entry = childName(parent, name);
      remember(result.ino, entry);
      if (entry) recorder.record({ type: "mkdir", path: displayPath(entry) });
      return result;
    },
    async symlink(parent, name, target, options) {
      const result = await fs.symlink!(parent, name, target, options);
      const entry = childName(parent, name);
      remember(result.ino, entry);
      if (entry) recorder.record({ type: "symlink", path: displayPath(entry), target: decoder.decode(target) });
      return result;
    },
    async publish(parent, name, source, options) {
      const previousContent = await readEntry(parent, name, options);
      const result = await fs.publish!(parent, name, source, options);
      const entry = childName(parent, name);
      remember(result.ino, entry);
      if (entry) recorder.record({ type: "writeFile", path: displayPath(entry), previousContent, nextContent: await readText(result.ino) ?? "" });
      return result;
    },
    async publishSymlink(parent, name, target, options) {
      const result = await fs.publishSymlink!(parent, name, target, options);
      const entry = childName(parent, name);
      remember(result.ino, entry);
      if (entry) recorder.record({ type: "symlink", path: displayPath(entry), target: decoder.decode(target) });
      return result;
    },
    async rename(parent, name, destination, newName, options) {
      const fromEntry = childName(parent, name), toEntry = childName(destination, newName);
      const previousContent = await readEntry(destination, newName, options);
      const source = await fs.lookup(parent, name, options);
      try {
        await fs.rename!(parent, name, destination, newName, options);
        remember(source.ino, toEntry);
        if (fromEntry && toEntry) {
          const from = displayPath(fromEntry), to = displayPath(toEntry);
          const staged = recorder.takeStagedWrite(from);
          recorder.record(staged ? { type: "writeFile", path: to, previousContent, nextContent: staged.nextContent } : { type: "rename", from, to });
        }
      } finally { await fs.forget(source.ino, 1); }
    },
    async unlink(parent, name, options) {
      const result = await fs.unlink!(parent, name, options);
      const entry = childName(parent, name);
      if (entry) recorder.record({ type: "unlink", path: displayPath(entry) });
      return result;
    },
    async rmdir(parent, name, options) {
      const result = await fs.rmdir!(parent, name, options);
      const entry = childName(parent, name);
      if (entry) recorder.record({ type: "rm", path: displayPath(entry), options: { recursive: true } });
      return result;
    },
    destroy() {
      return destruction ??= (async () => {
        let failed = false;
        try { await fs.destroy(); }
        catch (error) { failed = true; throw error; }
        finally {
          pending.clear();
          await upper.destroy().catch(error => { if (!failed) throw error; });
        }
      })();
    }
  };
}

export function formatDryRunOperations(
  operations: DryRunOperation[]
): string[] {
  if (operations.length === 0) {
    return [chalk.dim("# no filesystem changes")];
  }

  const lines: string[] = [];
  for (const operation of coalesceWrites(operations)) {
    const formatted = formatOperation(operation);
    if (Array.isArray(formatted)) {
      if (formatted.length === 0) {
        continue;
      }
      const [first, ...rest] = formatted;
      const indented = rest.map((line) => `  ${line}`);
      lines.push([first, ...indented].join("\n"));
    } else {
      lines.push(formatted);
    }
  }
  return lines;
}

// A manifest may write the same target several times (e.g. transform then
// merge). Every write is staged against the same untouched baseline, so only
// the last content is the outcome: report one baseline-to-final change per path.
function coalesceWrites(operations: DryRunOperation[]): DryRunOperation[] {
  const result: DryRunOperation[] = [];
  const writeIndexByPath = new Map<string, number>();

  for (const operation of operations) {
    if (operation.type !== "writeFile") {
      result.push(operation);
      continue;
    }
    const existingIndex = writeIndexByPath.get(operation.path);
    if (existingIndex === undefined) {
      writeIndexByPath.set(operation.path, result.length);
      result.push(operation);
      continue;
    }
    const first = result[existingIndex] as Extract<DryRunOperation, { type: "writeFile" }>;
    result[existingIndex] = {
      ...first,
      nextContent: operation.nextContent
    };
  }

  return result;
}

function formatOperation(operation: DryRunOperation): string | string[] {
  switch (operation.type) {
    case "mkdir": {
      const recursiveFlag = operation.options?.recursive ? " -p" : "";
      const command = `mkdir${recursiveFlag} ${quoteShellArgument(operation.path)}`;
      if (operation.existing === true) {
        return renderOperationCommand(command, chalk.dim, "# exists");
      }
      return renderOperationCommand(command, chalk.cyan, "# ensure");
    }
    case "unlink":
      return renderOperationCommand(`rm ${quoteShellArgument(operation.path)}`, chalk.red, "# delete");
    case "rm": {
      const flags: string[] = [];
      if (operation.options?.recursive) {
        flags.push("-r");
      }
      if (operation.options?.force) {
        flags.push("-f");
      }
      const flagSuffix = flags.length > 0 ? ` ${flags.join(" ")}` : "";
      return renderOperationCommand(`rm${flagSuffix} ${quoteShellArgument(operation.path)}`, chalk.red, "# delete");
    }
    case "copyFile":
      return renderOperationCommand(
        `cp ${quoteShellArgument(operation.from)} ${quoteShellArgument(operation.to)}`,
        chalk.cyan,
        "# copy"
      );
    case "chmod": {
      const mode = operation.mode.toString(8);
      return renderOperationCommand(
        `chmod ${mode} ${quoteShellArgument(operation.path)}`,
        chalk.cyan,
        "# permissions"
      );
    }
    case "symlink":
      return renderOperationCommand(
        `ln -s ${quoteShellArgument(operation.target)} ${quoteShellArgument(operation.path)}`,
        chalk.cyan,
        "# symlink"
      );
    case "rename":
      return renderOperationCommand(
        `mv ${quoteShellArgument(operation.from)} ${quoteShellArgument(operation.to)}`,
        chalk.cyan,
        "# rename"
      );
    case "writeFile": {
      return renderWriteOperation(operation);
    }
    default: {
      const neverOp: never = operation;
      return chalk.dim(`# unknown ${(neverOp as any).type}`);
    }
  }
}

function renderOperationCommand(
  command: string,
  colorize: (value: string) => string,
  detail: string
): string {
  return `${colorize(command)} ${chalk.dim(detail)}`;
}

function quoteShellArgument(value: string): string {
  if (value.length > 0 && isBareShellArgument(value)) {
    return value;
  }
  return `'${value.replaceAll("'", "'\"'\"'")}'`;
}

function isBareShellArgument(value: string): boolean {
  for (const char of value) {
    if (!isBareShellArgumentChar(char)) {
      return false;
    }
  }
  return true;
}

function isBareShellArgumentChar(char: string): boolean {
  const code = char.charCodeAt(0);
  return (
    (code >= 48 && code <= 57) ||
    (code >= 65 && code <= 90) ||
    (code >= 97 && code <= 122) ||
    char === "/" ||
    char === "." ||
    char === "_" ||
    char === "-" ||
    char === ":" ||
    char === "@" ||
    char === "%" ||
    char === "+" ||
    char === "=" ||
    char === ","
  );
}

function describeWriteChange(
  previous: string | null,
  next: string
): "create" | "update" | "noop" {
  if (previous == null) {
    return "create";
  }
  if (previous === next) {
    return "noop";
  }
  return "update";
}

function renderWriteCommand(
  path: string,
  change: "create" | "update" | "noop"
): string {
  const command = `cat > ${quoteShellArgument(path)}`;
  if (change === "create") {
    return renderOperationCommand(command, chalk.green, "# create");
  }
  if (change === "update") {
    return renderOperationCommand(command, chalk.yellow, "# update");
  }
  return renderOperationCommand(command, chalk.dim, "# no change");
}

function renderWriteOperation(
  operation: Extract<DryRunOperation, { type: "writeFile" }>
): string[] {
  const change = describeWriteChange(
    operation.previousContent,
    operation.nextContent
  );
  const lines: string[] = [renderWriteCommand(operation.path, change)];
  if (change === "noop") {
    return lines;
  }
  lines.push(
    ...renderUnifiedDiff(
      operation.path,
      operation.previousContent,
      operation.nextContent
    )
  );
  return lines;
}

export function renderUnifiedDiff(
  targetPath: string,
  previousContent: string | null,
  nextContent: string
): string[] {
  const sanitizedPrevious =
    previousContent == null
      ? null
      : redactContentForDiff(targetPath, previousContent);
  const sanitizedNext = redactContentForDiff(targetPath, nextContent);
  const oldLabel = previousContent == null ? "/dev/null" : targetPath;
  const patch = createTwoFilesPatch(
    oldLabel,
    targetPath,
    sanitizedPrevious ?? "",
    sanitizedNext,
    "",
    "",
    { context: 3 }
  );
  const diffLines = patch
    .split("\n")
    .filter((line: string) => line.length > 0);
  const lines: string[] = [];
  for (const line of diffLines) {
    if (line.startsWith("Index:") || line.startsWith("====")) {
      continue;
    }
    if (line.startsWith("---") || line.startsWith("+++")) {
      lines.push(chalk.dim(line.trimEnd()));
      continue;
    }
    if (line.startsWith("@@")) {
      lines.push(chalk.cyan(line));
      continue;
    }
    if (line.startsWith("+")) {
      lines.push(chalk.green(line[0] ?? "+") + line.slice(1));
      continue;
    }
    if (line.startsWith("-")) {
      lines.push(chalk.red(line[0] ?? "-") + line.slice(1));
      continue;
    }
    if (line.startsWith("\\ No newline")) {
      lines.push(chalk.dim(line));
      continue;
    }
    lines.push(chalk.dim(line));
  }
  return lines;
}

function redactContentForDiff(targetPath: string, content: string): string {
  const keys = [...SENSITIVE_KEYS];
  if (basename(targetPath).toLowerCase() === "auth.json") {
    keys.push(...AUTH_FILE_SENSITIVE_KEYS);
  }
  return content
    .split("\n")
    .map((line) => redactLine(line, keys))
    .join("\n");
}

function redactLine(line: string, keys: string[]): string {
  let result = line;
  for (const key of keys) {
    result = redactKeyedValue(result, key);
  }
  return redactSecretValueTokens(result);
}

function redactApiKeyHelperValue(value: string): string {
  const echoIndex = value.indexOf("echo ");
  if (echoIndex >= 0) {
    const prefix = value.slice(0, echoIndex + "echo ".length);
    return `${prefix}${REDACTED_PLACEHOLDER}`;
  }
  return REDACTED_PLACEHOLDER;
}

function redactKeyedValue(line: string, key: string): string {
  const keyIndex = findKeyIndex(line, key);
  if (keyIndex === -1) {
    return line;
  }
  const separatorIndex = findSeparatorIndex(line, keyIndex + key.length);
  if (separatorIndex === -1) {
    return line;
  }
  const span = findValueSpan(line, separatorIndex + 1);
  if (span == null) {
    return line;
  }
  const currentValue = line.slice(span.start, span.end);
  const nextValue =
    key === "apiKeyHelper"
      ? redactApiKeyHelperValue(currentValue)
      : REDACTED_PLACEHOLDER;
  return `${line.slice(0, span.start)}${nextValue}${line.slice(span.end)}`;
}

function findKeyIndex(line: string, key: string): number {
  let searchFrom = 0;
  while (searchFrom <= line.length - key.length) {
    const keyIndex = line.indexOf(key, searchFrom);
    if (keyIndex === -1) {
      return -1;
    }
    const before = line.charAt(keyIndex - 1);
    const after = line.charAt(keyIndex + key.length);
    if (!isKeyNameChar(before) && !isKeyNameChar(after)) {
      return keyIndex;
    }
    searchFrom = keyIndex + 1;
  }
  return -1;
}

function isKeyNameChar(char: string): boolean {
  if (char.length === 0) {
    return false;
  }
  const code = char.charCodeAt(0);
  return (
    (code >= 48 && code <= 57) ||
    (code >= 65 && code <= 90) ||
    (code >= 97 && code <= 122) ||
    char === "_" ||
    char === "-"
  );
}

function findSeparatorIndex(line: string, searchFrom: number): number {
  for (let index = searchFrom; index < line.length; index += 1) {
    const char = line.charAt(index);
    if (char === ":" || char === "=") {
      return index;
    }
    if (char !== " " && char !== "\t" && char !== "\"" && char !== "'") {
      return -1;
    }
  }
  return -1;
}

function findValueSpan(
  line: string,
  searchFrom: number
): { start: number; end: number } | null {
  let start = searchFrom;
  while (start < line.length && isValuePaddingChar(line.charAt(start))) {
    start += 1;
  }
  if (start >= line.length) {
    return null;
  }
  const quote = line.charAt(start);
  if (quote === "\"" || quote === "'") {
    const end = line.indexOf(quote, start + 1);
    if (end === -1) {
      return null;
    }
    return { start: start + 1, end };
  }
  let end = line.length;
  while (end > start && isValuePaddingChar(line.charAt(end - 1))) {
    end -= 1;
  }
  if (end <= start) {
    return null;
  }
  return { start, end };
}

function isValuePaddingChar(char: string): boolean {
  return char === " " || char === "\t" || char === "\r" || char === ",";
}

function redactSecretValueTokens(line: string): string {
  let result = line;
  for (const prefix of SECRET_VALUE_PREFIXES) {
    let searchFrom = 0;
    while (true) {
      const start = result.indexOf(prefix, searchFrom);
      if (start === -1) {
        break;
      }
      let end = start + prefix.length;
      while (end < result.length && isSecretTokenChar(result.charAt(end))) {
        end += 1;
      }
      if (end === start + prefix.length) {
        searchFrom = end;
        continue;
      }
      result = `${result.slice(0, start)}${REDACTED_PLACEHOLDER}${result.slice(end)}`;
      searchFrom = start + REDACTED_PLACEHOLDER.length;
    }
  }
  return result;
}

function isSecretTokenChar(char: string): boolean {
  return isKeyNameChar(char) || char === "." || char === "~" || char === "+" || char === "/";
}

// Whether an operation would actually alter the filesystem, so a preview can
// tell the user that an already-configured agent needs no changes.
export function describesChange(operation: DryRunOperation): boolean {
  if (operation.type === "writeFile") {
    return operation.previousContent !== operation.nextContent;
  }
  if (operation.type === "mkdir") {
    return operation.existing !== true;
  }
  return true;
}
