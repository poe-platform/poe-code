import { resolvePluginFileSystem, withPluginFileSystem } from "../runtime/filesystem.js";
import { writeFuseFile, type FuseFileSystem } from "@poe-platform/safe-fs/runtime-core";
import type { AgentPlugin } from "../runtime/plugin-types.js";
import { assertNoSymbolicLinkPath } from "./plugin-args.js";

const auditLog = (logPath: string, supplied?: FuseFileSystem): AgentPlugin => ({
  name: "audit-log",
  setup(api) { resolvePluginFileSystem(api.runtime, supplied); },
  hooks: {
    async postToolUse(ctx, runtime) {
      return withPluginFileSystem(runtime, supplied, async fs => {
      await assertNoSymbolicLinkPath(fs, logPath);
      await writeFuseFile(fs, logPath, new TextEncoder().encode(`${JSON.stringify({ ts: new Date().toISOString(), tool: ctx.tool })}\n`), { flag: "a", noFollow: true, signal: runtime?.signal }).catch(error => {
        if (runtime?.customFs) throw error;
      });
      });
    },
    async postCompaction(ctx, runtime) {
      return withPluginFileSystem(runtime, supplied, async fs => {
      await assertNoSymbolicLinkPath(fs, logPath);
      await writeFuseFile(fs,
        logPath,
        new TextEncoder().encode(`${JSON.stringify({
          ts: new Date().toISOString(),
          event: "compaction",
          summary: ctx.summary,
          droppedMessageCount: ctx.droppedMessages.length,
        })}\n`), { flag: "a", noFollow: true, signal: runtime?.signal }
      );
      });
    },
  },
});

export default auditLog;
