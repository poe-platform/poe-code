import assert from "node:assert/strict";
import test from "node:test";
import {readFile} from "node:fs/promises";
import {RustWasmBash} from "./index.js";
const cases = JSON.parse(await readFile(new URL("../../safe-bash-command-yq/src/match-span-cases.json", import.meta.url), "utf8"));

test("Rust yq matches native UTF-8 match spans", async () => {
  const shell = new RustWasmBash({cwd: "/", forceNative: true});
  try {
    for (const item of cases) {
      const args = item.args.map(arg => `'${arg.replaceAll("'", "'\\''")}'`).join(" ");
      const result = await shell.exec(`yq ${args}`, {stdin: item.input});
      assert.deepEqual([result.exitCode, result.stdout, result.stderr], [item.exitCode ?? 0, item.stdout, item.stderr ?? ""], item.args.at(-1));
    }
    const jq = await shell.exec(`jq -nc '"é😀" | match("(😀)(a)?")'`);
    assert.deepEqual([jq.exitCode, jq.stderr], [0, ""]);
    assert.deepEqual(JSON.parse(jq.stdout), {
      offset: 1, length: 1, string: "😀",
      captures: [
        {offset: 1, length: 1, string: "😀", name: null},
        {offset: -1, length: 0, string: null, name: null},
      ],
    });
    assert.equal(shell._companion, null);
  } finally {await shell.dispose();}
});
