import assert from "node:assert/strict";
import test from "node:test";
import { readFuseFile, statFusePath, symlinkFusePath } from "@poe-code/safe-fs/runtime-core";
import { Shell } from "../src/shell/index.js";
import { statCommands } from "../src/commands/stat/index.js";
import { fixture } from "./commands/helpers.js";

test("stat preserves unsigned filesystem counters through a Shell provider callback", async t => {
  const fs = await fixture({ file: "abc" });
  await symlinkFusePath(fs, "/work/file", "/work/link");
  const before = await statFusePath(fs, "/work/file");
  const paths: string[] = [];
  const shell = new Shell({ fs, cwd: "/work" }).use(statCommands({
    async statfs(path, context) {
      paths.push(path);
      context.signal.throwIfAborted();
      assert.equal((await statFusePath(context.fs, path)).size, 3n);
      return { files: 9007199254740993n, namelen: 7n, bsize: 7n, frsize: 0n, bavail: 7n, fsid: 42n };
    },
  }));
  t.after(async () => { await shell.dispose(); await fs.destroy(); });
  const result = await shell.exec("stat --file-system --printf='[%+c]|[% l]|[%+08s]|[% 08S]|[%+a]|[%+i]' link");
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stderr, "");
  assert.equal(result.stdout, "[9007199254740993]|[7]|[00000007]|[00000000]|[+7]|[2a]");
  assert.deepEqual(paths, ["/work/file"]);
  assert.deepEqual(await statFusePath(fs, "/work/file"), before);
  assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/work/file")), "abc");
});
