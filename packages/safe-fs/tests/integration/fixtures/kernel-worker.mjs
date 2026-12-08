import { register } from "tsx/esm/api";
import { parentPort, workerData } from "node:worker_threads";
register();
const { MemoryFileSystem } = await import("../../../src/fs/memory/index.ts");
const { mountFuseFileSystem } = await import("../../../src/node/fuse.ts");
const fs = new MemoryFileSystem();
await fs.writeFile("/file", new TextEncoder().encode("worker"));
await mountFuseFileSystem(fs.fuse, workerData.directory);
parentPort.postMessage("ready");
