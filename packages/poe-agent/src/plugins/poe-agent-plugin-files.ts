import { hostProcess } from "#agent-platform";
import { BytePath, type FuseFileSystem } from "@poe-platform/safe-fs/contracts";
import { mkdirFusePath, readFuseFile, readFuseDirectory, statFusePath, resolveFuseParent, openFuseFile } from "@poe-platform/safe-fs/runtime-core";
import { resolvePluginFileSystem, withPluginFileSystem, type AgentRuntime } from "../runtime/filesystem.js";
import { globFileSystem, searchFileSystem } from "../runtime/filesystem-search.js";
import { execFile } from "#agent-platform";
import { nativePath as path } from "#agent-platform";
import { nativePath } from "#agent-platform";
import { fastGlob } from "#agent-platform";
import { hasOwnErrorCode } from "../error-codes.js";
import type { AgentPlugin } from "../runtime/plugin-types.js";
import {
  readOptionalString,
  readOptionalStringArray,
  rejectUnknownKeys,
  toOptionsObject
} from "./parse-options.js";
import {
  getOptionalBoolean,
  getOptionalNonNegativeInteger,
  getOptionalString,
  getRequiredString,
  isObjectRecord,
  assertNoSymbolicLinkPath,
  assertAllowedPathEntries,
  normalizeAllowedPaths,
  resolveAllowedPath
} from "./plugin-args.js";
import type { PluginSpec } from "./registry.js";

type GrepOutputMode = "files_with_matches" | "content" | "count";

type SearchContentOptions = {
  pattern: string;
  path: string;
  glob?: string;
  outputMode: GrepOutputMode;
  lineNumbers: boolean;
  ignoreCase: boolean;
  signal: AbortSignal;
};

type SearchContentFn = (options: SearchContentOptions) => Promise<string>;

type GlobFilesOptions = {
  pattern: string;
  cwd: string;
};

type GlobFilesFn = (options: GlobFilesOptions) => Promise<string[]>;

type FilesPluginOptions = {
  cwd?: string;
  allowedPaths?: string[];
  fs?: FuseFileSystem;
  searchContent?: SearchContentFn;
  globFiles?: GlobFilesFn;
};

export type FilesPluginConfigOptions = Pick<FilesPluginOptions, "cwd" | "allowedPaths">;


const filesPlugin = (options: FilesPluginOptions = {}): AgentPlugin => {
  if (options.allowedPaths) assertAllowedPathEntries(options.allowedPaths);
  function services(fs: FuseFileSystem, runtime?: AgentRuntime) {
    const path = runtime?.customFs || options.fs ? nativePath.posix : nativePath;
    const cwd = path.resolve(runtime?.cwd ?? options.cwd ?? hostProcess.cwd(), options.cwd ?? ".");
    const searchFs = runtime?.customFs || options.fs ? fs : undefined;
    if (runtime?.customFs && (options.searchContent || options.globFiles)) {
      throw new Error("Search overrides conflict with the configured agent filesystem.");
    }
    return {
      cwd, fs, path, allowedPaths: normalizeAllowedPaths(cwd, options.allowedPaths, path),
      searchContent: options.searchContent ?? (searchFs
        ? (searchOptions: SearchContentOptions) => searchFileSystem(searchOptions, searchFs)
        : (searchOptions: SearchContentOptions) => defaultSearchContent(searchOptions, fs)),
      globFiles: options.globFiles ?? (options.fs || runtime?.customFs
        ? (globOptions: GlobFilesOptions) => globFileSystem(globOptions, fs)
        : defaultGlobFiles),
    };
  }

  const readFileTool = {
    name: "read_file",
    description: "Read UTF-8 content from a file.",
    policy: {
      read: true,
      edit: true
    },
    inputSchema: {
      type: "object",
      properties: {
        path: {
          type: "string",
          description: "Path to the file to read."
        },
        offset: {
          type: "integer",
          minimum: 0,
          description: "Zero-based starting line offset."
        },
        limit: {
          type: "integer",
          minimum: 0,
          description: "Maximum number of lines to read."
        }
      },
      required: ["path"]
    },
    async call(args: unknown, ctx?: { runtime?: AgentRuntime }) {
      return withPluginFileSystem(ctx?.runtime, options.fs, async fs => {
      const { cwd, path, allowedPaths } = services(fs, ctx?.runtime);
      const filePath = resolveAllowedPath(cwd, allowedPaths, getRequiredString(args, "path"), path);
      await assertNoSymbolicLinkPath(fs, filePath);
      const imageMimeType = detectImageMimeType(filePath);
      if (imageMimeType !== undefined) {
        const content = await readFuseFile(fs, filePath, { noFollow: true, signal: ctx?.runtime?.signal });
        return {
          type: "image" as const,
          mimeType: imageMimeType,
          data: encodeImageBytes(content)
        };
      }

      const content = new TextDecoder("utf-8", { ignoreBOM: true }).decode(await readFuseFile(fs, filePath, { noFollow: true, signal: ctx?.runtime?.signal }));
      return sliceLines(
        content,
        getOptionalNonNegativeInteger(args, "offset") ?? 0,
        getOptionalNonNegativeInteger(args, "limit")
      );
      });
    }
  };

  const editFileTool = {
    name: "edit_file",
    description:
      "Edit or create files. 'str_replace' replaces exact text (old_str must be unique unless replace_all is true). 'create' writes a new file and fails if it exists. 'overwrite' replaces file contents, creating the file if missing.",
    policy: {
      read: false,
      edit: true
    },
    inputSchema: {
      type: "object",
      properties: {
        command: {
          type: "string",
          enum: ["str_replace", "create", "overwrite"],
          description: "Operation to perform."
        },
        path: {
          type: "string",
          description: "File path."
        },
        old_str: {
          type: "string",
          description:
            "Exact string to find and replace (str_replace only). Must match exactly once."
        },
        new_str: {
          type: "string",
          description: "Replacement string (str_replace only)."
        },
        replace_all: {
          type: "boolean",
          description: "Replace all matching occurrences instead of requiring exactly one match."
        },
        file_text: {
          type: "string",
          description: "Full file content (create and overwrite only)."
        }
      },
      required: ["command", "path"]
    },
    async call(args: unknown, ctx?: { runtime?: AgentRuntime }): Promise<string> {
      return withPluginFileSystem(ctx?.runtime, options.fs, async fs => {
      const { cwd, path, allowedPaths } = services(fs, ctx?.runtime);
      const command = getRequiredString(args, "command");
      const filePath = resolveAllowedPath(cwd, allowedPaths, getRequiredString(args, "path"), path);
      const displayedPath = formatDisplayPath(cwd, filePath, path);
      await assertNoSymbolicLinkPath(fs, filePath);

      if (command === "str_replace") {
        const oldStr = getRequiredString(args, "old_str", true);
        const newStr = getRequiredString(args, "new_str", true);
        const replaceAll = getOptionalBoolean(args, "replace_all") ?? false;
        const content = new TextDecoder("utf-8", { ignoreBOM: true }).decode(await readFuseFile(fs, filePath, { noFollow: true, signal: ctx?.runtime?.signal }));

        if (oldStr.length === 0) {
          throw new Error('Tool argument "old_str" must not be empty');
        }

        const count = countOccurrences(content, oldStr);

        if (count === 0) {
          throw new Error("old_str not found in file");
        }

        if (!replaceAll && count > 1) {
          throw new Error(`old_str appears ${count} times — must be unique`);
        }

        await writePluginFile(
          fs,
          filePath,
          replaceAll ? content.split(oldStr).join(newStr) : content.replace(oldStr, newStr), true
        );
        return `Edited file: ${displayedPath}`;
      }

      if (command === "create") {
        const fileText = getRequiredString(args, "file_text", true);

        await mkdirFusePath(fs, path.dirname(filePath), { recursive: true });
        await assertNoSymbolicLinkPath(fs, filePath);
        try {
          await writePluginFile(fs, filePath, fileText, false);
        } catch (error) {
          if (isAlreadyExistsError(error)) {
            throw new Error("File already exists — use str_replace to edit");
          }
          throw error;
        }
        return `Created file: ${displayedPath}`;
      }

      if (command === "overwrite") {
        const fileText = getRequiredString(args, "file_text", true);

        await mkdirFusePath(fs, path.dirname(filePath), { recursive: true });
        await assertNoSymbolicLinkPath(fs, filePath);
        await writePluginFile(fs, filePath, fileText, true);
        return `Overwrote file: ${displayedPath}`;
      }

      throw new Error(`Unknown edit_file command: ${command}`);
      });
    }
  };

  const listFilesTool = {
    name: "list_files",
    description: "List files in a directory.",
    policy: {
      read: true,
      edit: true
    },
    inputSchema: {
      type: "object",
      properties: {
        path: {
          type: "string",
          description: "Directory path to list. Defaults to current working directory."
        }
      }
    },
    async call(args: unknown, ctx?: { runtime?: AgentRuntime }): Promise<string> {
      return withPluginFileSystem(ctx?.runtime, options.fs, async fs => {
      const { cwd, path, allowedPaths } = services(fs, ctx?.runtime);
      const rawPath = getOptionalString(args, "path") ?? ".";
      const directoryPath = resolveAllowedPath(cwd, allowedPaths, rawPath, path);
      await assertNoSymbolicLinkPath(fs, directoryPath);
      const entries = (await readFuseDirectory(fs, directoryPath)).map(entry => new TextDecoder().decode(entry.name));
      const names = entries.sort((left, right) => left.localeCompare(right));

      if (names.length === 0) {
        return "(empty directory)";
      }

      return names.join("\n");
      });
    }
  };

  const grepTool = {
    name: "grep",
    description: "Search file contents with ripgrep.",
    policy: {
      read: true,
      edit: true
    },
    inputSchema: {
      type: "object",
      properties: {
        pattern: {
          type: "string",
          description: "Pattern to search for."
        },
        path: {
          type: "string",
          description:
            "Directory or file path to search. Defaults to the current working directory."
        },
        glob: {
          type: "string",
          description: "Optional glob filter passed to ripgrep."
        },
        output_mode: {
          type: "string",
          enum: ["files_with_matches", "content", "count"],
          description: "Whether to return matching files, matching content, or a total count."
        },
        line_numbers: {
          type: "boolean",
          description: "Include line numbers in content output."
        },
        ignore_case: {
          type: "boolean",
          description: "Case-insensitive search."
        }
      },
      required: ["pattern"]
    },
    async call(args: unknown, ctx: { signal: AbortSignal; runtime?: AgentRuntime }): Promise<string> {
      return withPluginFileSystem(ctx?.runtime, options.fs, async fs => {
      const { cwd, path, allowedPaths, searchContent } = services(fs, ctx?.runtime);
      const searchPath = resolveAllowedPath(
        cwd,
        allowedPaths,
        getOptionalString(args, "path") ?? ".",
        path
      );
      await assertNoSymbolicLinkPath(fs, searchPath);

      return searchContent({
        pattern: getRequiredString(args, "pattern"),
        path: searchPath,
        glob: getOptionalString(args, "glob"),
        outputMode: getOptionalGrepOutputMode(args, "output_mode") ?? "content",
        lineNumbers: getOptionalBoolean(args, "line_numbers") ?? false,
        ignoreCase: getOptionalBoolean(args, "ignore_case") ?? false,
        signal: ctx.signal
      });
      });
    }
  };

  const globTool = {
    name: "glob",
    description: "Find files by glob pattern, sorted by most recently modified first.",
    policy: {
      read: true,
      edit: true
    },
    inputSchema: {
      type: "object",
      properties: {
        pattern: {
          type: "string",
          description: "Fast-glob pattern to match."
        },
        path: {
          type: "string",
          description: "Directory to search from. Defaults to the current working directory."
        }
      },
      required: ["pattern"]
    },
    async call(args: unknown, ctx?: { runtime?: AgentRuntime }): Promise<string> {
      return withPluginFileSystem(ctx?.runtime, options.fs, async fs => {
      const { cwd, path, allowedPaths, globFiles } = services(fs, ctx?.runtime);
      const searchPath = resolveAllowedPath(
        cwd,
        allowedPaths,
        getOptionalString(args, "path") ?? ".",
        path
      );
      await assertNoSymbolicLinkPath(fs, searchPath);
      const matches = await globFiles({
        pattern: getRequiredString(args, "pattern"),
        cwd: searchPath
      });

      const resolvedMatches = await Promise.all(
        matches.map(async (match) => {
          const resolvedMatch = resolveAllowedPath(cwd, allowedPaths, match, path);
          await assertNoSymbolicLinkPath(fs, resolvedMatch);
          return resolvedMatch;
        })
      );
      const sortedMatches = await sortPathsByModifiedTime(resolvedMatches, fs);

      if (sortedMatches.length === 0) {
        return "(no matches)";
      }

      return sortedMatches.map((match) => formatDisplayPath(cwd, match, path)).join("\n");
      });
    }
  };

  return {
    name: "poe-agent-plugin-files",
    setup(api) { services(resolvePluginFileSystem(api.runtime, options.fs)!, api.runtime); },
    tools: [readFileTool, editFileTool, listFilesTool, grepTool, globTool]
  };
};

async function writePluginFile(fs: FuseFileSystem, filePath: string, content: string, replace: boolean): Promise<void> {
  const parent = await resolveFuseParent(fs, filePath);
  const name = new TextEncoder().encode(`.${new TextDecoder().decode(parent.name)}.${crypto.randomUUID()}.tmp`);
  let file: Awaited<ReturnType<typeof openFuseFile>> | undefined;
  let failure: { reason: unknown } | undefined;
  try {
    file = await openFuseFile(fs, new BytePath(name), { root: parent.ino, flag: "wx",
      ...((await fs.getattr(parent.ino)).treeCleanup === true ? { ownCleanup: true } : {}) });
    const bytes = new TextEncoder().encode(content);
    for (let offset = 0; offset < bytes.length;) {
      const chunk = bytes.subarray(offset, offset + 65536);
      const count = await fs.write!(file.ino, file.fh, BigInt(offset), chunk);
      if (!Number.isSafeInteger(count) || count <= 0 || count > chunk.length) throw new Error("Invalid plugin file write count");
      offset += count;
    }
    await fs.flush?.(file.ino, file.fh);
    await file.release();
    await fs.rename!(parent.ino, name, parent.ino, parent.name, { noReplace: !replace });
  } catch (reason) {
    failure = { reason };
    await file?.cleanup?.remove().catch(() => undefined);
  }
  {
    const cleanup = await Promise.allSettled([file?.release(), file?.cleanup?.close(), parent.forget()]);
    const rejected = cleanup.find(result => result.status === "rejected");
    if (rejected?.status === "rejected") failure ??= { reason: rejected.reason };
  }
  if (failure) throw failure.reason;
}

function isAlreadyExistsError(error: unknown): boolean {
  return hasOwnErrorCode(error, "EEXIST");
}

function countOccurrences(text: string, search: string): number {
  if (search.length === 0) {
    return 0;
  }

  let count = 0;
  let index = 0;

  while ((index = text.indexOf(search, index)) !== -1) {
    count += 1;
    index += search.length;
  }

  return count;
}

function getOptionalGrepOutputMode(args: unknown, key: string): GrepOutputMode | undefined {
  if (!isObjectRecord(args)) {
    throw new Error(
      `Tool argument "${key}" must be one of "files_with_matches", "content", or "count"`
    );
  }

  const value = args[key];
  if (value === undefined) {
    return undefined;
  }

  if (value === "files_with_matches" || value === "content" || value === "count") {
    return value;
  }

  throw new Error(
    `Tool argument "${key}" must be one of "files_with_matches", "content", or "count"`
  );
}

function formatDisplayPath(cwd: string, filePath: string, path = nativePath): string {
  return path.relative(cwd, filePath) || path.basename(filePath);
}

async function sortPathsByModifiedTime(
  matches: string[],
  fs: FuseFileSystem
): Promise<string[]> {
  const entries = await Promise.all(
    matches.map(async (match) => ({
      path: match,
      mtimeNs: (await statFusePath(fs, match)).mtimeNs ?? 0n
    }))
  );

  entries.sort((left, right) => {
    if (right.mtimeNs !== left.mtimeNs) {
      return right.mtimeNs > left.mtimeNs ? 1 : -1;
    }

    return left.path.localeCompare(right.path);
  });

  return entries.map((entry) => entry.path);
}

async function defaultSearchContent(
  options: SearchContentOptions,
  fs: FuseFileSystem
): Promise<string> {
  const targetStat = await statFusePath(fs, options.path);
  const searchCwd = targetStat.type === "directory" ? options.path : path.dirname(options.path);
  const searchTarget = targetStat.type === "directory" ? "." : path.basename(options.path);
  const args = ["--color", "never"];

  if (options.outputMode === "content") {
    args.push("--with-filename");
    if (options.lineNumbers) {
      args.push("-n");
    }
  } else if (options.outputMode === "files_with_matches") {
    args.push("--files-with-matches");
  } else {
    args.push("--count", "--no-filename");
  }

  if (options.ignoreCase) {
    args.push("-i");
  }

  if (options.glob !== undefined) {
    args.push("--glob", options.glob);
  }

  args.push(options.pattern, searchTarget);

  try {
    const result = await execFile("rg", args, {
      cwd: searchCwd,
      maxBuffer: 1024 * 1024,
      signal: options.signal
    });

    return formatGrepOutput(result.stdout, options.outputMode);
  } catch (error) {
    if (typeof error === "object" && error !== null && Reflect.get(error, "code") === 1) {
      return options.outputMode === "count" ? "0" : "(no matches)";
    }

    if (error instanceof Error) {
      const stderr = Reflect.get(error, "stderr");
      if (typeof stderr === "string" && stderr.trim().length > 0) {
        throw new Error(`grep failed: ${stderr.trim()}`);
      }

      throw new Error(`grep failed: ${error.message}`);
    }

    throw new Error(`grep failed: ${String(error)}`);
  }
}

function formatGrepOutput(stdout: string, outputMode: GrepOutputMode): string {
  const trimmed = stdout.trimEnd();

  if (trimmed.length === 0) {
    return outputMode === "count" ? "0" : "(no matches)";
  }

  if (outputMode !== "count") {
    return trimmed;
  }

  let count = 0;
  for (const line of trimmed.split("\n")) {
    const parsed = Number(line);
    if (Number.isNaN(parsed)) {
      return trimmed;
    }

    count += parsed;
  }

  return String(count);
}

async function defaultGlobFiles(options: GlobFilesOptions): Promise<string[]> {
  return fastGlob(options.pattern, {
    absolute: true,
    cwd: options.cwd,
    dot: true,
    onlyFiles: true,
    unique: true
  });
}

function sliceLines(content: string, offset: number, limit: number | undefined): string {
  if (offset === 0 && limit === undefined) {
    return content;
  }

  if (limit === 0) {
    return "";
  }

  let lineStart = 0;

  for (let currentLine = 0; currentLine < offset; currentLine += 1) {
    const nextNewline = content.indexOf("\n", lineStart);
    if (nextNewline === -1) {
      return "";
    }

    lineStart = nextNewline + 1;
  }

  if (limit === undefined) {
    return content.slice(lineStart);
  }

  let lineEnd = lineStart;

  for (let remaining = 0; remaining < limit; remaining += 1) {
    const nextNewline = content.indexOf("\n", lineEnd);
    if (nextNewline === -1) {
      return content.slice(lineStart);
    }

    lineEnd = nextNewline + 1;
  }

  return content.slice(lineStart, lineEnd);
}

function encodeImageBytes(bytes: Uint8Array): string {
  let binary = "";
  for (let offset = 0; offset < bytes.length; offset += 32768) {
    binary += String.fromCharCode(...bytes.subarray(offset, offset + 32768));
  }
  return btoa(binary);
}

function detectImageMimeType(filePath: string): string | undefined {
  const extension = path.extname(filePath).toLowerCase();

  if (extension === ".png") {
    return "image/png";
  }

  if (extension === ".jpg" || extension === ".jpeg") {
    return "image/jpeg";
  }

  if (extension === ".gif") {
    return "image/gif";
  }

  if (extension === ".webp") {
    return "image/webp";
  }

  if (extension === ".bmp") {
    return "image/bmp";
  }

  if (extension === ".svg") {
    return "image/svg+xml";
  }

  return undefined;
}

export default filesPlugin;

export const spec: PluginSpec<FilesPluginConfigOptions> = {
  name: "files",
  parseOptions(input) {
    const obj = toOptionsObject(input);
    rejectUnknownKeys(obj, ["cwd", "allowedPaths"]);
    const options: FilesPluginConfigOptions = {};
    const cwd = readOptionalString(obj, "cwd");
    if (cwd !== undefined) {
      options.cwd = cwd;
    }
    const allowedPaths = readOptionalStringArray(obj, "allowedPaths");
    if (allowedPaths !== undefined) {
      assertAllowedPathEntries(allowedPaths);
      options.allowedPaths = allowedPaths;
    }
    return options;
  },
  factory: options => filesPlugin(options),
};
