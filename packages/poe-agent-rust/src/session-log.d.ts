import type { FuseFileSystem } from "@poe-code/safe-fs/contracts";
import type { SessionEntry } from "./entry-types.js";
export interface SessionStore {
  readonly sessionId: string;
  append(entry: SessionEntry): Promise<void>;
  list(): Promise<SessionEntry[]>;
  dispose(): Promise<void>;
}
export declare function createMemorySessionStore(sessionId: string): SessionStore;
export declare function createJsonlSessionStore(
  sessionId: string,
  directory: string,
  options?: {
    fs?: FuseFileSystem;
  }
): Promise<SessionStore>;
