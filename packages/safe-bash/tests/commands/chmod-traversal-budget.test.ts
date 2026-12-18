import assert from "node:assert/strict";
import test from "node:test";
import { mkdirFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createCommandArguments, FsError, toByteSource } from "safe-bash-contracts";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { createChmodCommand } from "../../src/commands/chmod/index.js";

test("bundled chmod stops failed child lookups at the traversal budget", async () => {
  const owner = createMemoryFuseFileSystem();
  await mkdirFusePath(owner, "/tree", { mode: 0o755 });
  for (const name of ["a", "b", "c"]) await writeFuseFile(owner, `/tree/${name}`, new Uint8Array());
  const lookups: string[] = [];
  let pages = 0;
  const fs = new Proxy(owner, { get(target, key) {
    if (key === "lookup") return async (...args: Parameters<typeof owner.lookup>) => {
      const name = new TextDecoder().decode(args[1]);
      if (name !== "tree") {
        lookups.push(name);
        throw new FsError("EACCES", { syscall: "lookup", path: name });
      }
      return owner.lookup(...args);
    };
    if (key === "readdir") return async (...args: Parameters<typeof owner.readdir>) => {
      pages++;
      return owner.readdir(args[0], args[1], args[2], 1, args[4]);
    };
    const value = Reflect.get(target, key, target);
    return typeof value === "function" ? value.bind(target) : value;
  } });
  const values = createCommandArguments(["-R", "755", "/tree"]);
  let stderr = "";
  const result = await createChmodCommand({ limits: { maxEntries: 2 } }).execute({
    command: "chmod", args: values.args, argumentValues: values, cwd: "/", env: {}, fs,
    stdin: toByteSource(""), signal: new AbortController().signal,
    stdout: { async write() { assert.fail("chmod without -v or -c must be silent"); } },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
  });
  assert.equal(result.exitCode, 1);
  assert.ok(stderr.includes("EACCES"), stderr);
  assert.ok(stderr.includes("EFBIG"), stderr);
  assert.deepEqual(lookups, ["a"]);
  assert.equal(pages, 2);
});
