import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { mkdirFusePath, statFusePath, symlinkFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { toByteSource, type CommandContext } from "safe-bash-contracts";
import { createCpCommand } from "./index.js";

async function context(args: string[]): Promise<CommandContext> {
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, "/source/nested", { recursive: true });
  await writeFuseFile(fs, "/referent", new TextEncoder().encode("payload"));
  await symlinkFusePath(fs, "/referent", "/source/nested/link");
  return { command: "cp", args, fs, cwd: "/", env: {},
    stdin: toByteSource(""), stdout: { async write() {} }, stderr: { async write() {} },
    signal: new AbortController().signal };
}

for (const [options, mode] of [
  [["-Rl"], "L"],
  [["-rl"], "L"],
  [["--recursive", "--link"], "L"],
  [["-RlP"], "P"],
  [["-PRl"], "P"],
  [["-RlL"], "L"],
  [["-RlH"], "H"],
  [["-RlLH"], "H"],
  [["-RlHL"], "L"],
  [["-RlPL"], "L"],
  [["-RlLP"], "P"],
  [["-Rdl"], "P"],
  [["-RldL"], "L"],
  [["-al"], "P"],
  [["-la"], "P"],
  [["-alL"], "L"],
  [["-Lal"], "P"],
  [["-alH"], "H"],
  [["--recursive", "--no-dereference", "--link"], "P"],
] as const) {
  for (const nested of [false, true]) test(`cp ${options.join(" ")} resolves ${nested ? "nested" : "operand"} symlinks as ${mode}`, async t => {
    const invocation = await context([...options, nested ? "/source" : "/source/nested/link", "/copy"]);
    const fs = invocation.fs;
    const read = t.mock.method(fs, "read");
    const write = t.mock.fn(fs.write!);
    fs.write = write;
    try {
      assert.equal((await createCpCommand().execute(invocation)).exitCode, 0);
      const preserved = mode === "P" || mode === "H" && nested;
      const copied = await statFusePath(fs, nested ? "/copy/nested/link" : "/copy", { followFinal: false });
      const original = await statFusePath(fs, preserved ? "/source/nested/link" : "/referent", { followFinal: false });
      assert.equal(copied.type, preserved ? "symlink" : "file");
      assert.equal(copied.ino, original.ino);
      assert.equal(read.mock.callCount(), 0);
      assert.equal(write.mock.callCount(), 0);
    } finally { await fs.destroy(); }
  });
}

for (const outcome of ["success", "entries", "depth", "cancel", "dangling"] as const) {
  test(`recursive hard links release lookups after ${outcome}`, async t => {
    const invocation = await context(["-Rl", "/source", "/copy"]);
    const fs = invocation.fs;
    if (outcome === "dangling") await symlinkFusePath(fs, "/missing", "/source/nested/broken");
    const controller = new AbortController();
    const reason = new Error("cancel recursive hard links");
    const lookup = fs.lookup;
    const lookupCalls = t.mock.method(fs, "lookup", async (...args: Parameters<typeof lookup>) => {
      const entry = await lookup(...args);
      if (outcome === "cancel" && new TextDecoder().decode(args[1]) === "link") controller.abort(reason);
      return entry;
    });
    const mkdir = t.mock.fn(fs.mkdir!);
    fs.mkdir = mkdir;
    const link = t.mock.fn(fs.link!);
    fs.link = link;
    const forget = t.mock.method(fs, "forget");
    const read = t.mock.method(fs, "read");
    const write = t.mock.fn(fs.write!);
    fs.write = write;
    try {
      const command = createCpCommand({ limits: {
        ...outcome === "entries" ? { maxDirectoryEntries: 0 } : {},
        ...outcome === "depth" ? { maxRecursiveDirectoryDepth: 0 } : {},
      } });
      const result = command.execute({ ...invocation, signal: controller.signal });
      if (outcome === "cancel") await assert.rejects(async () => result, error => error === reason);
      else assert.equal((await result).exitCode, outcome === "success" ? 0 : 1);
      let acquired = 0;
      for (const method of [lookupCalls, mkdir, link]) {
        for (const call of method.mock.calls) {
          try { if (await call.result) acquired++; } catch { /* Failed lookups retain no reference. */ }
        }
      }
      assert.equal(forget.mock.calls.reduce((total, call) => total + call.arguments[1], 0), acquired);
      assert.equal(read.mock.callCount(), 0);
      assert.equal(write.mock.callCount(), 0);
    } finally { await fs.destroy(); }
  });
}
