import assert from "node:assert/strict";
import test from "node:test";
import { MemoryFileSystem } from "@poe-code/safe-fs/core";
import { createCmpCommand } from "./index.js";
import { toByteSource } from "safe-bash-contracts";

for (const same of [false, true]) test(`cmp compares retained FUSE operands and releases both handles: equal=${same}`, async () => {
  const backing = new MemoryFileSystem();
  await backing.writeFile("/left", Uint8Array.of(1, 2));
  await backing.writeFile("/right", Uint8Array.of(1, same ? 2 : 3));
  const core = backing.fuse!;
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
