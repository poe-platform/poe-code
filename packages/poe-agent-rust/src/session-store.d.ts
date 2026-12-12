import type { FuseFileSystem } from "@poe-platform/safe-fs/contracts";
import type { ChatMessage } from "./types.js";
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
export declare function createAgentSessionStore(options?: {
  homeDir?: string;
  fs?: FuseFileSystem;
}): AgentSessionStore;
