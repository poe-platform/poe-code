import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { mkdirFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { toByteSource, type CommandContext } from "safe-bash-contracts";
import { createFindCommand } from "./index.js";

async function run(fs: CommandContext["fs"], args: string[]) {
  let stdout = "", stderr = "", live = 0;
  const result = await createFindCommand().execute({
    command: "find", args, cwd: "/", env: {}, fs, stdin: toByteSource(""),
    signal: new AbortController().signal,
    stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
    memoryBudget: { reserve(bytes) { live += bytes; return () => { live -= bytes; }; } },
  });
  assert.equal(live, 0, "all admitted memory is released");
  return { ...result, stdout, stderr };
}

// GNU findutils 4.9.0, Directories: -noleaf disables the directory link-count
// optimization. The virtual walker already visits children without that assumption.
for (const nlink of [0, 2, 99]) {
  test(`find -noleaf preserves traversal and filesystem calls with directory nlink=${nlink}`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    await mkdirFusePath(fs, "/tree/dir", { recursive: true });
    await writeFuseFile(fs, "/tree/a", new Uint8Array());
    await writeFuseFile(fs, "/tree/dir/b", new Uint8Array());
    const lookup = fs.lookup.bind(fs), getattr = fs.getattr.bind(fs);
    const calls = [
      t.mock.method(fs, "lookup", async (...args: Parameters<typeof lookup>) => {
        const entry = await lookup(...args);
        return entry.attr.type === "directory" ? { ...entry, attr: { ...entry.attr, nlink } } : entry;
      }),
      t.mock.method(fs, "getattr", async (...args: Parameters<typeof getattr>) => {
        const attr = await getattr(...args);
        return attr.type === "directory" ? { ...attr, nlink } : attr;
      }),
      t.mock.method(fs, "opendir"), t.mock.method(fs, "readdir"),
      t.mock.method(fs, "releasedir"), t.mock.method(fs, "forget"),
    ];
    const expected = { exitCode: 0, stdout: "/tree\n/tree/a\n/tree/dir\n/tree/dir/b\n", stderr: "" };
    assert.deepEqual(await run(fs, ["/tree"]), expected);
    const baseline = calls.map(call => call.mock.callCount());
    for (const call of calls) call.mock.resetCalls();
    assert.deepEqual(await run(fs, ["/tree", "-noleaf"]), expected);
    assert.deepEqual(calls.map(call => call.mock.callCount()), baseline, "no additional filesystem work");
  });
}

test("find -noleaf is true and retains implicit printing for a regular starting file", async t => {
  const fs = createMemoryFuseFileSystem();
  t.after(() => fs.destroy());
  await writeFuseFile(fs, "/a", new Uint8Array());
  assert.deepEqual(await run(fs, ["/a", "-noleaf"]), { exitCode: 0, stdout: "/a\n", stderr: "" });
  assert.deepEqual(await run(fs, ["/a", "!", "-noleaf"]), { exitCode: 0, stdout: "", stderr: "" });
});
