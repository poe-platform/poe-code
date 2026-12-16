import assert from "node:assert/strict";
import test from "node:test";
import { Shell } from "../../src/shell/index.js";
import { findCommands } from "../../src/commands/find/index.js";
import { fixture } from "../commands/helpers.js";

test("bundled find preserves a native byte directory and its child in print0 output", async t => {
  const backing = await fixture({ "native/child": "kept" });
  const fs = { ...backing,
    lookup(parent: Parameters<typeof backing.lookup>[0], name: Uint8Array, options?: Parameters<typeof backing.lookup>[2]) {
      return backing.lookup(parent, name.length === 1 && name[0] === 255 ? new TextEncoder().encode("native") : name, options);
    },
    async readdir(...args: Parameters<typeof backing.readdir>) {
      const page = await backing.readdir(...args);
      return { ...page, entries: page.entries.map(entry => new TextDecoder().decode(entry.name) === "native" ? { ...entry, name: Uint8Array.of(255) } : entry) };
    },
  };
  const shell = new Shell({ fs, cwd: "/work" }).use(findCommands());
  t.after(() => shell.dispose());
  const result = await shell.exec("find . -print0");
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stderr, "");
  assert.deepEqual(Buffer.from(result.stdoutBytes), Buffer.concat([
    Buffer.from(".\0./"), Buffer.from([255, 0]), Buffer.from("./"), Buffer.from([255]), Buffer.from("/child\0"),
  ]));
});
