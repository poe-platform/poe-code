import { readFuseFile, statFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import test from "node:test";
import {RustWasmBash} from "./index.js";
import cases from "../../safe-bash-command-sqlite3/src/once-cases.json" with {type: "json"};

test(`Rust sqlite once matches native scripts`, async () => {
  const shell = new RustWasmBash({cwd: "/", forceNative: true});
  const fs = shell.fs;
  try {
    for (const item of cases) {
      for (const [path, content] of Object.entries(item.inputs ?? {})) await writeFuseFile(fs, `/${path}`, new TextEncoder().encode(content));
      const result = await shell.exec("sqlite3 :memory:", {stdin: item.input});
      assert.deepEqual([result.exitCode, result.stdout, result.stderr], [0, item.stdout, ""], item.name);
      for (const [path, expected] of Object.entries(item.files)) {
        assert.equal(new TextDecoder().decode(await readFuseFile(fs, `/${path}`)), expected, `${item.name}: ${path}`);
      }
      await assert.rejects(statFusePath(fs, "/stdout"), {code: "ENOENT"});
    }
    assert.equal(shell._companion, null);
  } finally {await shell.dispose();}
});
