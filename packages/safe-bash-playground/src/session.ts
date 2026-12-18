import {
  browserLimits,
  createMemoryFuseFileSystem,
  supportedCommands,
  createQuotaFuseFileSystem,
  mkdirFusePath,
  writeFuseFile,
  readFuseFile,
  readFuseDirectory,
  statFusePath,
  realpathFusePath,
  removeFusePath
} from "./engine/index.js";
import { executeInWorker } from "./execution.js";
import { sampleFiles } from "./samples.js";

export const MAX_FILE_BYTES = 2 * 1024 * 1024;
export const MAX_WORKSPACE_BYTES = 16 * 1024 * 1024;
export const SESSION_LIMITS = Object.freeze({
  maxFileBytes: MAX_FILE_BYTES,
  maxTotalBytes: MAX_WORKSPACE_BYTES
});
const shellBuiltins =
  ": true false pwd cd set shift export local unset read exit return break continue command builtin type readonly . source eval getopts let pushd dirs popd shopt".split(
    " "
  );

export interface FileEntry {
  path: string;
  name: string;
  kind: "file" | "directory";
  size: number;
}

export interface RunResult {
  stdout: string;
  stderr: string;
  exitCode: number;
}

export interface PlaygroundSession {
  readonly cwd: string;
  run(command: string, signal?: AbortSignal): Promise<RunResult>;
  entries(): Promise<FileEntry[]>;
  readFile(path: string): Promise<string>;
  readBytes(path: string): Promise<Uint8Array>;
  writeFile(path: string, text: string): Promise<void>;
  remove(path: string): Promise<void>;
  isBinary(path: string): Promise<boolean>;
  upload(files: { name: string; data: Uint8Array }[]): Promise<string[]>;
  complete(input: string): Promise<string[]>;
}

function hasControl(value: string): boolean {
  return Array.from(value).some((character) => {
    const code = character.codePointAt(0)!;
    return code < 32 || (code >= 127 && code <= 159);
  });
}

function resolvePath(cwd: string, input: string): string {
  if (!input || input.includes("\0")) throw new Error("Invalid file path");
  const expanded =
    input === "~" ? "/home" : input.startsWith("~/") ? `/home/${input.slice(2)}` : input;
  const parts: string[] = [];
  for (const part of (expanded.startsWith("/") ? expanded : `${cwd}/${expanded}`).split("/")) {
    if (!part || part === ".") continue;
    if (part === "..") parts.pop();
    else parts.push(part);
  }
  return `/${parts.join("/")}`;
}

function uploadName(input: string): string {
  const basename = input.split("\\").join("/").split("/").at(-1) ?? "";
  const cleaned = Array.from(basename)
    .filter((character) => !hasControl(character))
    .join("")
    .trim();
  return !cleaned || cleaned === "." || cleaned === ".." ? "upload" : cleaned;
}

function checkFileSize(size: number): void {
  if (size > MAX_FILE_BYTES) throw new Error("Files must not exceed 2 MiB");
}

function completionToken(input: string) {
  let start = 0;
  let value = "";
  let quote = "";
  let openingQuote = "";
  let escaped = false;
  let commandPosition = true;
  for (let index = 0; index < input.length; index++) {
    const character = input[index]!;
    if (escaped) {
      value += character;
      escaped = false;
    } else if (character === "\\" && quote !== "'") {
      if (quote === '"' && !'\\"$`\n'.includes(input[index + 1] ?? "")) value += character;
      else escaped = true;
    } else if (quote) {
      if (character === quote) quote = "";
      else value += character;
    } else if (character === "'" || character === '"') {
      quote = character;
      if (index === start) openingQuote = character;
    } else if (character.trim() === "" || ";|&<>()".includes(character)) {
      if (commandPosition && index > start) {
        // Inspect the spelling before quote removal: quoted keywords and
        // escaped assignment names are ordinary command words.
        const word = input.slice(start, index);
        const equals = word.indexOf("=");
        const name = word.slice(0, word[equals - 1] === "+" ? equals - 1 : equals);
        const assignment = equals > 0 && name.length > 0 && Array.from(name).every(
          (letter, position) => letter === "_" || (letter >= "a" && letter <= "z") ||
            (letter >= "A" && letter <= "Z") || (position > 0 && letter >= "0" && letter <= "9")
        );
        commandPosition = assignment ||
          ["if", "then", "elif", "else", "while", "until", "do", "time", "!", "{"].includes(word);
      }
      if (";|&()\n".includes(character)) commandPosition = true;
      if ("<>".includes(character)) commandPosition = false;
      start = index + 1;
      value = "";
      openingQuote = "";
    } else {
      value += character;
    }
  }
  return { start, value, quote: openingQuote, commandPosition };
}

function quoteCompletion(value: string, quote: string): string {
  if (quote === "'") return `'${value.split("'").join("'\\''")}'`;
  if (quote === '"') {
    return `"${Array.from(value)
      .map((character) => ('\\"$`'.includes(character) ? `\\${character}` : character))
      .join("")}"`;
  }
  return Array.from(value)
    .map((character) =>
      character.trim() === "" || "\\'\"$`;|&<>(){}[]*?!#".includes(character)
        ? `\\${character}`
        : character
    )
    .join("");
}

export async function createSession(): Promise<PlaygroundSession> {
  const fs = createMemoryFuseFileSystem();
  const encoder = new TextEncoder();
  const decoder = new TextDecoder("utf-8", { ignoreBOM: true });
  let cwd = "/home";
  let queue: Promise<unknown> = Promise.resolve();
  const serial = <Result>(operation: () => Promise<Result>): Promise<Result> => {
    const result = queue.then(operation);
    queue = result.catch(() => undefined);
    return result;
  };
  for (const directory of ["/home", "/home/examples", "/home/data", "/home/uploads"]) {
    await mkdirFusePath(fs, directory, { recursive: true });
  }
  for (const [path, text] of Object.entries(sampleFiles))
    await writeFuseFile(fs, path, encoder.encode(text));

  async function checkCapacity(path: string, size: number): Promise<void> {
    let previousSize = 0n;
    let links = 1n;
    try {
      const stat = await statFusePath(fs, path);
      previousSize = stat.type === "file" ? stat.size : 0n;
      links = stat.nlink ?? 1n;
    } catch (error) {
      if (!(error instanceof Error) || !("code" in error) || error.code !== "ENOENT") throw error;
    }
    const total = (await entries()).reduce((sum, entry) => sum + entry.size, 0);
    if (BigInt(total) + (BigInt(size) - previousSize) * links > BigInt(MAX_WORKSPACE_BYTES)) {
      throw new Error("Workspace must not exceed 16 MiB");
    }
  }
  const guardedFs = createQuotaFuseFileSystem(fs, {
    maxBytes: MAX_WORKSPACE_BYTES,
    maxScanEntries: Number.MAX_SAFE_INTEGER,
    maxScanDepth: Number.MAX_SAFE_INTEGER
  });
  const commands = supportedCommands;
  const tasks = sampleFiles["/home/WELCOME.md"]!.split("\n")
        .filter((line) => line.startsWith("  "))
        .join("\n");
  const help = `Safe Bash playground

Engine / Registered commands:
${commands.join(" ")}

Shell builtins:
${shellBuiltins.join(" ")}
Shell script interpreters: sh, bash.
Pipelines, redirection, substitutions, functions, and loops use the real shell.

Playground command:
  help — this reference; supports pipelines and redirection.

UI-only controls:
  clear — clear output when entered alone (not a pipeline command).
  Reset button — restore the workspace; Upload/Download buttons — transfer files.
  Ctrl+C — cancel the running command (completed file changes are retained).
  Tab — completion; Up/Down — history; Ctrl/Cmd+L — clear output.

Try:
  cd /home
${tasks}
  bash examples/hello.sh

Limits:
  Uploaded/edited files: ${MAX_FILE_BYTES / 1024 ** 2} MiB each (UTF-8 bytes for text).
  Workspace: ${MAX_WORKSPACE_BYTES / 1024 ** 2} MiB logical file bytes, including shell writes.
  Shell files may exceed the upload/edit limit within the workspace budget.
  Output: ${browserLimits.maxOutputBytes! / 1024} KiB; source: ${browserLimits.maxSourceBytes! / 1024} KiB.
  Commands: ${browserLimits.maxCommands}; loop iterations: ${browserLimits.maxLoopIterations}.
  A page-owned 5-second deadline terminates the dedicated shell worker.
  Shell execution is off-page; filesystem/UI work still runs on the page.
  Termination is not a hard heap limit; acknowledged file changes are retained.
  Regex/ERE workers use protocol work/byte budgets and timeouts.
  Node resourceLimits heap/stack caps are not enforced in browser workers.
  Worker cleanup does not guarantee page survival under memory exhaustion.

Cwd and files persist between commands; variables and functions do not.
Uploads are saved under /home/uploads. Reload/Reset discards the workspace.
Download anything you want to keep. Tab completes commands and paths.
Python, Node.js, TypeScript, Rust, Go, C, Ruby, and Java runtimes are not installed.
All ${commands.length} agent commands are available, including grep, rg, sed, awk, jq, and find.
Regex searches and [[ =~ ]] run in Web Workers. Network/OS commands remain unavailable.
`;

  async function entries(): Promise<FileEntry[]> {
    const result: FileEntry[] = [];
    const pending = ["/"];
    while (pending.length) {
      const directory = pending.pop()!;
      for (const entry of await readFuseDirectory(fs, directory)) {
        const name = decoder.decode(entry.name);
        const path = `${directory === "/" ? "" : directory}/${name}`;
        const stat = await statFusePath(fs, path, { followFinal: false });
        const kind = stat.type === "directory" ? "directory" : "file";
        result.push({ path, name, kind, size: kind === "directory" ? 0 : Number(stat.size) });
        if (kind === "directory") pending.push(path);
      }
    }
    return result.sort((left, right) => left.path.localeCompare(right.path));
  }

  async function recoverCwd(): Promise<void> {
    while (cwd !== "/") {
      try {
        if ((await statFusePath(fs, cwd)).type === "directory") return;
      } catch {
        cwd = resolvePath(cwd, "..");
        continue;
      }
      cwd = resolvePath(cwd, "..");
    }
  }

  const session: PlaygroundSession = {
    get cwd() {
      return cwd;
    },
    run(command, signal) {
      return serial(async () => {
        try {
          return await executeInWorker(guardedFs, command, cwd, help, (nextCwd) => {
            cwd = nextCwd;
          }, signal);
        } catch (error) {
          return {
            stdout: "",
            stderr: `${error instanceof Error ? error.message : String(error)}\n`,
            exitCode: 1
          };
        } finally {
          await recoverCwd();
        }
      });
    },
    entries,
    async readFile(path) {
      return decoder.decode(await readFuseFile(fs, resolvePath(cwd, path)));
    },
    readBytes(path) {
      return readFuseFile(fs, resolvePath(cwd, path));
    },
    writeFile(path, text) {
      return serial(async () => {
        let resolved = resolvePath(cwd, path);
        const data = encoder.encode(text);
        checkFileSize(data.length);
        try {
          resolved = await realpathFusePath(fs, resolved);
        } catch (error) {
          if (!(error instanceof Error) || !("code" in error) || error.code !== "ENOENT")
            throw error;
        }
        await checkCapacity(resolved, data.length);
        await writeFuseFile(fs, resolved, data);
      });
    },
    remove(path) {
      return serial(async () => {
        const resolved = resolvePath(cwd, path);
        if (resolved === "/" || resolved === "/home") {
          throw new Error("Cannot remove the workspace root");
        }
        await removeFusePath(fs, resolved, { recursive: true });
        await recoverCwd();
      });
    },
    async isBinary(path) {
      const data = await readFuseFile(fs, resolvePath(cwd, path));
      try {
        new TextDecoder("utf-8", { fatal: true }).decode(data);
      } catch {
        return true;
      }
      return data.some((byte) => byte === 0 || byte < 9 || (byte > 13 && byte < 32));
    },
    async upload(files) {
      let incomingBytes = 0;
      for (const file of files) {
        checkFileSize(file.data.length);
        incomingBytes += file.data.length;
      }
      if (incomingBytes > MAX_WORKSPACE_BYTES) throw new Error("Workspace must not exceed 16 MiB");
      const incoming = files.map((file) => ({
        name: uploadName(file.name),
        data: file.data.slice()
      }));
      return serial(async () => {
        const current = await entries();
        const directory = current.find((entry) => entry.path === "/home/uploads");
        if (
          (directory && directory.kind !== "directory") ||
          (await realpathFusePath(fs, "/home")) !== "/home"
        ) {
          throw new Error("Uploads require a real /home/uploads directory");
        }
        let total = current.reduce((sum, entry) => sum + entry.size, 0);
        const occupied = new Set(current.map((entry) => entry.path));
        const prepared = incoming.map(({ name, data }) => {
          checkFileSize(data.length);
          total += data.length;
          if (total > MAX_WORKSPACE_BYTES) throw new Error("Workspace must not exceed 16 MiB");
          const dot = name.lastIndexOf(".");
          const stem = dot > 0 ? name.slice(0, dot) : name;
          const extension = dot > 0 ? name.slice(dot) : "";
          let path = `/home/uploads/${name}`;
          for (let suffix = 2; occupied.has(path); suffix++)
            path = `/home/uploads/${stem}-${suffix}${extension}`;
          occupied.add(path);
          return { path, data };
        });
        if (!prepared.length) return [];
        await mkdirFusePath(fs, "/home/uploads", { recursive: true });
        const created: string[] = [];
        try {
          for (const file of prepared) {
            await writeFuseFile(fs, file.path, file.data, { flag: "wx" });
            created.push(file.path);
          }
        } catch (error) {
          for (const path of created) await removeFusePath(fs, path);
          throw error;
        }
        return created;
      });
    },
    async complete(input) {
      const token = completionToken(input);
      const prefix = input.slice(0, token.start);
      const candidates = new Set<string>();
      if (token.commandPosition && !token.value.includes("/")) {
        for (const command of [
          ...supportedCommands,
          "help",
          ...shellBuiltins,
          "sh",
          "bash"
        ]) {
          if (command.startsWith(token.value)) candidates.add(prefix + command);
        }
      }
      const slash = token.value.lastIndexOf("/");
      const directory = slash < 0 ? "" : token.value.slice(0, slash + 1);
      const name = token.value.slice(slash + 1);
      try {
        const resolved = resolvePath(cwd, directory || ".");
        for (const entry of await readFuseDirectory(fs, resolved)) {
          const entryName = decoder.decode(entry.name);
          if (!entryName.startsWith(name) || (name === "" && entryName.startsWith("."))) continue;
          const value = directory + entryName + (entry.type === "directory" ? "/" : "");
          candidates.add(prefix + quoteCompletion(value, token.quote));
        }
      } catch {
        return [...candidates].sort();
      }
      return [...candidates].sort();
    }
  };
  return session;
}
