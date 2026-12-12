import type { FuseFileSystem } from "@poe-platform/safe-fs/contracts";
import type { AcpEvent } from "./types.js";
import type { SessionUpdate } from "./acp-types.js";
export declare function mapAcpEventToSessionUpdates(event: AcpEvent): SessionUpdate[];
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
export declare function createTranscriptWriter(options: CreateTranscriptWriterOptions): TranscriptWriter;
