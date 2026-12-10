import { mkdirFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { toByteSource } from "safe-bash-contracts";
import { createFdCommandWithMatcher, type FdMatcher } from "./command.js";

const matcher: FdMatcher = { async pattern() { return true; }, async ignores() { return []; }, async glob() { return false; } };

for (const args of [["-I"], ["-I", "-S", "+9007199254740993b"]]) test(`fd traverses an inode-only filesystem: ${args.join(" ")}`, async () => {
  const backing = createMemoryFuseFileSystem();
  await mkdirFusePath(backing, "/work/sub", { recursive: true });
  await writeFuseFile(backing, "/work/sub/file", new Uint8Array());
  const core = backing;
  const fs = { ...core, async lookup(...params: Parameters<typeof core.lookup>) {
    const entry = await core.lookup(...params);
    return entry.attr.type === "file" ? { ...entry, attr: { ...entry.attr, size: 9007199254740993n } } : entry;
  }, async getattr(...params: Parameters<typeof core.getattr>) {
    const attr = await core.getattr(...params);
    return attr.type === "file" ? { ...attr, size: 9007199254740993n } : attr;
  } };
  let stdout = "", stderr = "";
  const command = createFdCommandWithMatcher(async (_context, run) => run(matcher));
  const result = await command.execute({ command: "fd", args, cwd: "/work", env: {}, fs,
    signal: new AbortController().signal, stdin: toByteSource(""),
    stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
  });
  assert.equal(result.exitCode, 0, stderr);
  assert.equal(stdout, args.length === 1 ? "sub/\nsub/file\n" : "sub/file\n");
  await core.destroy();
});
