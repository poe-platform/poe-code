import assert from "node:assert/strict";
import test from "node:test";
import {RustWasmBash} from "./index.js";
import cases from "../../safe-bash-command-sqlite3/src/once-cases.json" with {type: "json"};

for (const runtime of ["TypeScript", "Rust"]) test(`${runtime} sqlite once matches native scripts`, async () => {
  let shell, fs;
  if (runtime === "Rust") {
    shell = new RustWasmBash({cwd: "/", forceNative: true});
    fs = shell.fs;
  }
  else {
    const {Shell, agentCommands, createMemoryFileSystem} = await import("@poe-platform/safe-bash");
    fs = createMemoryFileSystem();
    shell = new Shell({fs: fs.fuse}).use(agentCommands());
  }
  try {
    for (const item of cases) {
      for (const [path, content] of Object.entries(item.inputs ?? {})) await fs.writeFile(`/${path}`, new TextEncoder().encode(content));
      const result = await shell.exec("sqlite3 :memory:", {stdin: item.input});
      assert.deepEqual([result.exitCode, result.stdout, result.stderr], [0, item.stdout, ""], item.name);
      for (const [path, expected] of Object.entries(item.files)) {
        assert.equal(new TextDecoder().decode(await fs.readFile(`/${path}`)), expected, `${item.name}: ${path}`);
      }
      await assert.rejects(fs.stat("/stdout"), {code: "ENOENT"});
    }
    if (runtime === "Rust") assert.equal(shell._companion, null);
  } finally {await shell.dispose();}
});
