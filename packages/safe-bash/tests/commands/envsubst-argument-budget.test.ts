import assert from "node:assert/strict";
import test from "node:test";
import { createEnvsubstCommand } from "../../src/commands/envsubst/index.js";
import { run } from "./helpers.js";

for (const maxArgumentBytes of [1, 64]) {
  test(`published envsubst admits its format before encoding with a ${maxArgumentBytes}-byte budget`, async t => {
    const operand = "$A" + " ".repeat(62);
    let encodings = 0;
    let readStdin = false;
    const encode = TextEncoder.prototype.encode;
    t.mock.method(TextEncoder.prototype, "encode", function (this: TextEncoder, text: string) {
      if (text === operand) encodings++;
      return encode.call(this, text);
    });
    const result = await run("envsubst", [operand], {
      commands: [createEnvsubstCommand({ limits: { maxArgumentBytes } })],
      env: { A: "value" },
      stdin: { async *[Symbol.asyncIterator]() { readStdin = true; yield Buffer.from("$A"); } },
    });
    try {
      const rejected = maxArgumentBytes < 64;
      assert.equal(result.exitCode, rejected ? 1 : 0);
      assert.equal(result.stdout, rejected ? "" : "value");
      assert.equal(result.stderr, rejected ? "envsubst: argument budget exceeded\n" : "");
      assert.equal(readStdin, !rejected);
      assert.equal(encodings, rejected ? 0 : 1);
    } finally { await result.fs.destroy(); }
  });
}
