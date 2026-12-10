import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import test from "node:test";
import {RustWasmBash} from "./index.js";
const cases = JSON.parse(await readFile(new URL("../../safe-bash-command-yq/src/hex-literal-cases.json", import.meta.url), "utf8"));

for (const runtime of ["TypeScript", "Rust"]) test(`${runtime} yq matches native hexadecimal YAML and expressions`, async () => {
  let shell;
  if (runtime === "Rust") shell = new RustWasmBash({cwd: "/", forceNative: true});
  else {
    const { Shell, agentCommands } = await import("@poe-platform/safe-bash");
    shell = new Shell({fs: createMemoryFuseFileSystem()}).use(agentCommands());
  }
  const quote = value => `'${value.replaceAll("'", "'\\''")}'`;
  try {
    for (const item of cases) {
      for (const [path, content] of Object.entries(item.files ?? {})) {
        assert.equal((await shell.exec(`printf %s ${quote(content)} > ${quote(path)}`)).exitCode, 0);
      }
      const args = item.args.map(arg => `'${arg.replaceAll("'", "'\\''")}'`).join(" ");
      const result = await shell.exec(`yq ${args}`, {stdin: item.input});
      assert.deepEqual([result.exitCode, result.stdout, result.stderr], [item.exitCode ?? 0, item.stdout, item.stderr ?? ""], item.args.at(-1));
      for (const [path, expected] of Object.entries(item.expectedFiles ?? {})) {
        const file = await shell.exec(`cat ${quote(path)}`);
        assert.deepEqual([file.exitCode, file.stdout, file.stderr], [0, expected, ""], path);
      }
    }
    assert.equal((await shell.exec("printf 'a: 0x10\\n' > /hex.yml")).exitCode, 0);
    const edit = await shell.exec("yq -i '.a += 1' /hex.yml");
    assert.deepEqual([edit.exitCode, edit.stdout, edit.stderr], [0, "", ""]);
    assert.equal((await shell.exec("cat /hex.yml")).stdout, "a: 0x11\n");
    const split = await shell.exec(`yq -s '"part"' '.a + 1' /hex.yml`);
    assert.deepEqual([split.exitCode, split.stdout, split.stderr], [0, "", ""]);
    assert.equal((await shell.exec("cat /part.yml")).stdout, "0x12\n");
    for (const [source, expected] of [["-0x10", "0x-F"], ["+0x10", "0x11"], ["0XfF", "0x100"], ["0x1_0", "0x11"]]) {
      assert.equal((await shell.exec(`printf 'a: ${source}\\n' > /signed.yml`)).exitCode, 0);
      const update = await shell.exec("yq -i '.a += 1' /signed.yml");
      assert.deepEqual([update.exitCode, update.stdout, update.stderr], [0, "", ""]);
      assert.equal((await shell.exec("cat /signed.yml")).stdout, `a: ${expected}\n`);
    }
    if (runtime === "Rust") assert.equal(shell._companion, null);
  } finally {await shell.dispose();}
});
