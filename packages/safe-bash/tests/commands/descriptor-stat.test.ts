import assert from "node:assert/strict";
import test from "node:test";
import { Shell } from "../../src/shell/index.js";
import { standardCommands } from "../../src/commands/index.js";
import { jqCommands } from "../../src/commands/jq/index.js";
import { fixture } from "./helpers.js";

for (const command of [
  "jq -nc --rawfile text <(printf 'hello') '$text'",
  "printf hello | jq -nc --rawfile text /dev/stdin '$text'",
  "jq -nc --slurpfile text <(printf '\"hello\"') '$text[0]'",
]) {
  test(`Wasm fstat accepts shell streams: ${command}`, async t => {
    const fs = await fixture();
    const shell = new Shell({ fs }).use(standardCommands()).use(jqCommands());
    t.after(async () => { await shell.dispose(); await fs.destroy(); });
    const result = await shell.exec(command, { signal: AbortSignal.timeout(5000) });
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stdout, '"hello"\n');
    assert.equal(result.stderr, "");
  });
}
