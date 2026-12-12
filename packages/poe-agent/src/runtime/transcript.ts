import { nativePath } from "#agent-platform";
import type { SessionUpdate } from "@poe-code/poe-acp-client";
import { mkdirFusePath, writeFuseFile, statFusePath, type FuseFileSystem } from "@poe-platform/safe-fs/runtime-core";
import { hasOwnErrorCode } from "../error-codes.js";
import type { AcpEvent } from "./types.js";

export function mapAcpEventToSessionUpdates(event: AcpEvent): SessionUpdate[] {
  if (event.type === "message.delta") {
    if (event.content.length === 0) return [];
    return [{ sessionUpdate: "agent_message_chunk", content: { type: "text", text: event.content } }];
  }

  if (event.type === "tool.intent") {
    return [
      {
        sessionUpdate: "tool_call",
        toolCallId: event.intentId,
        title: event.tool,
        kind: "execute",
        status: "pending",
        rawInput: event.args,
      },
      {
        sessionUpdate: "tool_call_update",
        toolCallId: event.intentId,
        kind: "execute",
        status: "in_progress",
      },
    ];
  }

  if (event.type === "tool.result") {
    return [
      {
        sessionUpdate: "tool_call_update",
        toolCallId: event.intentId,
        kind: "execute",
        status: "completed",
        rawOutput: event.result,
      },
    ];
  }

  if (event.type === "tool.error") {
    return [
      {
        sessionUpdate: "tool_call_update",
        toolCallId: event.intentId,
        kind: "execute",
        status: "failed",
        rawOutput: event.error,
      },
    ];
  }

  if (event.type === "usage") {
    const { inputTokens, outputTokens, cachedTokens, cacheCreationTokens } = event.usage;
    const nonCachedInput = Math.max(0, inputTokens - cachedTokens);
    return [
      {
        sessionUpdate: "usage_update",
        used: nonCachedInput,
        size: inputTokens,
        _meta: { inputTokens, outputTokens, cachedTokens, cacheCreationTokens },
      },
    ];
  }

  return [];
}

export interface TranscriptWriter {
  write(event: AcpEvent): Promise<void>;
  close(): Promise<void>;
  readonly filePath: string;
}

export interface CreateTranscriptWriterOptions {
  paths?: typeof import("node:path");
  logPath?: string;
  logDir?: string;
  logFileName?: string;
  fs: FuseFileSystem;
  pathJoin?: (...parts: string[]) => string;
}

export function createTranscriptWriter(
  options: CreateTranscriptWriterOptions,
): TranscriptWriter {
  const path = options.paths ?? nativePath;
  const join = options.pathJoin ?? path.join;
  const filePath = resolveTranscriptFilePath(options, join);
  let dirEnsured: Promise<void> | undefined;
  const logDir = path.dirname(filePath);

  const ensureDir = (): Promise<void> => {
    if (!dirEnsured) {
      dirEnsured = mkdirFusePath(options.fs, logDir, { recursive: true }).then(() => undefined);
    }
    return dirEnsured;
  };

  return {
    filePath,
    async write(event: AcpEvent): Promise<void> {
      const updates = mapAcpEventToSessionUpdates(event);
      if (updates.length === 0) return;

      await ensureNoSymbolicLinkPath(options.fs, filePath, path);
      await ensureDir();
      await ensureNoSymbolicLinkPath(options.fs, filePath, path);
      const payload = updates.map(update => `${JSON.stringify(update)}\n`).join("");
      await writeFuseFile(options.fs, filePath, new TextEncoder().encode(payload), { flag: "a", noFollow: true });
    },
    async close(): Promise<void> {
      // Each write releases its native file handle.
    },
  };
}

async function ensureNoSymbolicLinkPath(fs: FuseFileSystem, filePath: string, path: typeof import("node:path")): Promise<void> {
  const absolutePath = path.resolve(filePath);
  const root = path.sep === "/" ? "/" : path.parse(absolutePath).root;
  let inspectedPath = root;

  for (const segment of absolutePath.slice(root.length).split(path.sep).filter(Boolean)) {
    inspectedPath = path.join(inspectedPath, segment);
    try {
      if ((await statFusePath(fs, inspectedPath, { followFinal: false })).type === "symlink") {
        throw new Error(`Transcript log path may not contain symbolic links: ${filePath}`);
      }
    } catch (error) {
      if (hasOwnErrorCode(error, "ENOENT")) {
        return;
      }
      throw error;
    }
  }
}

function resolveTranscriptFilePath(
  options: CreateTranscriptWriterOptions,
  join: (...parts: string[]) => string,
): string {
  if (options.logPath) {
    return options.logPath;
  }

  if (options.logDir && options.logFileName) {
    return join(options.logDir, options.logFileName);
  }

  throw new Error("createTranscriptWriter requires logPath or logDir + logFileName.");
}
