import assert from "node:assert/strict";
import { test } from "node:test";
import { basicCommands } from "../../src/commands/basic.js";
import { setup } from "./helpers.js";

for (const size of [64, 256]) {
  test(`C-locale sequential substrings encode a scalar once: ${size} bytes`, async context => {
    const value = `é${"a".repeat(size)}Z`;
    const { shell } = setup({ env: { x: value, LC_ALL: "C" } });
    context.after(() => shell.dispose());
    const encode = TextEncoder.prototype.encode;
    let encodedBytes = 0;
    context.mock.method(TextEncoder.prototype, "encode", function (this: TextEncoder, input?: string) {
      const bytes = encode.call(this, input);
      if (input === value) encodedBytes += bytes.length;
      return bytes;
    });
    const result = await shell.exec(`for i in {3..${size}}; do v=\${x:i:1}; done; say "$v"`);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stderr, "");
    assert.equal(result.stdout, "a\n");
    assert.equal(encodedBytes, size + 3);
  });
}

test("byte substring reuse follows replacement, locale changes and negative bounds", async context => {
  const { shell } = setup({ env: { LC_ALL: "C" } });
  for (const command of basicCommands()) shell.commands.register(command);
  context.after(() => shell.dispose());
  const result = await shell.exec(`
    x=é🙂Z
    printf '%s' "\${x:0:1}" "\${x:1:1}" "\${x: -5:-1}"
    LC_ALL=C.UTF-8; printf '%s' "\${x:1:1}"
    LC_ALL=C; printf '%s' "\${x: -1}"
    for i in 1 2; do x=界a; printf '%s' "\${x:0:3}"; x=éB; printf '%s' "\${x:2:1}"; done
    x=éZ; y=2é; printf '%s' "\${x:0:\${y:0:1}}"
  `);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stderr, "");
  assert.equal(Buffer.from(result.stdoutBytes).toString("hex"), Buffer.from("é🙂🙂Z界B界Bé").toString("hex"));
});
