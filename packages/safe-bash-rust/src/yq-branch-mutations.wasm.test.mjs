import assert from "node:assert/strict";
import test from "node:test";
import {RustWasmBash} from "./index.js";

test("native yq shares mutations across branches and repeated logical operands", async () => {
  const shell = new RustWasmBash({cwd: "/", forceNative: true});
  try {
    for (const [input, expression, expected] of [
      ["b: 0\n", "(.b += 1), .b", '{"b":1}\n1\n'],
      ["b: 0\n", "(.b |= . + 1), .b", '{"b":1}\n1\n'],
      ["b: 0\n", ".b, (.b += 1) | .b", "1\n1\n"],
      ["child: {b: 3}\n", '.child.b, (.child = {"b":4}) | .child.b', "3\n4\n"],
      ["b: 0\n", '.b, (. = {"b":2}) | .b', "0\n2\n"],
      ["b: 0\n", "{} | ((.b = 1), .b)", '{"b":1}\n1\n'],
      ["child: {b: 3}\n", "(.child | .b += 1), .child.b", '{"b":4}\n4\n'],
      ["flag: false\nb: 0\n---\nflag: false\nb: 10\n", "(.flag or (.b += 1)), .b", "true\ntrue\ntrue\ntrue\n2\n12\n"],
    ]) {
      for (const inplace of [false, true]) {
        await shell.exec("cat > /input.yml", {stdin: input});
        const command = `yq ea ${inplace ? "-i" : ""} -ojson -I0 '${expression}' /input.yml`;
        const result = await shell.exec(command);
        assert.deepEqual([result.exitCode, result.stderr], [0, ""], command);
        const output = inplace ? (await shell.exec("cat /input.yml")).stdout : result.stdout;
        assert.equal(output, expected, command);
      }
    }
    const jq = await shell.exec("jq -c '(.b += 1), .b'", {stdin: '{"b":0}'});
    assert.deepEqual([jq.exitCode, jq.stdout, jq.stderr], [0, '{"b":1}\n0\n', ""]);
    assert.equal(shell._companion, null);
  } finally {
    await shell.dispose();
  }
});
