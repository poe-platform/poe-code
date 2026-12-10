import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import test from "node:test";
import { RustWasmBash } from "./index.js";
import { Shell, agentCommands } from "@poe-platform/safe-bash";

const cases = [
  ["<r><!--memo--></r>", "count(/r[.//. = \"memo\"])", "1"],
  ["<r><?pi body?></r>", "count(/r[.//. = \"body\"])", "1"],
  ["<r><!--mémo 🚲--></r>", "count(/r[.//. = \"mémo 🚲\"])", "1"],
  ["<r><?pi body  tail?></r>", "count(/r[.//. = \"body  tail\"])", "1"],
  ["<r>A<!--memo--><?pi body?>B</r>", "string(/r)", "AB"],
  ["<r><a>body</a></r>", "count(/r[.//. = \"body\"])", "1"],
  ["<r><!--mémo 🚲--></r>", "string((/r//.)[2])", "mémo 🚲"],
  ["<r><?pi body  tail ?></r>", "string((/r//.)[2])", "body  tail "],
  ["<r><!----></r>", "string((/r//.)[2])", ""],
  ["<r><?pi?></r>", "string((/r//.)[2])", ""],
  ["<r>A<!--memo--><?pi body?>B</r>", "string((//.)[1])", "AB"],
  ["<r><?pi body?></r>", "string((//.)[name()=\"pi\"])", "body"],
  ["<r><?pi   body  tail ?></r>", "string((/r//.)[2])", "body  tail "],
];
for (const runtime of ["TypeScript", "Rust"]) for (const input of ["stdin", "file"]) {
  for (const [xml, query, expected] of cases) {
    test(`${runtime} ${input}: ${xml} ${query}`, { skip: !WebAssembly.Suspending }, async () => {
      const fs = createMemoryFuseFileSystem();
      const shell = runtime === "TypeScript" ? new Shell({ fs: fs }).use(agentCommands())
        : new RustWasmBash({ fs, forceNative: true });
      try {
        await writeFuseFile(fs, "/document.xml", new TextEncoder().encode(xml));
        const result = await shell.exec(`xmllint --xpath '${query}' ${input === "file" ? "/document.xml" : "-"}`, input === "stdin" ? { stdin: xml } : {});
        assert.equal(result.exitCode, 0, result.stderr);
        assert.equal(result.stderr, "");
        assert.equal(result.stdout, expected + "\n");
        assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/document.xml")), xml);
        if (runtime === "Rust") assert.equal(shell._companion, null);
      } finally { await shell.dispose(); }
    });
  }
}
