import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { mkdirFusePath, resolveFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createCommandArguments, toByteSource, type CommandContext } from "safe-bash-contracts";
import { createDfCommand, type DfCommandsOptions } from "./index.js";

async function run(fs: CommandContext["fs"], maxVisitedEntries: number, args = ["--output=source,iused"], mounts?: DfCommandsOptions["mounts"]) {
  let stdout = "", stderr = "";
  const result = await createDfCommand({ mounts, limits: { maxVisitedEntries } }).execute({
    command: "df", args: createCommandArguments(args).args,
    cwd: "/", env: { LC_ALL: "C" }, fs, stdin: toByteSource(""), signal: new AbortController().signal,
    stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
  });
  return { ...result, stdout, stderr };
}

const configuredMounts = [{ source: "custom", fstype: "vfs", target: "/", totalBytes: 8192,
  usedBytes: 1024, totalInodes: 10, usedInodes: 2 }];

for (const files of [0, 1000]) {
  test(`df skips usage enumeration for static columns with ${files} unrelated files`, async (t) => {
    const base = createMemoryFuseFileSystem();
    try {
      await mkdirFusePath(base, "/tmp");
      for (let index = 0; index < files; index++) await writeFuseFile(base, `/file${index}`, new Uint8Array(1));
      for (const [args, defaultOutput, configuredOutput] of [
        [["--output=source", "/"], "Filesystem\nsandbox-vfs\n", "Filesystem\ncustom\n"],
        [["--output=fstype", "/"], "Type\nvfs\n", "Type\nvfs\n"],
        [["--output=size", "/"], "1K-blocks\n  1048576\n", "1K-blocks\n        8\n"],
        [["--output=itotal", "/"], " Inodes\n1048576\n", "Inodes\n    10\n"],
        [["--output=file,target", "/"], "File Mounted on\n/    /\n", "File Mounted on\n/    /\n"],
        [["--total", "--output=size"], "1K-blocks\n  1048576\n   262144\n  1310720\n", "1K-blocks\n        8\n        8\n"],
      ] as const) {
        for (const mounts of [undefined, configuredMounts]) {
          await t.test(`${args.join(" ")} (${mounts ? "configured" : "default"} mounts)`, async () => {
            const observed = paged(base);
            for (const cap of [4, Infinity]) {
              assert.deepEqual(await run(observed.fs, cap, [...args], mounts), {
                exitCode: 0, stdout: mounts ? configuredOutput : defaultOutput, stderr: "",
              });
            }
            assert.deepEqual(observed.reads, []);
            assert.deepEqual(observed.opened, []);
            assert.deepEqual(observed.closed, []);
          });
        }
      }
    } finally { await base.destroy(); }
  });
}

for (const args of [
  [], ["--output"], ["-i"], ["-T"], ["-P"],
  ...["used", "avail", "pcent", "iused", "iavail", "ipcent"].map(field => [`--output=source,${field}`, "/"]),
]) {
  test(`df retains traversal caps and directory cleanup for usage columns: ${args.join(" ")}`, async () => {
    const base = createMemoryFuseFileSystem();
    try {
      await mkdirFusePath(base, "/tmp");
      const empty = paged(base);
      assert.equal((await run(empty.fs, 4, args)).exitCode, 0);
      assert.ok(empty.reads.length > 0);
      assert.deepEqual(empty.closed, empty.opened);
      for (let index = 0; index < 1000; index++) await writeFuseFile(base, `/file${index}`, new Uint8Array(1));
      const observed = paged(base);
      assert.deepEqual(await run(observed.fs, 4, args), {
        exitCode: 1, stdout: "", stderr: "df: visited entry budget exceeded\n",
      });
      assert.ok(observed.reads.length > 0);
      assert.deepEqual(observed.closed, observed.opened);
      const configured = paged(base);
      const result = await run(configured.fs, 4, args, configuredMounts);
      assert.equal(result.exitCode, 0);
      assert.equal(result.stderr, "");
      assert.match(result.stdout, /custom/);
      assert.deepEqual(configured.reads, []);
      assert.deepEqual(configured.opened, []);
    } finally { await base.destroy(); }
  });
}

function paged(fs: CommandContext["fs"]) {
  const reads: { ino: CommandContext["fs"]["root"]; maximum: number }[] = [];
  const opened: CommandContext["fs"]["root"][] = [], closed: CommandContext["fs"]["root"][] = [];
  return {
    reads, opened, closed,
    fs: {
      ...fs,
      async opendir(...args: Parameters<typeof fs.opendir>) {
        opened.push(args[0]);
        return fs.opendir(...args);
      },
      async readdir(...args: Parameters<typeof fs.readdir>) {
        reads.push({ ino: args[0], maximum: args[3] });
        return fs.readdir(args[0], args[1], args[2], 1, args[4]);
      },
      async releasedir(...args: Parameters<typeof fs.releasedir>) {
        closed.push(args[0]);
        return fs.releasedir(...args);
      },
    },
  };
}

for (const maxVisitedEntries of [1, 3]) {
  test(`df stops a wide listing at the remaining ${maxVisitedEntries}-entry budget`, async () => {
    const base = createMemoryFuseFileSystem();
    for (let index = 0; index < 8; index++) await writeFuseFile(base, `/file${index}`, new Uint8Array());
    const observed = paged(base);
    assert.deepEqual(await run(observed.fs, maxVisitedEntries), {
      exitCode: 1, stdout: "", stderr: "df: visited entry budget exceeded\n",
    });
    assert.equal(observed.reads.length, maxVisitedEntries);
    assert.ok(observed.reads.every(read => read.maximum <= maxVisitedEntries + 4));
    assert.equal(observed.opened.length, 1);
    assert.deepEqual(observed.closed, observed.opened);
  });
}

test("df skips mount entries before detecting an exhausted directory budget", async () => {
  const base = createMemoryFuseFileSystem();
  await mkdirFusePath(base, "/proc");
  await mkdirFusePath(base, "/tmp");
  const empty = paged(base);
  assert.equal((await run(empty.fs, 2)).exitCode, 0);
  assert.deepEqual(empty.closed, empty.opened);
  for (let index = 0; index < 8; index++) await writeFuseFile(base, `/wide${index}`, new Uint8Array());
  const observed = paged(base);
  assert.deepEqual(await run(observed.fs, 1), {
    exitCode: 1, stdout: "", stderr: "df: visited entry budget exceeded\n",
  });
  assert.equal(observed.reads.length, 3);
  assert.equal(observed.opened.length, 1);
  assert.deepEqual(observed.closed, observed.opened);
});

test("df reserves traversal capacity for siblings already queued", async () => {
  const base = createMemoryFuseFileSystem();
  await mkdirFusePath(base, "/a");
  await mkdirFusePath(base, "/b");
  for (let index = 0; index < 8; index++) await writeFuseFile(base, `/a/file${index}`, new Uint8Array());
  const a = await resolveFusePath(base, "/a");
  const observed = paged(base);
  assert.deepEqual(await run(observed.fs, 3), {
    exitCode: 1, stdout: "", stderr: "df: visited entry budget exceeded\n",
  });
  const reads = observed.reads.filter(read => read.ino === a.ino);
  assert.equal(reads.length, 1);
  assert.ok(reads[0]!.maximum <= 5);
  await a.forget();
  assert.equal(observed.opened.length, 2);
  assert.deepEqual(observed.closed, observed.opened);
});

for (const maxVisitedEntries of [6, Infinity, Number.MAX_SAFE_INTEGER]) {
  test(`df preserves exact accounting and mount exclusions with budget ${maxVisitedEntries}`, async () => {
    const base = createMemoryFuseFileSystem();
    await mkdirFusePath(base, "/tmp/nested", { recursive: true });
    await mkdirFusePath(base, "/proc");
    await mkdirFusePath(base, "/tmp-other");
    for (const path of ["/tmp/nested/file", "/proc/ignored", "/tmp-other/file"]) {
      await writeFuseFile(base, path, new Uint8Array());
    }
    const proc = await resolveFusePath(base, "/proc");
    const observed = paged(base);
    const result = await run(observed.fs, maxVisitedEntries);
    assert.equal(result.exitCode, 0);
    assert.equal(result.stderr, "");
    assert.deepEqual(result.stdout.trim().split("\n").slice(1).map(line => line.split(" ").filter(Boolean)), [
      ["sandbox-vfs", "3"], ["tmpfs", "3"],
    ]);
    assert.equal(observed.opened.includes(proc.ino), false);
    await proc.forget();
    assert.equal(observed.opened.length, 4);
    assert.deepEqual(observed.closed, observed.opened);
  });
}
