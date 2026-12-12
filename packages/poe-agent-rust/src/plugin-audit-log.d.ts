import type { FuseFileSystem } from "@poe-platform/safe-fs/contracts";
import type { AgentPlugin } from "./plugin-types.js";
declare const auditLog: (logPath: string, fs?: FuseFileSystem) => AgentPlugin;
export default auditLog;
