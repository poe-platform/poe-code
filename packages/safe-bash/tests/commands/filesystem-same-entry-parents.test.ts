import assert from "node:assert/strict";
import test from "node:test";
import { linkFusePath, mkdirFusePath, readFuseFile, readlinkFusePath, statFusePath, symlinkFusePath } from "@poe-code/safe-fs/runtime-core";
import { filesystemCommands } from "../../src/commands/filesystem.js";
import { fixture, run } from "./helpers.js";

const commands = filesystemCommands().filter(command => command.name === "ln" || command.name === "rmdir");

for (const alias of [false, true]) {
  test(`ln -sf preserves the same entry through ${alias ? "a parent symlink" : "a direct path"}`, async () => {
    const fs = await fixture({ "real/a": "precious" });
    await symlinkFusePath(fs, "real", "/work/sym");
    const result = await run("ln", ["-sf", "/work/real/a", alias ? "/work/sym/a" : "/work/real/a"], { fs, commands });
    assert.equal(result.exitCode, 1);
    assert.equal((await statFusePath(fs, "/work/real/a", { followFinal: false })).type, "file");
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/work/real/a")), "precious");
  });
}

for (const cwd of ["/a", "/a/b"]) {
  test(`rmdir -p removes absolute ancestors past cwd ${cwd}`, async () => {
    const fs = await fixture();
    await mkdirFusePath(fs, "/a/b/c", { recursive: true });
    const result = await run("rmdir", ["-p", "/a/b/c"], { fs, cwd, commands });
    assert.equal(result.exitCode, 0, result.stderr);
    for (const path of ["/a/b/c", "/a/b", "/a"]) await assert.rejects(statFusePath(fs, path), { code: "ENOENT" });
    assert.equal((await statFusePath(fs, "/")).type, "directory");
  });
}

for (const args of [
  ["-sf", "link", "target"],
  ["-sfn", "link", "target"],
  ["-sfT", "link", "target"],
  ["-sfr", "link", "target"],
  ["--symbolic", "--force", "--no-target-directory", "link", "target"],
  ["-sf", "chain", "target"],
  ["-sf", "link", "alias/target"],
  ["-sf", "links/target", "."],
  ["-sf", "links/target"],
  ["-sfn", "--target-directory=alias", "links/target"],
]) {
  test(`ln ${args.join(" ")} preserves its resolved source`, async () => {
    const fs = await fixture({ target: "src" });
    await symlinkFusePath(fs, "target", "/work/link");
    await symlinkFusePath(fs, "link", "/work/chain");
    await symlinkFusePath(fs, ".", "/work/alias");
    await mkdirFusePath(fs, "/work/links");
    await symlinkFusePath(fs, "../target", "/work/links/target");
    const result = await run("ln", args, { fs, commands });
    assert.equal(result.exitCode, 1, result.stderr);
    assert.match(result.stderr, /same file/u);
    assert.equal((await statFusePath(fs, "/work/target", { followFinal: false })).type, "file");
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/work/target")), "src");
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/work/link")), "src");
  });
}

test("ln -sf permits a dangling source and distinct symlink entries", async () => {
  const fs = await fixture({ target: "old" });
  assert.equal((await run("ln", ["-sf", "missing/entry", "target"], { fs, commands })).exitCode, 0);
  assert.equal(await readlinkFusePath(fs, "/work/target"), "missing/entry");
  await symlinkFusePath(fs, "target", "/work/alias");
  assert.equal((await run("ln", ["-sf", "target", "alias"], { fs, commands })).exitCode, 0);
  assert.equal(await readlinkFusePath(fs, "/work/alias"), "target");
});

test("ln -sf preserves valid replacements through distinct hard-link names and backups", async () => {
  const fs = await fixture({ target: "src", other: "other" });
  await linkFusePath(fs, "/work/target", "/work/keep");
  await symlinkFusePath(fs, "keep", "/work/source");
  assert.equal((await run("ln", ["-sf", "source", "target"], { fs, commands })).exitCode, 0);
  assert.equal(await readlinkFusePath(fs, "/work/target"), "source");
  assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/work/target")), "src");
  assert.equal((await run("ln", ["-sf", "other", "target"], { fs, commands })).exitCode, 0);
  assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/work/target")), "other");
  assert.equal((await run("ln", ["-sfb", "source", "keep"], { fs, commands })).exitCode, 0);
  assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/work/keep~")), "src");
});
