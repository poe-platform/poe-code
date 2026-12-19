import assert from "node:assert/strict";
import test from "node:test";
import { mkdirFusePath, renameFusePath, symlinkFusePath } from "@poe-code/safe-fs/runtime-core";
import { FsError } from "../../src/contracts/errors.js";
import { setup } from "./helpers.js";

async function trackedDirectory(cwd: string, directories: readonly string[], links: readonly (readonly [string, string])[] = []) {
  const { fs, shell } = setup({ cwd });
  for (const directory of directories) await mkdirFusePath(fs, directory, { recursive: true });
  for (const [target, path] of links) await symlinkFusePath(fs, target, path);
  const references = new Map<Parameters<typeof fs.forget>[0], number>();
  const counts = { lookups: 0, forgotten: 0, accesses: 0 };
  const { lookup, forget, getpath, access } = fs;
  fs.lookup = async (...args) => {
    const entry = await lookup(...args);
    counts.lookups++;
    references.set(entry.ino, (references.get(entry.ino) ?? 0) + 1);
    return entry;
  };
  fs.forget = async (...args) => {
    const remaining = (references.get(args[0]) ?? 0) - args[1];
    assert.ok(remaining >= 0, "a directory lookup must be released exactly once");
    references.set(args[0], remaining);
    counts.forgotten += args[1];
    await forget(...args);
  };
  fs.getpath = async (...args) => {
    if (args[0] !== fs.root) assert.ok((references.get(args[0]) ?? 0) > 0, "cwd must retain its inode");
    return getpath!(...args);
  };
  fs.access = async (...args) => { counts.accesses++; await access(...args); };
  return { fs, shell, counts };
}

for (const [depth, middleware] of [[1, false], [16, false], [16, true]] as const) test(`alternating absolute cd targets bound traversal at depth ${depth} (middleware=${middleware})`, async () => {
  const cwd = "/d".repeat(depth);
  const { shell, counts } = await trackedDirectory(cwd, [`${cwd}/a`, `${cwd}/b`]);
  if (middleware) shell.use(async (_context, next) => next());
  try {
    const result = await shell.exec(`for i in {1..100}; do cd ${cwd}/a && cd ${cwd}/b || exit 1; done; pwd -L`);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stderr, "");
    assert.equal(result.stdout, `${cwd}/b\n`);
    assert.equal(counts.accesses, 200);
    // Middleware closes command-scoped lookups, so publishing cwd resolves it again.
    assert.equal(counts.lookups, depth + 200 * (depth + 1) * (middleware ? 2 : 1));
  } finally { await shell.dispose(); }
  assert.equal(counts.forgotten, counts.lookups);
});

for (const source of [
  "cd /work; ( cd /other; relocate; pwd -P ); pwd -P",
  "cd /work; value=$(cd /other; relocate; pwd -P); say \"$value\"; pwd -P",
]) test(`cd retains borrowed parent references: ${source}`, async () => {
  const { fs, shell, counts } = await trackedDirectory("/", ["/work", "/other", "/replacement"]);
  shell.commands.register({ name: "relocate", async execute() {
    await renameFusePath(fs, "/work", "/moved");
    await renameFusePath(fs, "/replacement", "/work");
    return { exitCode: 0 };
  } });
  try {
    const result = await shell.exec(source);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stderr, "");
    assert.equal(result.stdout, "/other\n/moved\n");
  } finally { await shell.dispose(); }
  assert.equal(counts.forgotten, counts.lookups);
});

for (const [failure, physical] of [["denied", false], ["cancelled", false], ["work-limit", false], ["denied", true], ["cancelled", true]] as const) test(`cd releases a ${failure} target and preserves the original cwd (physical=${physical})`, async () => {
  const { fs, shell, counts } = await trackedDirectory("/work", ["/work/target", "/target"]);
  const command = physical ? "cd -P target" : "cd /target";
  const controller = new AbortController();
  const reason = new Error("cancel cd access");
  const access = fs.access;
  fs.access = async (...args) => {
    await access(...args);
    if (failure === "denied") throw new FsError("EACCES");
    if (failure === "cancelled") controller.abort(reason);
  };
  try {
    const session = shell.createSession();
    if (failure === "cancelled") {
      await assert.rejects(session.exec(command, { signal: controller.signal }), error => error === reason);
    } else {
      const result = await session.exec(command, failure === "work-limit" ? { limits: { maxCdWork: 36 } } : {});
      assert.equal(result.exitCode, 1);
      assert.ok(result.stderr.includes(failure === "denied" ? "Permission denied" : "helper work limit exceeded"));
      assert.equal(result.state?.cwd, "/work");
      assert.equal(result.state?.variables?.PWD, "/work");
    }
    assert.equal(counts.accesses, 1, "failure occurs after resolving and checking the target");
  } finally { await shell.dispose(); }
  assert.equal(counts.forgotten, counts.lookups);
});

for (const command of ["cd /work", "CDPATH=.; cd work"]) test(`cd retains a target renamed during its access check: ${command}`, async () => {
  const { fs, shell, counts } = await trackedDirectory("/", ["/work", "/replacement"]);
  const access = fs.access;
  let moved = false;
  fs.access = async (...args) => {
    await access(...args);
    if (moved || args[0] === fs.root) return;
    moved = true;
    await renameFusePath(fs, "/work", "/moved");
    await renameFusePath(fs, "/replacement", "/work");
  };
  try {
    const result = await shell.exec(`${command}; pwd -P`);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stderr, "");
    assert.equal(result.stdout, command.startsWith("CDPATH") ? "/work\n/moved\n" : "/moved\n");
  } finally { await shell.dispose(); }
  assert.equal(counts.forgotten, counts.lookups);
});

for (const cdpath of [false, true]) test(`cd cleans its selected target when releasing the old directory fails (CDPATH=${cdpath})`, async () => {
  const { fs, shell, counts } = await trackedDirectory("/work", ["/work", "/work/target"]);
  const { forget, getpath } = fs;
  let failed = false;
  fs.forget = async (ino, count) => {
    const path = new TextDecoder().decode((await getpath!(ino)).bytes());
    await forget(ino, count);
    if (!failed && counts.accesses === 1 && path === "/work") { failed = true; throw new FsError("EIO"); }
  };
  try {
    const result = await shell.createSession().exec(cdpath ? "CDPATH=.; cd target" : "cd /work/target");
    assert.equal(failed, true);
    assert.equal(result.exitCode, 1);
    assert.equal(result.state?.cwd, "/work");
  } finally { await shell.dispose(); }
  assert.equal(counts.forgotten, counts.lookups);
});

for (const depth of [10, 20, 40]) test(`physical child descent uses one lookup per step at depth ${depth}`, async () => {
  const { shell, counts } = await trackedDirectory("/", ["/d".repeat(depth)]);
  try {
    const result = await shell.exec('cd -P d || exit 1\n'.repeat(depth) + "pwd -L");
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stderr, "");
    assert.equal(result.stdout, "/d".repeat(depth) + "\n");
    assert.equal(counts.accesses, depth + 1);
    assert.equal(counts.lookups, depth);
  } finally { await shell.dispose(); }
  assert.equal(counts.forgotten, counts.lookups);
});

for (const [operand, destination] of [
  [".", "/work"],
  ["child", "/work/child"],
  ["./child", "/work/child"],
  ["child/..", "/work"],
  ["relative", "/outside/child"],
  ["absolute", "/outside/child"],
  ["relative/..", "/outside"],
] as const) test(`physical child descent preserves traversal for ${operand}`, async () => {
  const { shell, counts } = await trackedDirectory("/alias", ["/work/child", "/outside/child"], [
    ["/work", "/alias"], ["../outside/child", "/work/relative"], ["/outside/child", "/work/absolute"],
  ]);
  try {
    const result = await shell.exec(`cd -P ${operand}; pwd -L`);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stderr, "");
    assert.equal(result.stdout, `${destination}\n`);
    assert.ok(counts.accesses >= 1);
  } finally { await shell.dispose(); }
  assert.equal(counts.forgotten, counts.lookups);
});

test("physical child descent falls back without a cwd handle", async () => {
  const { fs, shell, counts } = await trackedDirectory("/work", ["/work/child"]);
  delete fs.getpath;
  try {
    const result = await shell.exec("cd -P child; pwd -L");
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stderr, "");
    assert.equal(result.stdout, "/work/child\n");
    assert.equal(counts.accesses, 1);
    assert.equal(counts.lookups, 2);
  } finally { await shell.dispose(); }
  assert.equal(counts.forgotten, counts.lookups);
});

test("physical child descent follows the pinned cwd after rename and replacement", async () => {
  const { fs, shell, counts } = await trackedDirectory("/work", ["/work/child", "/replacement"]);
  shell.commands.register({ name: "relocate", async execute() {
    await renameFusePath(fs, "/work", "/moved");
    await renameFusePath(fs, "/replacement", "/work");
    return { exitCode: 0 };
  } });
  try {
    const result = await shell.exec("relocate; cd -P child; pwd -L");
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stderr, "");
    assert.equal(result.stdout, "/moved/child\n");
  } finally { await shell.dispose(); }
  assert.equal(counts.forgotten, counts.lookups);
});
