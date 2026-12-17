import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { mkdirFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import type { CommandContext, FuseFileSystem } from "safe-bash-contracts";
import { createTreeCommand, evalSyncTree } from "./index.js";

async function run(fs: FuseFileSystem, args: readonly string[], env: CommandContext["env"] = {}) {
  let stdout = "", stderr = "";
  const result = await createTreeCommand().execute({ command: "tree", args, cwd: "/", env, fs,
    signal: new AbortController().signal, stdin: (async function* () {})(),
    stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } } });
  assert.equal(result.exitCode, 0, stderr);
  assert.equal(stderr, "");
  return stdout;
}

// tree 2.2.1: -U disables both grouping and reversal; grouping is independent of -r.
const groupingCases: readonly [readonly string[], readonly string[]][] = [
  [["-U", "--dirsfirst"], ["a.txt", "b.txt", "zdir"]],
  [["--dirsfirst", "--sort=none", "-r"], ["a.txt", "b.txt", "zdir"]],
  [["--dirsfirst"], ["zdir", "a.txt", "b.txt"]],
  [["--filesfirst", "-U"], ["a.txt", "b.txt", "zdir"]],
  [["--dirsfirst", "-r"], ["zdir", "b.txt", "a.txt"]],
  [["--filesfirst", "-r"], ["b.txt", "a.txt", "zdir"]],
  [["--filesfirst", "--dirsfirst"], ["zdir", "a.txt", "b.txt"]],
  [["--dirsfirst", "--filesfirst"], ["a.txt", "b.txt", "zdir"]],
];
for (const [args, expected] of groupingCases) test(`tree grouping ${args.join(" ")}`, async () => {
  const children = [
    { name: "a.txt", type: "file" as const, size: 1 },
    { name: "b.txt", type: "file" as const, size: 2 },
    { name: "zdir", type: "directory" as const, size: 0 },
  ];
  const fs = createMemoryFuseFileSystem();
  try {
    await mkdirFusePath(fs, "/work");
    for (const child of children) {
      if (child.type === "directory") await mkdirFusePath(fs, `/work/${child.name}`);
      else await writeFuseFile(fs, `/work/${child.name}`, new Uint8Array(child.size));
    }
    const options = ["-i", "--noreport", ...args, "/work"];
    const output = `/work\n${expected.join("\n")}\n`;
    assert.equal(await run(fs, options), output);
    assert.equal(evalSyncTree(options, "/", path => path === "/work"
      ? { type: "directory", size: 0, children } : { type: "directory", size: 0, children: [] }), output);
  } finally { await fs.destroy(); }
});

test("tree metadata sorts use exact values, name ties and reverse order", async () => {
  const fs = createMemoryFuseFileSystem();
  try {
    await mkdirFusePath(fs, "/work");
    for (const name of ["c", "b", "a"]) await writeFuseFile(fs, `/work/${name}`, new Uint8Array());
    const lookup = fs.lookup.bind(fs);
    const getattr = fs.getattr.bind(fs);
    const values = new Map<Parameters<FuseFileSystem["getattr"]>[0], { size: bigint; mtimeNs: bigint; ctimeNs: bigint }>();
    fs.lookup = async (...args) => {
      const entry = await lookup(...args);
      const name = new TextDecoder().decode(args[1]);
      const index = ["a", "b", "c"].indexOf(name);
      if (index >= 0) values.set(entry.ino, {
        size: [9007199254740992n, 9007199254740993n, 9007199254740993n][index]!,
        mtimeNs: [3000000000n, 1000000000n, 2000000000n][index]!,
        ctimeNs: [2000000000n, 1000000000n, 1000000000n][index]!,
      });
      return { ...entry, attr: { ...entry.attr, ...values.get(entry.ino) } };
    };
    fs.getattr = async (...args) => ({ ...await getattr(...args), ...values.get(args[0]) });
    fs.setattr = async () => { throw new Error("sorting must not write metadata"); };
    // Upstream mtimesort/ctimesort: oldest first; fsizesort: largest first.
    for (const [args, names] of [
      [["--sort=size"], ["b", "c", "a"]], [["--sort", "mtime"], ["b", "c", "a"]],
      [["-t"], ["b", "c", "a"]], [["-c"], ["b", "c", "a"]],
      [["--sort=ctime", "-r"], ["a", "c", "b"]],
    ] as const) {
      const output = await run(fs, ["-Ji", "--noreport", ...args, "/work"]);
      assert.deepEqual(JSON.parse(output)[0].contents.map((entry: { name: string }) => entry.name), names);
    }
    assert.equal(evalSyncTree(["-t"], "/", () => undefined), undefined);
  } finally { await fs.destroy(); }
});

test("tree name collation follows virtual locale precedence, independent of charset", async () => {
  const fs = createMemoryFuseFileSystem();
  try {
    await mkdirFusePath(fs, "/work");
    for (const name of ["z", "ä", "a", "B"]) await writeFuseFile(fs, `/work/${name}`, new Uint8Array());
    for (const [env, expected] of [
      [{ LANG: "en_US.UTF-8" }, ["a", "ä", "B", "z"]],
      [{ LANG: "en_US.UTF-8", LC_COLLATE: "sv_SE.UTF-8" }, ["a", "B", "z", "ä"]],
      [{ LANG: "en_US.UTF-8", LC_COLLATE: "sv_SE.UTF-8", LC_ALL: "C" }, ["B", "a", "z", "ä"]],
      [{ LC_ALL: "C.UTF-8" }, ["B", "a", "z", "ä"]],
      [{ LC_ALL: "POSIX" }, ["B", "a", "z", "ä"]],
      [{ LC_COLLATE: "", LANG: "en_US.UTF-8", LC_CTYPE: "C", TREE_CHARSET: "ASCII" }, ["a", "ä", "B", "z"]],
    ] as const) {
      const output = await run(fs, ["-Ji", "--noreport", "/work"], env);
      assert.deepEqual(JSON.parse(output)[0].contents.map((entry: { name: string }) => entry.name), expected);
    }
    const children = ["B", "a"].map(name => ({ name, type: "file" as const, size: 0 }));
    assert.equal(evalSyncTree(["-i", "--noreport", "/work"], "/", () => ({ type: "directory", size: 0, children }),
      { LANG: "en_US.UTF-8" }), "/work\na\nB\n");
  } finally { await fs.destroy(); }
});


test("tree retains version sorting and supports size sorting in the synchronous path", async () => {
  const children = [
    { name: "file10", type: "file" as const, size: 2 },
    { name: "file2", type: "file" as const, size: 1 },
    { name: "file1", type: "file" as const, size: 2 },
  ];
  const fs = createMemoryFuseFileSystem();
  try {
    await mkdirFusePath(fs, "/work");
    for (const child of children) await writeFuseFile(fs, `/work/${child.name}`, new Uint8Array(child.size));
    for (const [args, names] of [
      [["-v"], ["file1", "file2", "file10"]],
      [["--sort=size"], ["file1", "file10", "file2"]],
    ] as const) {
      const options = ["-i", "--noreport", ...args, "/work"];
      const output = `/work\n${names.join("\n")}\n`;
      assert.equal(await run(fs, options), output);
      assert.equal(evalSyncTree(options, "/", () => ({ type: "directory", size: 0, children })), output);
    }
  } finally { await fs.destroy(); }
});

test("tree sorts collected subtree sizes with --du", async () => {
  const fs = createMemoryFuseFileSystem();
  try {
    await mkdirFusePath(fs, "/work/a", { recursive: true });
    await mkdirFusePath(fs, "/work/z");
    await writeFuseFile(fs, "/work/a/file", new Uint8Array(1));
    await writeFuseFile(fs, "/work/z/file", new Uint8Array(10));
    for (const [args, names] of [[[], ["z", "a"]], [["-r"], ["a", "z"]], [["-L1"], ["a", "z"]]] as const) {
      const output = await run(fs, ["-Ji", "--du", "--sort=size", ...args, "/work"]);
      assert.deepEqual(JSON.parse(output)[0].contents.map((entry: { name: string }) => entry.name), names);
    }
  } finally { await fs.destroy(); }
});
