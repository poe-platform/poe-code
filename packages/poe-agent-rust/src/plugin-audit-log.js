import { native } from "./native.js";
import { resolvePluginFileSystem, withPluginFileSystem } from "@poe-code/poe-agent";
import { writeFuseFile } from "@poe-platform/safe-fs/runtime-core";
import { assertNoSymbolicLinkPath } from "./plugin-args.js";
const auditLog = (logPath, supplied) => ({
    name: "audit-log",
    setup(api) { resolvePluginFileSystem(api.runtime, supplied); },
    hooks: {
        async postToolUse(ctx, runtime) {
            return withPluginFileSystem(runtime, supplied, async (fs) => {
                await assertNoSymbolicLinkPath(fs, logPath);
                await writeFuseFile(fs, logPath, new TextEncoder().encode(`${JSON.stringify(native.mapAgentAuditRecord(new Date().toISOString(), ctx, false))}\n`), { flag: "a", noFollow: true, signal: runtime?.signal }).catch(error => {
                    if (runtime?.customFs)
                        throw error;
                });
            });
        },
        async postCompaction(ctx, runtime) {
            return withPluginFileSystem(runtime, supplied, async (fs) => {
                await assertNoSymbolicLinkPath(fs, logPath);
                await writeFuseFile(fs, logPath, new TextEncoder().encode(`${JSON.stringify(native.mapAgentAuditRecord(new Date().toISOString(), ctx, true))}\n`), { flag: "a", noFollow: true, signal: runtime?.signal });
            });
        },
    },
});
export default auditLog;
