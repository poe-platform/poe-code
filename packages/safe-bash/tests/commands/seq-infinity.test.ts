import assert from "node:assert/strict";
import test from "node:test";
import { standardCommands } from "../../src/commands/index.js";
import { seqCommands } from "../../src/commands/seq/index.js";
import { Shell } from "../../src/shell/index.js";
import { fixture } from "./helpers.js";

for (const [source, stdout] of [
  ["seq 1 inf | head -n 3", "1\n2\n3\n"],
  ["seq 3 -1 -infinity | head -n 3", "3\n2\n1\n"],
  ["seq 1 3 | head -n 3", "1\n2\n3\n"],
] as const) {
  test(`seq pipeline: ${source}`, async t => {
    const shell = new Shell({ fs: await fixture(), cwd: "/work" }).use(standardCommands()).use(seqCommands());
    t.after(() => shell.dispose());
    const result = await shell.exec(source, { signal: AbortSignal.timeout(1000) });
    assert.equal(result.stdout, stdout, JSON.stringify(result));
    assert.equal(result.stderr, "");
    assert.equal(result.exitCode, 0);
  });
}
