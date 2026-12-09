import { openSync, closeSync } from "node:fs";
import { register } from "tsx/esm/api";
register();
const { createMemoryFuseFileSystem } = await import("../../../src/fs/memory/index.ts");
const { writeFuseFile } = await import("../../../src/fs/fuse-runtime.ts");
const { mountFuseFileSystem } = await import("../../../src/node/fuse.ts");
const sentinel = process.argv[3] === undefined ? undefined : openSync(process.argv[3], "r");
const fs = createMemoryFuseFileSystem();
await writeFuseFile(fs, "/file", new TextEncoder().encode("data"));
const mount = await mountFuseFileSystem(fs, process.argv[2]);
process.send("ready");
process.on("message", async mode => {
  if (mode === "exit") process.exit(0);
  if (mode === "throw") setImmediate(() => { throw new Error("owned lifecycle test"); });
  if (mode === "normal") { await mount.destroy(); if (sentinel !== undefined) closeSync(sentinel); process.exit(0); }
  if (["SIGTERM", "SIGHUP", "SIGKILL"].includes(mode)) process.kill(process.pid, mode);
});
