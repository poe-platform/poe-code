import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { mkdirFusePath, setattrFusePath, symlinkFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { toByteSource, type CommandContext, type FuseStat } from "safe-bash-contracts";
import { compileFindFormat, FindFormatBudget } from "./find-format.js";
import { createFindCommand } from "./index.js";

function fixture() {
  let stdout = "", stderr = "", live = 0;
  const controller = new AbortController();
  const context: CommandContext = {
    command: "find", args: [], cwd: "/", env: {}, fs: createMemoryFuseFileSystem(),
    stdin: toByteSource(""), signal: controller.signal,
    stdout: { async write(bytes) {
      assert.ok(bytes.length <= 4096);
      stdout += new TextDecoder().decode(bytes);
    } },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
    memoryBudget: { reserve(bytes) {
      live += bytes;
      assert.ok(live < 64 * 1024);
      return () => { live -= bytes; };
    } },
  };
  return { context, controller, get stdout() { return stdout; }, get stderr() { return stderr; }, get live() { return live; } };
}

// GNU findutils 4.9.0 Ownership Directives: m is octal, M is ls-style mode.
const modes: readonly (readonly [FuseStat["type"], number | undefined, string])[] = [
  ["file", 0o100640, "640 -rw-r-----"],
  ["directory", 0o40755, "755 drwxr-xr-x"],
  ["symlink", 0o120777, "777 lrwxrwxrwx"],
  ["file", 0o4755, "4755 -rwsr-xr-x"],
  ["file", 0o2640, "2640 -rw-r-S---"],
  ["directory", 0o1777, "1777 drwxrwxrwt"],
  ["file", 0o7000, "7000 ---S--S--T"],
  ["file", 0o7111, "7111 ---s--s--t"],
  ["file", 0, "0 ----------"],
  ["file", undefined, "0 ----------"],
  ["directory", undefined, "0 d---------"],
  ["character", 0o20600, "600 crw-------"],
  ["file", 0o60640, "640 brw-r-----"],
  ["fifo", 0o10600, "600 prw-------"],
  ["socket", 0o140600, "600 srw-------"],
];

for (const [type, mode, expected] of modes) {
  test(`printf modes: ${type} ${mode?.toString(8) ?? "missing"}`, async () => {
    const run = fixture();
    {
      using budget = new FindFormatBudget(run.context);
      const render = await compileFindFormat("%m %M", budget);
      assert.equal(render.needsStat, true);
      await render({ display: "/a", root: "/a", relative: "", depth: 0,
        stat: { type, size: 0n, ...(mode === undefined ? {} : { mode }) } });
    }
    assert.equal(run.stdout, expected);
    assert.equal(run.live, 0);
  });
}

for (const [mode, expected] of [[0o640, "0640"], [0, "0"], [0o4755, "04755"]] as const) {
  test(`printf alternate octal mode ${mode.toString(8)}`, async () => {
    const run = fixture();
    using budget = new FindFormatBudget(run.context);
    const render = await compileFindFormat("%#m", budget);
    await render({ display: "/a", root: "/a", relative: "", depth: 0, stat: { type: "file", size: 0n, mode } });
    assert.equal(run.stdout, expected);
  });
}

test("find mode directives fetch metadata and respect symlink following", async () => {
  const run = fixture();
  await writeFuseFile(run.context.fs, "/a", new Uint8Array());
  await setattrFusePath(run.context.fs, "/a", { mode: 0o640 });
  await symlinkFusePath(run.context.fs, "a", "/link");
  for (const [follow, path, expected] of [
    ["-P", "/a", "640 -rw-r-----"],
    ["-P", "/link", "777 lrwxrwxrwx"],
    ["-L", "/link", "640 -rw-r-----"],
  ] as const) {
    const before = run.stdout.length;
    const result = await createFindCommand().execute({ ...run.context, args: [follow, path, "-printf", "%m %M"] });
    assert.equal(result.exitCode, 0, run.stderr);
    assert.equal(run.stdout.slice(before), expected);
    assert.equal(run.stderr, "");
    assert.equal(run.live, 0);
  }
});

for (const outcome of ["success", "sink failure", "cancellation"] as const) {
  test(`mode output releases memory after ${outcome}`, async () => {
    const run = fixture();
    const reason = new Error(outcome);
    const render = async () => {
      using budget = new FindFormatBudget({ ...run.context, stdout: { async write(bytes) {
        await run.context.stdout.write(bytes);
        if (outcome === "sink failure") throw reason;
        if (outcome === "cancellation") run.controller.abort(reason);
      } } });
      const format = await compileFindFormat("%m%M".repeat(100), budget);
      for (let index = 0; index < 8; index++) {
        await format({ display: "/a", root: "/a", relative: "", depth: 0, stat: { type: "file", size: 0n, mode: 0o640 } });
      }
    };
    if (outcome === "success") {
      await render();
      assert.equal(run.stdout, "640-rw-r-----".repeat(800));
    } else await assert.rejects(render, error => error === reason);
    assert.equal(run.live, 0);
  });
}

for (const [format, expected, metadata] of [
  ["%p", "/dir/a", false],
  ["%p\\c%m%M", "/dir/a", false],
  ["%m", "640", true],
  ["%M", "-rw-r-----", true],
] as const) {
  test(`find fetches child modes only for reachable mode directives: ${format}`, async t => {
    const run = fixture();
    const fs = run.context.fs;
    await mkdirFusePath(fs, "/dir");
    await writeFuseFile(fs, "/dir/a", new Uint8Array());
    await setattrFusePath(fs, "/dir/a", { mode: 0o640 });
    const lookup = t.mock.method(fs, "lookup");
    const result = await createFindCommand().execute({ ...run.context,
      args: ["/dir", "-mindepth", "1", "-maxdepth", "1", "-printf", format] });
    assert.equal(result.exitCode, 0, run.stderr);
    assert.equal(run.stdout, expected);
    assert.equal(lookup.mock.calls.filter(call => new TextDecoder().decode(call.arguments[1]) === "a").length, metadata ? 1 : 0);
    assert.equal(run.live, 0);
  });
}

for (const [mode, format, expected] of [
  [0o640, "%#06m|%.6m|%-6m|%12M|%.4M", "000640|000640|640   |  -rw-r-----|-rw-"],
  [0, "%.0m|%#.0m|%#4.0m", "|0|   0"],
  [0o640, "%+m|% m|%#.5m", "640|640|00640"],
] as const) {
  test(`printf numeric mode flags: ${format}`, async () => {
    const run = fixture();
    using budget = new FindFormatBudget(run.context);
    const render = await compileFindFormat(format, budget);
    await render({ display: "/a", root: "/a", relative: "", depth: 0, stat: { type: "file", size: 0n, mode } });
    assert.equal(run.stdout, expected);
  });
}
