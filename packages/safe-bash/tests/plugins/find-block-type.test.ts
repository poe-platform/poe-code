import assert from "node:assert/strict";
import test from "node:test";
import { Shell } from "../../src/shell/index.js";
import { findCommands } from "../../src/commands/find/index.js";
import { fixture } from "../commands/helpers.js";

test("bundled find distinguishes block devices from regular files", async t => {
  const fs = await fixture({ block: "", regular: "" });
  const lookup = fs.lookup.bind(fs);
  t.mock.method(fs, "lookup", async (...args: Parameters<typeof fs.lookup>) => {
    const entry = await lookup(...args);
    return new TextDecoder().decode(args[1]) === "block"
      ? { ...entry, attr: { ...entry.attr, mode: 0o060640 } } : entry;
  });
  const shell = new Shell({ fs, cwd: "/work" }).use(findCommands());
  t.after(() => shell.dispose());
  const result = await shell.exec("find block regular -type f -printf '%f:%y\\n'; find /work -mindepth 1 -type b,f -printf '%f:%y\\n'");
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stderr, "");
  assert.equal(result.stdout, "regular:f\nblock:b\nregular:f\n");
});
