import childProcess from "node:child_process";
import { createRequire, syncBuiltinESMExports } from "node:module";
import { parentPort, workerData } from "node:worker_threads";
import { register } from "tsx/esm/api";

const pause = phase => {
  if (phase !== workerData.phase) return;
  parentPort.postMessage({ phase });
  // Termination must release native resources even when JS cannot run finally.
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0);
};
const spawn = childProcess.spawn;
childProcess.spawn = function (command, args, options) {
  if (!args?.includes("--safe-fs-mount-owner")) return spawn.call(this, command, args, options);
  const child = spawn.call(this, command, workerData.delayed
    ? ["--import", new URL("./kernel-owner-delay.mjs", import.meta.url).href, ...args] : args, options);
  parentPort.postMessage({ owner: child.pid });
  pause("spawn");
  return child;
};
syncBuiltinESMExports();
register();
const require = createRequire(import.meta.url);
const libc = process.report.getReport().header.glibcVersionRuntime ? "glibc" : "musl";
const filename = require.resolve(`../../../dist/native/fs-seek/linux-${process.arch}-${libc}.node`);
const native = require(filename);
// Native exports are readonly. Replace only this Worker's cached exports before
// the normal loader reads them, retaining all real native operations.
const binding = Object.fromEntries(Object.getOwnPropertyNames(native).map(name => [name, native[name]]));
require.cache[filename].exports = binding;
for (const [name, before, after] of [
  ["socketPair", undefined, "sockets"],
  ["receiveDescriptor", "handoff", "descriptor"],
]) {
  const operation = binding[name];
  binding[name] = (...args) => {
    pause(before);
    const result = operation(...args);
    pause(after);
    return result;
  };
}
const { createMemoryFuseFileSystem } = await import("../../../src/fs/memory/index.ts");
const { mountFuseFileSystem } = await import("../../../src/node/fuse.ts");
await mountFuseFileSystem(createMemoryFuseFileSystem(), workerData.directory);
parentPort.postMessage({ phase: "ready" });
