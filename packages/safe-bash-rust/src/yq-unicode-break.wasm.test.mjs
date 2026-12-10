import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import test from "node:test";
import {RustWasmBash} from "./index.js";
const cases = JSON.parse(await readFile(new URL("../../safe-bash-command-yq/src/unicode-break-cases.json", import.meta.url), "utf8"));

for (const runtime of ["TypeScript", "Rust"]) test(`${runtime} yq recognizes Unicode line breaks`, async () => {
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
    }
    const input = "a: |\n  one\u0085";
    assert.equal((await shell.exec(`printf '%s' '${input}' > /data.yaml`)).exitCode, 0);
    const saved = await shell.exec("yq -ojson -I0 -i '.' /data.yaml");
    assert.deepEqual([saved.exitCode, saved.stdout, saved.stderr], [0, "", ""]);
    assert.equal((await shell.exec("cat /data.yaml")).stdout, '{"a":"one\\n"}\n');
    const split = await shell.exec(`yq -ojson -I0 -s '"result"' '.'`, {stdin: '|\n  one\n  \u2028'});
    assert.deepEqual([split.exitCode, split.stdout, split.stderr], [0, "", ""]);
    assert.equal((await shell.exec("cat /result.json")).stdout, '"one\\n"\n');
    for (const lineBreak of ["\u0085", "\u2028", "\u2029"]) {
      const input = `a: >\n  one${lineBreak}  two\n`;
      const value = `one${lineBreak === "\u0085" ? " " : lineBreak}two\n`;
      assert.equal((await shell.exec(`printf '%s' '${input}' > /saved.yaml`)).exitCode, 0);
      assert.equal((await shell.exec("yq -i '.' /saved.yaml")).exitCode, 0);
      const saved = await shell.exec("yq -ojson -I0 '.' /saved.yaml");
      const expected = JSON.stringify({a: value}).replaceAll("\u2028", "\\u2028").replaceAll("\u2029", "\\u2029") + "\n";
      assert.deepEqual([saved.exitCode, saved.stdout, saved.stderr], [0, expected, ""]);
      assert.equal((await shell.exec(`yq -s '"saved"' '.'`, {stdin: input})).exitCode, 0);
      const split = await shell.exec("yq -ojson -I0 '.' /saved.yml");
      assert.deepEqual([split.exitCode, split.stdout, split.stderr], [0, expected, ""]);
    }
    if (runtime === "Rust") assert.equal(shell._companion, null);
  } finally {await shell.dispose();}
});
