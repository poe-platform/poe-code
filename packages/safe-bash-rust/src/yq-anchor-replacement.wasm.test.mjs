import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import test from "node:test";
import {RustWasmBash} from "./index.js";
const cases = JSON.parse(await readFile(new URL("../../safe-bash-command-yq/src/anchor-replacement-cases.json", import.meta.url), "utf8"));

for (const runtime of ["TypeScript", "Rust"]) test(`${runtime} yq preserves anchors through replacements and saved round trips`, async () => {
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
    for (const item of cases) {
      await shell.exec("cat > /anchors.yaml", {stdin: item.input});
      const args = [...item.args.slice(0, -1), "-i", item.args.at(-1), "/anchors.yaml"].map(arg => `'${arg.replaceAll("'", "'\\''")}'`).join(" ");
      const saved = await shell.exec(`yq ${args}`);
      assert.deepEqual([saved.exitCode, saved.stdout, saved.stderr], [0, "", ""], item.args.join(" "));
      assert.equal((await shell.exec("cat /anchors.yaml")).stdout, item.stdout);
      if (!item.args.at(-1).includes("|")) {
        const json = cases.find(other => other.input === item.input && other.args.at(-1) === item.args.at(-1) && other.args.includes("-ojson"));
        const reloaded = await shell.exec(`yq ${item.args.includes("-ojson") ? "-pjson" : ""} -ojson -I0 . /anchors.yaml`);
        assert.deepEqual([reloaded.exitCode, reloaded.stdout, reloaded.stderr], [0, json.stdout, ""]);
      }
    }
    if (runtime === "Rust") assert.equal(shell._companion, null);
  } finally {await shell.dispose();}
});
