import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { readFuseFile, statFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { FsError, type FuseFileSystem } from "safe-bash-contracts";
import { createPathchkCommand } from "./index.js";

async function run(args: string[], fs: FuseFileSystem) {
  const output = { stdout: "", stderr: "" };
  const result = await createPathchkCommand().execute({
    command: "pathchk", args, cwd: "/", env: {}, fs,
    stdin: { async *[Symbol.asyncIterator]() {} },
    stdout: { async write(bytes) { output.stdout += new TextDecoder().decode(bytes); } },
    stderr: { async write(bytes) { output.stderr += new TextDecoder().decode(bytes); } },
    signal: new AbortController().signal,
  });
  return { ...result, ...output };
}

// FuseFileSystem leaves path limits optional and component limits to its provider.
// Model a provider admitting long names by mapping its one entry to memory storage.
// GNU 9.7 likewise accepts unlimited filesystem constraints and existing names.
for (const length of [255, 256, 4096]) {
  test(`pathchk accepts ${length}-byte existing and missing names on an unlimited filesystem`, async () => {
    const memory = createMemoryFuseFileSystem();
    const name = "/" + "x".repeat(length);
    const fs: FuseFileSystem = { ...memory,
      lookup(parent, bytes, options) {
        assert.equal(new TextDecoder().decode(bytes), name.slice(1));
        return memory.lookup(parent, new TextEncoder().encode("file"), options);
      },
    };
    const contents = new TextEncoder().encode("unchanged");
    try {
      assert.deepEqual(await run([name], fs), { exitCode: 0, stdout: "", stderr: "" });
      await assert.rejects(statFusePath(memory, "/file"), { code: "ENOENT" });
      await writeFuseFile(memory, "/file", contents);
      assert.deepEqual(await run(["-P", name], fs), { exitCode: 0, stdout: "", stderr: "" });
      assert.deepEqual(await readFuseFile(memory, "/file"), contents);
    } finally { await fs.destroy(); }
  });
}

test("pathchk honors configured byte limits including the final missing component", async () => {
  const fs = createMemoryFuseFileSystem({ maxPathBytes: 8 });
  try {
    assert.deepEqual(await run(["/1234567"], fs), { exitCode: 0, stdout: "", stderr: "" });
    assert.deepEqual(await run(["/12345678"], fs), {
      exitCode: 1, stdout: "", stderr: "pathchk: '/12345678': File name too long\n",
    });
    assert.deepEqual(await run(["/éééé"], fs), {
      exitCode: 1, stdout: "", stderr: "pathchk: '/'$'\\303\\251\\303\\251\\303\\251\\303\\251': File name too long\n",
    });
    assert.deepEqual(await run(["-p", "/12345678"], fs), { exitCode: 0, stdout: "", stderr: "" });
  } finally { await fs.destroy(); }
});

test("pathchk reports the provider's final component limit", async () => {
  const fs = createMemoryFuseFileSystem();
  const limited = { ...fs,
    async statChild(_parent: Parameters<FuseFileSystem["lookup"]>[0], name: Uint8Array): Promise<never> {
      throw new FsError(name.length > 3 ? "ENAMETOOLONG" : "ENOENT");
    },
  };
  try {
    assert.deepEqual(await run(["/abc"], limited), { exitCode: 0, stdout: "", stderr: "" });
    assert.deepEqual(await run(["/abcd"], limited), {
      exitCode: 1, stdout: "", stderr: "pathchk: '/abcd': File name too long\n",
    });
  } finally { await fs.destroy(); }
});

test("pathchk keeps POSIX length checks independent of filesystem limits", async () => {
  const fs = createMemoryFuseFileSystem();
  try {
    assert.deepEqual(await run(["-p", "x".repeat(14)], fs), { exitCode: 0, stdout: "", stderr: "" });
    assert.deepEqual(await run(["-p", "x".repeat(15)], fs), {
      exitCode: 1, stdout: "", stderr: "pathchk: limit 14 exceeded by length 15 of file name component 'xxxxxxxxxxxxxxx'\n",
    });
    const name = "x/".repeat(128);
    assert.deepEqual(await run(["-p", name], fs), {
      exitCode: 1, stdout: "", stderr: `pathchk: limit 255 exceeded by length 256 of file name '${name}'\n`,
    });
    assert.deepEqual(await run(["-P", "/" + "x".repeat(15)], fs), { exitCode: 0, stdout: "", stderr: "" });
  } finally { await fs.destroy(); }
});
