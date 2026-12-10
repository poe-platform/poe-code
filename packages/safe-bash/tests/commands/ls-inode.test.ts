import { linkFusePath, statFusePath, symlinkFusePath } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import { stat } from "node:fs/promises";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { openRealFuseFileSystem } from "@poe-code/safe-fs/node";
import { Shell } from "../../src/shell/index.js";
import { agentCommands } from "../../src/plugins/index.js";
import { fixture, run } from "./helpers.js";

for (const option of ["-1i", "-1 --inode"]) {
  test(`ls ${option} lists observed rooted-real inode numbers`, async context => {
    const root = fileURLToPath(new URL("./", import.meta.url));
    const fs = await openRealFuseFileSystem(root);
    const shell = new Shell({ fs, cwd: "/" }).use(agentCommands());
    context.after(async () => { await shell.dispose(); await fs.destroy(); });
    const observed = await stat(new URL("./ls-inode.test.ts", import.meta.url));
    const result = await shell.exec(`ls ${option} ls-inode.test.ts`);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stdout, `${observed.ino} ls-inode.test.ts\n`);
  });
}

test("ls inode output preserves link identity and dereference selection", async () => {
  const fs = await fixture({ file: "value" });
  await linkFusePath(fs, "/work/file", "/work/hard");
  await symlinkFusePath(fs, "file", "/work/soft");
  const inode = (await statFusePath(fs, "/work/file")).ino;
  const linkInode = (await statFusePath(fs, "/work/soft", {followFinal:false})).ino;
  const result = await run("ls", ["-i", "file", "hard", "soft"], { fs });
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stdout, `${inode} file\n${inode} hard\n${linkInode} soft\n`);
  assert.equal((await run("ls", ["-iL", "soft"], { fs })).stdout, `${inode} soft\n`);
  const long = await run("ls", ["-li", "file"], { fs });
  assert.equal(long.exitCode, 0, long.stderr);
  assert.ok(long.stdout.startsWith(`${inode} -`));
});

test("ls inode listing leaves missing provider metadata unknown", async () => {
  const fs = await fixture({ "owned/first": "one", "owned/second": "two" });
  const lookup = fs.lookup;
  fs.lookup = async (...args) => {
    const entry = await lookup(...args);
    const { ino: ignoredIno, identityDomain: ignoredDomain, ...metadata } = entry.attr;
    return { ...entry, attr: metadata };
  };
  const result = await run("ls", ["--inode", "owned"], { fs });
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stdout, "? first\n? second\n");
});
