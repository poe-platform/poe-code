import { writeFuseFile, mkdirFusePath, setattrFusePath } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { createCmpCommand } from "./index.js";
import { toByteSource } from "safe-bash-contracts";

for (const same of [false, true]) test(`cmp compares retained FUSE operands and releases both handles: equal=${same}`, async () => {
  const backing = createMemoryFuseFileSystem();
  await writeFuseFile(backing, "/left", Uint8Array.of(1, 2));
  await writeFuseFile(backing, "/right", Uint8Array.of(1, same ? 2 : 3));
  const core = backing;
  let opens = 0, releases = 0;
  const fs = { ...core,
    async open(...args: Parameters<typeof core.open>) { opens++; return core.open(...args); },
    async release(...args: Parameters<typeof core.release>) { releases++; return core.release(...args); },
  };
  let stderr = "";
  const result = await createCmpCommand().execute({ command: "cmp", args: ["-s", "/left", "/right"], cwd: "/", env: {}, fs,
    stdin: toByteSource(""), signal: new AbortController().signal,
    stdout: { async write() {} }, stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
  });
  assert.equal(result.exitCode, same ? 0 : 1, stderr);
  assert.equal(opens, 2);
  assert.equal(releases, 2);
  await core.destroy();
});

for (const readable of [false, true]) test(`cmp directory identity retains lookup ownership and checks read permission: readable=${readable}`, async () => {
  const memory = createMemoryFuseFileSystem();
  await mkdirFusePath(memory, "/directory");
  if (!readable) await setattrFusePath(memory, "/directory", { mode: 0 });
  const core = memory;
  let references = 0;
  const fs = { ...core,
    async lookup(...args: Parameters<typeof core.lookup>) { const entry = await core.lookup(...args); references++; return entry; },
    async forget(...args: Parameters<typeof core.forget>) { references -= args[1]; return core.forget(...args); },
    async open(): Promise<never> { assert.fail("directory identity must not open a file handle"); },
    async read(): Promise<never> { assert.fail("directory identity must not read content"); },
  };
  try {
    for (const args of [["/directory", "/directory"], ["/directory", "/./directory"], ["-n0", "/directory", "/directory"]]) {
      const result = await createCmpCommand().execute({ command: "cmp", args, cwd: "/", env: {}, fs,
        stdin: toByteSource(""), signal: new AbortController().signal,
        stdout: { async write() { assert.fail("directory identity has no stdout"); } }, stderr: { async write() {} },
      });
      assert.equal(result.exitCode, readable ? 0 : 2);
      assert.equal(references, 0);
    }
  } finally { await core.destroy(); }
});
