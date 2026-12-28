import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem, createMountFuseFileSystem, mkdirFusePath, symlinkFusePath, writeFuseFile } from "@poe-code/safe-fs";
import { toByteSource, type CommandContext } from "safe-bash-contracts";
import { createLsCommand } from "./index.js";

async function list(args: string[], budgeted: boolean, overrides: Partial<CommandContext> = {}) {
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, "/work/b-dir", { recursive: true });
  await symlinkFusePath(fs, "/work", "/shortcut");
  await writeFuseFile(fs, "/work/a-file", new Uint8Array());
  for (const [name, target] of [["c-file-link", "a-file"], ["d-broken", "missing"], ["z2-link", "b-dir"], ["z10-link", "b-dir"]]) {
    await symlinkFusePath(fs, target!, `/work/${name}`);
  }
  let stdout = "", stderr = "", live = 0;
  try {
    const result = await createLsCommand().execute({
      command: "ls", args, fs, cwd: "/work", env: { LC_ALL: "C", TZ: "UTC" },
      stdin: toByteSource(""), signal: new AbortController().signal,
      stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
      ...(budgeted ? { memoryBudget: { reserve(bytes: number) { live += bytes; return () => { live -= bytes; }; } } } : {}),
      ...overrides,
    });
    return { ...result, stdout, stderr };
  } finally { assert.equal(live, 0, "all listing memory is released"); }
}

// Recorded GNU ls 9.4 and 9.12 behavior: referent type controls grouping,
// while the link's own metadata controls display. Reverse stays within groups.
const ordinary = ["a-file", "b-dir", "c-file-link", "d-broken", "z10-link", "z2-link"];
const grouped = ["b-dir", "z10-link", "z2-link", "a-file", "c-file-link", "d-broken"];
for (const budgeted of [false, true]) {
  for (const [args, expected] of [
    [[], grouped],
    [["-F"], ["b-dir/", "z10-link@", "z2-link@", "a-file", "c-file-link@", "d-broken@"]],
    [["-p"], ["b-dir/", "z10-link", "z2-link", "a-file", "c-file-link", "d-broken"]],
    [["--file-type"], ["b-dir/", "z10-link@", "z2-link@", "a-file", "c-file-link@", "d-broken@"]],
    [["-H"], grouped],
    [["-r"], ["z2-link", "z10-link", "b-dir", "d-broken", "c-file-link", "a-file"]],
    [["-v"], ["b-dir", "z2-link", "z10-link", "a-file", "c-file-link", "d-broken"]],
    [["-vr"], ["z10-link", "z2-link", "b-dir", "d-broken", "c-file-link", "a-file"]],
  ] satisfies [string[], string[]][]) {
    test(`ls groups directory links with ${args.join(" ")} (memory budget: ${budgeted})`, async () => {
      assert.deepEqual(await list(["-1", "--group-directories-first", ...args], budgeted), {
        exitCode: 0, stdout: expected.join("\n") + "\n", stderr: "",
      });
    });
  }

  test(`ls grouping retains long link metadata (memory budget: ${budgeted})`, async () => {
    const result = await list(["-n", "--time-style=+fixed", "--group-directories-first"], budgeted);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stderr, "");
    const lines = result.stdout.trimEnd().split("\n").slice(1);
    assert.deepEqual(lines.map(line => line.split(" fixed ")[1]), [
      "b-dir", "z10-link -> b-dir", "z2-link -> b-dir", "a-file", "c-file-link -> a-file", "d-broken -> missing",
    ]);
    assert.deepEqual(lines.map(line => line[0]), ["d", "l", "l", "-", "l", "l"]);
  });

  test(`ls grouping preserves directory operands and recursion (memory budget: ${budgeted})`, async () => {
    assert.deepEqual(await list(["-d", "--group-directories-first", ...ordinary], budgeted), {
      exitCode: 0, stdout: grouped.join("\n") + "\n", stderr: "",
    });
    assert.deepEqual(await list(["-R", "--group-directories-first"], budgeted), {
      exitCode: 0, stdout: ".:\n" + grouped.join("\n") + "\n\n./b-dir:\n", stderr: "",
    });
    assert.deepEqual(await list(["--group-directories-first", "/shortcut"], budgeted), {
      exitCode: 0, stdout: grouped.join("\n") + "\n", stderr: "",
    });
  });

  test(`ls keeps ungrouped and unsorted output unchanged (memory budget: ${budgeted})`, async () => {
    assert.deepEqual(await list([], budgeted), { exitCode: 0, stdout: ordinary.join("\n") + "\n", stderr: "" });
    for (const flag of ["-U", "--sort=none"]) {
      const expected = await list([flag], budgeted);
      assert.equal(expected.exitCode, 0, expected.stderr);
      for (const args of [[flag, "--group-directories-first"], ["--group-directories-first", flag]]) {
        assert.deepEqual(await list(args, budgeted), expected);
      }
    }
  });
}

test("ls grouping resolves link targets in the mounted filesystem view", async () => {
  const backing = createMemoryFuseFileSystem(), outer = createMemoryFuseFileSystem();
  await mkdirFusePath(backing, "/work/b-dir", { recursive: true });
  await mkdirFusePath(outer, "/outside");
  await writeFuseFile(backing, "/work/a-file", new Uint8Array());
  await symlinkFusePath(backing, "../work/b-dir", "/work/z-relative");
  await symlinkFusePath(backing, "/work/b-dir", "/work/z-absolute");
  await symlinkFusePath(backing, "/outside", "/work/c-escape");
  const fs = createMountFuseFileSystem([
    { path: "/", core: outer, readOnly: false },
    { path: "/mount", core: backing, readOnly: false },
  ]);
  assert.deepEqual(await list(["--group-directories-first", "-bF"], true, { fs, cwd: "/mount/work" }), {
    exitCode: 0, stdout: "b-dir/\nz-absolute@\nz-relative@\na-file\nc-escape@\n", stderr: "",
  });
});

for (const termination of ["abort", "budget"] as const) test(`ls grouping preserves ${termination} during target resolution`, async () => {
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, "/work/b-dir", { recursive: true });
  await symlinkFusePath(fs, "b-dir", "/work/z-link");
  const controller = new AbortController(), reason = { termination };
  let inspected = false, writes = 0;
  const readlink = fs.readlink;
  fs.readlink = async (...args) => {
    inspected = true;
    if (termination === "abort") controller.abort(reason);
    return readlink(...args);
  };
  await assert.rejects(list(["--group-directories-first"], true, {
    fs, signal: controller.signal,
    checkBudget() { if (termination === "budget" && inspected) throw reason; },
    stdout: { async write() { writes++; } }, stderr: { async write() { writes++; } },
  }), error => error === reason);
  assert.equal(inspected, true);
  assert.equal(writes, 0);
});

test("ls ungrouped and unsorted listings do not resolve link targets", async () => {
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, "/work/b-dir", { recursive: true });
  await symlinkFusePath(fs, "b-dir", "/work/z-link");
  fs.readlink = async () => { throw new Error("unexpected target resolution"); };
  for (const args of [[], ["--group-directories-first", "-U"], ["--sort=none", "--group-directories-first"]]) {
    assert.deepEqual(await list(args, true, { fs }), { exitCode: 0, stdout: "b-dir\nz-link\n", stderr: "" });
  }
});
