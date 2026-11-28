import assert from "node:assert/strict";
import test from "node:test";
import {RustWasmBash} from "./index.js";

test("Rust zgrep searches gzip and plain files without a TypeScript bridge", async () => {
  const shell = new RustWasmBash({cwd: "/", forceNative: true});
  try {
    const setup = await shell.exec("printf 'hit\\nmiss\\nHIT again\\n' > /plain; gzip -c /plain > /a.gz");
    assert.equal(setup.exitCode, 0, setup.stderr);
    for (const [script, stdout] of [
      ["zgrep -in hit /a.gz", "1:hit\n3:HIT again\n"],
      ["zgrep -c hit /a.gz /plain", "/a.gz:1\n/plain:1\n"],
      ["zgrep -n hit < /a.gz", "1:hit\n"],
      ["printf 'hi' | gzip > /members.gz; printf 't\\nhit 2\\n' | gzip >> /members.gz; zgrep -n hit /members.gz", "1:hit\n2:hit 2\n"],
    ]) {
      const result = await shell.exec(script);
      assert.deepEqual([result.exitCode, result.stdout, result.stderr], [0, stdout, ""]);
    }
    assert.equal((await shell.exec("command -v zgrep")).exitCode, 0);
    assert.equal(shell._companion, null);
  } finally {await shell.dispose();}
});
