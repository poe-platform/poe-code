import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { RustWasmBash } from "./index.js";
import cases from "../../safe-bash-pager-engine/src/more-banner-cases.json" with { type: "json" };

test("Rust WASM more preserves captured filename banners and stdin", async () => {
  const fs = createMemoryFuseFileSystem();
  for (const [file, input] of Object.entries({ "data.txt": "alpha\nbeta\n", "second.txt": "gamma\n", "empty.txt": "" })) {
    await writeFuseFile(fs, `/${file}`, Buffer.from(input));
  }
  const shell = new RustWasmBash({ fs, cwd: "/", forceNative: true });
  try {
    for (const { args, stdout } of cases) {
      const result = await shell.exec(`more ${args.join(" ")}`, { stdin: "alpha\nbeta\n" });
      assert.deepEqual([result.exitCode, result.stdout, result.stderr], [0, stdout, ""], args.join(" "));
    }
    const input = Buffer.from([255, 0, 10, 10, 10, 128]);
    await writeFuseFile(fs, "/binary", input);
    for (const [flags, body] of [["", input], ["-s", Buffer.from([255, 0, 10, 10, 128])]]) {
      const result = await shell.exec(`more ${flags} binary >output`);
      assert.deepEqual([result.exitCode, result.stderr], [0, ""]);
      assert.deepEqual(Buffer.from(await readFuseFile(fs, "/output")), Buffer.concat([
        Buffer.from("::::::::::::::\nbinary\n::::::::::::::\n"), body,
      ]));
    }
    const exact = await shell.exec("more binary", { limits: { maxInputBytes: input.length } });
    assert.equal(exact.exitCode, 0);
    await assert.rejects(shell.exec("more binary binary", { limits: { maxInputBytes: input.length } }), { name: "ShellLimitError", limit: "maxInputBytes" });
    assert.equal(shell._companion, null);
  } finally { await shell.dispose(); }
});
