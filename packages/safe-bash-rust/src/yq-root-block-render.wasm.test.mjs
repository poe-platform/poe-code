import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import test from "node:test";
import {RustWasmBash} from "./index.js";
const cases = JSON.parse(await readFile(new URL("../../safe-bash-command-yq/src/root-block-render-cases.json", import.meta.url), "utf8"));

for (const runtime of ["TypeScript", "Rust"]) test(`${runtime} yq preserves literal and folded block presentation`, async () => {
  let shell;
  if (runtime === "Rust") shell = new RustWasmBash({cwd: "/", forceNative: true});
  else {
    const { Shell, agentCommands } = await import("@poe-platform/safe-bash");
    shell = new Shell({fs: createMemoryFuseFileSystem()}).use(agentCommands());
  }
  try {
    for (const item of cases) {
      const args = item.args.map(arg => `'${arg.replaceAll("'", "'\\''")}'`).join(" ");
      const result = await shell.exec(`yq ${args}`, {stdin: item.input});
      assert.deepEqual([result.exitCode, result.stdout, result.stderr], [item.exitCode, item.stdout, item.stderr], `${item.args.join(" ")} on ${item.input}`);
      if (item.args.length === 2 && item.args[1] === ".") {
        const input = item.input.replaceAll("'", "'\\''");
        const saved = await shell.exec(`printf '%s' '${input}' > /block.yaml; yq --unwrapScalar=false -i '.' /block.yaml; cat /block.yaml`);
        assert.deepEqual([saved.exitCode, saved.stdout, saved.stderr], [item.exitCode, item.stdout, item.stderr], `saved ${item.input}`);
        const original = await shell.exec("yq -ojson -I0 .", {stdin: item.input});
        const reopened = await shell.exec("yq -ojson -I0 . /block.yaml");
        assert.deepEqual([reopened.exitCode, reopened.stdout, reopened.stderr], [original.exitCode, original.stdout, original.stderr]);
      }
    }
    for (const [input, rawOutput] of [['|- # note\n  hello\n  world\n', 'hello\nworld\n'], ['!custom >+ # note\n  hello\n\n', 'hello\n\n\n'], ['!!str |2 # note\n    \n', '  \n\n']]) {
      assert.equal((await shell.exec(`printf '%s' '${input}' > /block.yaml`)).exitCode, 0);
      const saved = await shell.exec("yq --unwrapScalar=false -i '.' /block.yaml");
      assert.deepEqual([saved.exitCode, saved.stdout, saved.stderr], [0, "", ""]);
      assert.equal((await shell.exec("cat /block.yaml")).stdout, input);
      const before = await shell.exec("yq -o=json '.'", {stdin: input});
      const after = await shell.exec("yq -o=json '.' /block.yaml");
      assert.deepEqual([after.exitCode, after.stdout, after.stderr], [before.exitCode, before.stdout, before.stderr]);
      const raw = await shell.exec("yq '.'", {stdin: input});
      assert.deepEqual([raw.exitCode, raw.stdout, raw.stderr], [0, rawOutput, ""]);
    }
    const input = 'a: &value >-\n  one two\n\n  three\nb: *value\n';
    assert.equal((await shell.exec(`printf '%s' '${input}' > /data.yaml`)).exitCode, 0);
    const saved = await shell.exec("yq -i '.' /data.yaml");
    assert.deepEqual([saved.exitCode, saved.stdout, saved.stderr], [0, "", ""]);
    assert.equal((await shell.exec("cat /data.yaml")).stdout, input);
    const split = await shell.exec(`yq --unwrapScalar=false -s '"result"' '.a' /data.yaml`);
    assert.deepEqual([split.exitCode, split.stdout, split.stderr], [0, "", ""]);
    assert.equal((await shell.exec("cat /result.yml")).stdout, '&value >-\n  one two\n\n  three\n');
    const spaced = '- |\n  keep  \n  - \n-\n';
    assert.equal((await shell.exec(`printf '%s' '${spaced}' > /spaces.yaml`)).exitCode, 0);
    const spaces = await shell.exec("yq -i '.' /spaces.yaml");
    assert.deepEqual([spaces.exitCode, spaces.stdout, spaces.stderr], [0, "", ""]);
    assert.equal((await shell.exec("cat /spaces.yaml")).stdout, spaced);
    if (runtime === "Rust") assert.equal(shell._companion, null);
  } finally {await shell.dispose();}
});
