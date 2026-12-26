import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { mkdirFusePath, symlinkFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import type { CommandContext, FuseFileSystem, FuseStat } from "safe-bash-contracts";
import { createTreeCommand, type TreeCommandsOptions } from "./index.js";

async function run(fs: FuseFileSystem, args: readonly string[], options: TreeCommandsOptions = {}, env = {}) {
  let stdout = "", stderr = "";
  const context: CommandContext = { command: "tree", args, cwd: "/", env, fs,
    signal: new AbortController().signal, stdin: (async function* () {})(),
    stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } } };
  return { ...await createTreeCommand(options).execute(context), stdout, stderr };
}

async function fixture(transform: (stat: FuseStat) => FuseStat = stat => stat) {
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, "/work/sub", { recursive: true });
  await writeFuseFile(fs, "/work/a", new Uint8Array(1536));
  await writeFuseFile(fs, "/work/sub/b", new Uint8Array(12));
  await writeFuseFile(fs, "/work/.hidden", new Uint8Array(100));
  const metadata = (stat: FuseStat): FuseStat => transform({ ...stat,
    size: stat.type === "directory" ? 40n : stat.size,
    mode: stat.type === "directory" ? 0o750 : stat.type === "symlink" ? 0o777 : 0o640,
    uid: 1234, gid: 5678, ino: 123n, dev: 9n, mtimeNs: 1704164645000000000n });
  const lookup = fs.lookup.bind(fs), getattr = fs.getattr.bind(fs);
  fs.lookup = async (...args) => { const entry = await lookup(...args); return { ...entry, attr: metadata(entry.attr) }; };
  fs.getattr = async (...args) => metadata(await getattr(...args));
  return fs;
}

// tree 2.2.1 json_fillinfo/fillinfo contract, with deterministic VFS metadata.
test("tree metadata flags expose permissions, ownership, exact sizes, identity and timestamps in JSON", async () => {
  const fs = await fixture();
  try {
    const result = await run(fs, ["-JipugsD", "--inodes", "--device", "--timefmt=%F %T", "/work"]);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stderr, "");
    const entries = JSON.parse(result.stdout);
    assert.deepEqual(entries[0].contents[0], { type: "file", name: "a", inode: 123, dev: 9,
      mode: "0640", prot: "-rw-r-----", user: "1234", group: "5678", size: 1536, time: "2024-01-02 03:04:05" });
    assert.equal(entries[0].mode, "0750");
    assert.deepEqual(entries[1], { type: "report", directories: 2, files: 2 });
    assert.equal((await run(fs, ["/work"])).stdout, "/work\n|-- a\n`-- sub\n    `-- b\n\n2 directories, 2 files\n");
  } finally { await fs.destroy(); }
});

test("tree text metadata order, spacing and metafirst match the reference", async () => {
  const fs = await fixture();
  try {
    const args = ["-pugs", "--inodes", "--device", "--timefmt", "%F", "-L1", "--noreport", "/work"];
    const root = "[    123   9 drwxr-x--- 1234     5678              40 2024-01-02]  ";
    const file = "[    123   9 -rw-r----- 1234     5678            1536 2024-01-02]  ";
    const normal = await run(fs, args);
    assert.equal(normal.exitCode, 0, normal.stderr);
    assert.equal(normal.stdout, `${root}/work\n|-- ${file}a\n\`-- ${root}sub\n`);
    const first = await run(fs, ["--metafirst", ...args]);
    assert.equal(first.stdout, `${root}/work\n${file}|-- a\n${root}\`-- sub\n`);
    assert.equal((await run(fs, ["-i", ...args])).stdout, `${root}/work\n${file}a\n${root}sub\n`);
  } finally { await fs.destroy(); }
});

test("tree human sizes, SI sizes and default date formats", async () => {
  const fs = await fixture();
  try {
    for (const [args, size] of [[["-h"], "1.5K"], [["--si"], "1.5k"]] as const) {
      const result = await run(fs, ["-JiD", ...args, "/work/a"]);
      assert.equal(result.exitCode, 0, result.stderr);
      assert.deepEqual(JSON.parse(result.stdout)[0], { type: "file", name: "/work/a", size, time: "Jan  2  2024", contents: [{ error: "error opening dir" }] });
    }
    const result = await run(fs, ["-Ji", "--timefmt=%F %T %z", "/work/a"], {}, { TZ: "UTC-2" });
    assert.equal(JSON.parse(result.stdout)[0].time, "2024-01-02 05:04:05 +0200");
  } finally { await fs.destroy(); }
});

test("tree du sums only visited entries, includes directory sizes and reports roots once", async () => {
  const fs = await fixture();
  try {
    for (const [args, size, subSize] of [
      [[], 1628, 52], [["-L1"], 1616, 40], [["-d"], 80, 40], [["-I", "a"], 92, 52], [["-a"], 1728, 52],
    ] as const) {
      const result = await run(fs, ["-Ji", "--du", ...args, "/work"]);
      assert.equal(result.exitCode, 0, result.stderr);
      const entries = JSON.parse(result.stdout);
      assert.equal(entries[0].size, size);
      assert.equal(entries[0].contents.at(-1).size, subSize);
      assert.equal(entries[1].size, size);
    }
    const repeated = await run(fs, ["-Ji", "--du", "/work", "/work/a"]);
    assert.equal(JSON.parse(repeated.stdout).at(-1).size, 3164);
    const text = await run(fs, ["--du", "/work"]);
    assert.ok(text.stdout.endsWith("\n        1628 bytes used in 2 directories, 2 files\n"), text.stdout);
  } finally { await fs.destroy(); }
});

test("tree metadata preserves integers beyond Number precision and marks unavailable fields", async () => {
  const fs = await fixture(stat => ({ ...stat, size: 9007199254740993n, ino: 9007199254740995n }));
  try {
    const result = await run(fs, ["-Jis", "--inodes", "/work/a"]);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.ok(result.stdout.includes('"size":9007199254740993'));
    assert.ok(result.stdout.includes('"inode":9007199254740995'));
    const lookup = fs.lookup.bind(fs);
    fs.lookup = async (...args) => {
      const entry = await lookup(...args);
      const { mode: ignoredMode, uid: ignoredUid, gid: ignoredGid, ino: ignoredIno, dev: ignoredDev, mtimeNs: ignoredTime, ...stat } = entry.attr;
      return { ...entry, attr: stat };
    };
    const missing = await run(fs, ["-JipugD", "--inodes", "--device", "/work/a"]);
    assert.equal(missing.exitCode, 0, missing.stderr);
    assert.deepEqual(JSON.parse(missing.stdout)[0], { type: "file", name: "/work/a", inode: null, dev: null,
      mode: null, prot: null, user: null, group: null, time: null, contents: [{ error: "error opening dir" }] });
  } finally { await fs.destroy(); }
});

test("tree metadata retains symlink attributes, bounded traversal, errors and read-only behavior", async () => {
  const fs = await fixture();
  try {
    await symlinkFusePath(fs, "sub", "/work/link");
    await symlinkFusePath(fs, "..", "/work/sub/cycle");
    fs.setattr = async () => { throw new Error("tree must not mutate metadata"); };
    const result = await run(fs, ["-Jip", "--du", "--filelimit=2", "/work"]);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(JSON.parse(result.stdout)[0].size, 40);
    const links = await run(fs, ["-Jip", "--du", "-l", "/work"]);
    assert.equal(links.exitCode, 0, links.stderr);
    assert.equal(JSON.parse(links.stdout)[0].contents[1].prot, "lrwxrwxrwx");
    assert.ok(links.stdout.includes("recursive, not followed"));
    await assert.rejects(run(fs, ["--du", "/work"], { limits: { maxEntries: 2 } }), { code: "EFBIG" });
    await assert.rejects(run(fs, ["-p", "/work/a"], { limits: { maxOutputBytes: 8 } }), { code: "EFBIG" });
    await assert.rejects(run(fs, ["--timefmt=%1000000000Y", "/work/a"], { limits: { maxOutputBytes: 128 } }), { code: "EFBIG" });
    const missing = await run(fs, ["--du", "/missing"]);
    assert.equal(missing.exitCode, 1);
    assert.ok(missing.stderr.includes("/missing"));
    const usage = await run(fs, ["--timefmt"]);
    assert.equal(usage.exitCode, 2);
  } finally { await fs.destroy(); }
});
