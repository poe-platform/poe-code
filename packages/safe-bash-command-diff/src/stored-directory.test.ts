import type { FuseFileHandle } from "@poe-code/safe-fs";
import assert from "node:assert/strict";
import test from "node:test";
import { toByteSource, type CommandContext } from "safe-bash-contracts";
import { Budget } from "safe-bash-diff-engine/shared";
import { directoryMatches } from "./stored-directory.js";
import { filesystem, run } from "./helpers.test-support.js";

test("recursive diff consumes directory iterators without collecting listings", async t => {
  const fs = await filesystem({ "left/A": "old\n", "left/a": "old\n", "left/B": "old\n",
    "right/A": "new\n", "right/b": "new\n", "right/c": "new\n" });
  const core = fs.fuse!, readdir = core.readdir;
  t.mock.method(core, "readdir", async (...args: Parameters<typeof readdir>) => {
    assert.ok(args[3] > 0 && args[3] <= 256, "directory reads must be bounded pages");
    return readdir(...args);
  });
  const actual = await run("diff", ["-rq", "--ignore-file-name-case", "left", "right"], { fs: fs.fuse! });
  assert.equal(actual.exitCode, 1, actual.stderr);
  assert.equal(actual.stdout, "Files left/A and right/A differ\nOnly in left: a\nFiles left/B and right/b differ\nOnly in right: c\n");
});

test("small directory comparisons do not require spill capability", async () => {
  const fs = await filesystem({ "left/a": "old\n", "right/a": "new\n" });
  fs.fuse!.createAnonymous = async () => assert.fail("unexpected spill acquisition");
  const result = await run("diff", ["-rq", "left", "right"], { fs: fs.fuse! });
  assert.equal(result.exitCode, 1, result.stderr);
  assert.equal(result.stdout, "Files left/a and right/a differ\n");
});

test("spilling a compared working directory does not invalidate its own iterator", async () => {
  const fs = await filesystem();
  for (let index = 0; index < 1152; index++) await fs.writeFile(`/work/${String(index).padStart(4, "0")}-${"x".repeat(220)}`, new Uint8Array());
  const context: CommandContext = { fs: fs.fuse!, cwd: "/work", env: {}, command: "diff", args: [], signal: new AbortController().signal,
    stdin: toByteSource(""), stdout: { async write() {} }, stderr: { async write() {} } };
  let count = 0;
  for await (const match of directoryMatches(".", undefined, new Budget(context, {}), false, Infinity, async () => false)) {
    assert.equal(match.left?.slice(0, 4), String(1151 - count).padStart(4, "0")); count++;
  }
  assert.equal(count, 1152);
});

for (const failure of ["none", "write", "cancel"]) test(`directory records spill with bounded writes and cleanup: ${failure}`, async t => {
  const fs = await filesystem(), controller = new AbortController(), reason = new Error("directory storage failed");
  const context: CommandContext = { fs: fs.fuse!, cwd: "/work", env: {}, command: "diff", args: [], signal: controller.signal,
    stdin: toByteSource(""), stdout: { async write() {} }, stderr: { async write() {} } };
  let opened = 0, closed = 0, writes = 0, iterated = 0, retired = 0;
  const name = (index: number) => `entry-${String(index).padStart(5, "0")}-${"λ".repeat(128)}`;
  await fs.mkdir("/work/left"); await fs.mkdir("/work/right");
  const core = fs.fuse!, opendir = core.opendir, releasedir = core.releasedir;
  t.mock.method(core, "opendir", async (...args: Parameters<typeof opendir>) => { iterated++; return opendir(...args); });
  t.mock.method(core, "readdir", async (...args: Parameters<typeof core.readdir>) => {
    const [, , offset, maximum] = args;
    const count = Math.min(maximum, 768 - Number(offset));
    return { entries: Array.from({ length: Math.max(0, count) }, (_, index) => ({ name: new TextEncoder().encode(name(767 - Number(offset) - index)), type: "file" as const, nextOffset: offset + BigInt(index + 1) })), eof: Number(offset) + count >= 768 };
  });
  t.mock.method(core, "releasedir", async (...args: Parameters<typeof releasedir>) => { retired++; return releasedir(...args); });
  const anonymous = new Set<FuseFileHandle>();
  const create = core.createAnonymous!, write = core.write!, release = core.release;
  core.createAnonymous = async (...args: Parameters<typeof create>) => {
    const entry = await create(...args); opened++; anonymous.add(entry.fh); return entry;
  };
  core.write = async (...args: Parameters<typeof write>) => {
    assert.ok(args[3].length <= 16384); writes++;
    if (failure === "write") throw reason;
    if (failure === "cancel") controller.abort(reason);
    return write(...args);
  };
  t.mock.method(core, "release", async (...args: Parameters<typeof release>) => {
    if (anonymous.delete(args[1])) closed++;
    return release(...args);
  });
  const execute = async () => {
    let index = 767;
    for await (const match of directoryMatches("left", "right", new Budget(context, {}), false, Infinity, async () => false)) {
      assert.deepEqual(match, { left: name(index), right: name(index) }); index--;
    }
    assert.equal(index, -1);
  };
  if (failure === "none") await execute();
  else await assert.rejects(execute(), error => error === reason);
  assert.ok(writes > 0); assert.equal(opened, closed); assert.equal(iterated, retired);
  assert.deepEqual((await fs.readdir("/work")).map(entry => entry.name).sort(), ["left", "right"]);
});
