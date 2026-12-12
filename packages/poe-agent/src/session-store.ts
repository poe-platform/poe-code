import type { FuseFileSystem } from "@poe-platform/safe-fs/contracts";
import { posixPath as path } from "@poe-platform/safe-fs/contracts";
import { mkdirFusePath, readFuseFile, writeFuseFile } from "@poe-platform/safe-fs/runtime-core";
import { openRealFuseFileSystem } from "#agent-platform";
import { hostEnvironment as os } from "#agent-platform";
import { assertSafeSessionId } from "./runtime/session/session-id.js";
import type { ChatMessage } from "./runtime/types.js";

export interface PersistedAgentSession {
  version: 1;
  threadId: string;
  model: string;
  cwd: string;
  createdAt: string;
  updatedAt: string;
  messages: ChatMessage[];
}

export interface AgentSessionStore {
  load(threadId: string): Promise<PersistedAgentSession | undefined>;
  save(session: PersistedAgentSession): Promise<void>;
}

export function createAgentSessionStore(
  options: {
    homeDir?: string;
    fs?: FuseFileSystem;
  } = {}
): AgentSessionStore {
  const sessionsDir = path.join(
    options.homeDir ?? (options.fs ? "/" : os.homedir()),
    ".poe-code",
    "sessions"
  );
  const withFileSystem = async <T>(operation: (fs: FuseFileSystem) => Promise<T>): Promise<T> => {
    const fs = options.fs ?? (await openRealFuseFileSystem("/"));
    let failed = false;
    try {
      return await operation(fs);
    } catch (error) {
      failed = true;
      throw error;
    } finally {
      if (!options.fs)
        await fs.destroy().catch((error) => {
          if (!failed) throw error;
        });
    }
  };

  return {
    async load(threadId: string): Promise<PersistedAgentSession | undefined> {
      assertSafeSessionId(threadId);
      return withFileSystem(async (fs) => {
        const filePath = path.join(sessionsDir, `${threadId}.json`);
        let serialized: string;
        try {
          serialized = new TextDecoder("utf-8", { ignoreBOM: true }).decode(
            await readFuseFile(fs, filePath)
          );
        } catch (error) {
          if (isMissingFileError(error)) {
            return undefined;
          }
          throw error;
        }

        let parsed: unknown;
        try {
          parsed = JSON.parse(serialized);
        } catch (error) {
          throw new Error(
            `Unable to parse poe-agent session at ${filePath}: ${toErrorMessage(error)}`
          );
        }

        if (!isPersistedAgentSession(parsed)) {
          const version = getVersion(parsed);
          if (version !== 1) {
            throw new Error(
              `Unsupported poe-agent session version ${String(version)} at ${filePath}.`
            );
          }
          throw new Error(`Invalid poe-agent session at ${filePath}.`);
        }

        return parsed;
      });
    },

    async save(session: PersistedAgentSession): Promise<void> {
      assertSafeSessionId(session.threadId);
      await withFileSystem(async (fs) => {
        await mkdirFusePath(fs, sessionsDir, { recursive: true });
        const filePath = path.join(sessionsDir, `${session.threadId}.json`);
        await writeFuseFile(
          fs,
          filePath,
          new TextEncoder().encode(`${JSON.stringify(session, null, 2)}\n`)
        );
      });
    }
  };
}

function isPersistedAgentSession(value: unknown): value is PersistedAgentSession {
  if (!value || typeof value !== "object") {
    return false;
  }
  const session = value as Record<string, unknown>;
  return (
    session.version === 1 &&
    typeof session.threadId === "string" &&
    typeof session.model === "string" &&
    typeof session.cwd === "string" &&
    typeof session.createdAt === "string" &&
    typeof session.updatedAt === "string" &&
    Array.isArray(session.messages) &&
    session.messages.every(isChatMessage)
  );
}

function isChatMessage(value: unknown): value is ChatMessage {
  if (!value || typeof value !== "object") {
    return false;
  }

  const message = value as Record<string, unknown>;
  if (!isChatRole(message.role)) {
    return false;
  }

  return typeof message.content === "string" || isToolResultPartArray(message.content);
}

function isChatRole(value: unknown): value is ChatMessage["role"] {
  switch (value) {
    case "system":
    case "user":
    case "assistant":
    case "tool":
      return true;
    default:
      return false;
  }
}

function isToolResultPartArray(value: unknown): boolean {
  return Array.isArray(value) && value.every(isToolResultPart);
}

function isToolResultPart(value: unknown): boolean {
  if (!value || typeof value !== "object") {
    return false;
  }

  const part = value as Record<string, unknown>;
  switch (part.type) {
    case "text":
      return typeof part.text === "string";
    case "image":
      return typeof part.mimeType === "string" && typeof part.data === "string";
    case "error":
      return (
        typeof part.code === "string" &&
        typeof part.message === "string" &&
        typeof part.retriable === "boolean"
      );
    default:
      return false;
  }
}

function getVersion(value: unknown): unknown {
  return value && typeof value === "object"
    ? (value as Record<string, unknown>).version
    : undefined;
}

function isMissingFileError(error: unknown): boolean {
  return error instanceof Error && "code" in error && error.code === "ENOENT";
}

function toErrorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
