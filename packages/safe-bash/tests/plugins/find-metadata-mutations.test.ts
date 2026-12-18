import assert from "node:assert/strict";
import test from "node:test";
import { mkdirFusePath, removeFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { Shell } from "../../src/shell/index.js";
import { findCommands } from "../../src/commands/find/index.js";
import { fixture } from "../commands/helpers.js";

for (const replacement of [false, true]) {
  test(`bundled find refreshes batched siblings after exec: replacement=${replacement}`, async t => {
    const fs = await fixture({ a: "", b: "" });
    fs.statChildren = async (parent, names) => {
      const stats = [];
      for (const name of names) {
        const entry = await fs.lookup(parent, name);
        try { stats.push({ ...entry.attr }); }
        finally { await fs.forget(entry.ino, 1); }
      }
      return stats;
    };
    const errors: unknown[] = [];
    const shell = new Shell({ fs, cwd: "/work", onInternalError(error) { errors.push(error); } }).use(findCommands()).use({
      name: "mutate",
      setup(host) {
        host.commands.register({ name: "mutate", async execute(context) {
          if (context.args[0] === "/work/a") {
            await removeFusePath(fs, "/work/b");
            if (replacement) {
              await mkdirFusePath(fs, "/work/b");
              await writeFuseFile(fs, "/work/b/child", new Uint8Array());
            }
          }
          return { exitCode: 0 };
        } });
      },
    });
    t.after(() => shell.dispose());
    const result = await shell.exec("find /work -mindepth 1 -exec mutate {} \\; -printf '%P %y\\n'");
    assert.deepEqual(errors, []);
    if (replacement) {
      assert.equal(result.exitCode, 0, result.stderr);
      assert.equal(result.stderr, "");
      assert.equal(result.stdout, "a f\nb d\nb/child f\n");
    } else {
      assert.equal(result.exitCode, 1);
      assert.equal(result.stdout, "a f\n");
      assert.ok(result.stderr.includes("ENOENT"), result.stderr);
      assert.ok(result.stderr.includes("/work/b"), result.stderr);
    }
  });
}
