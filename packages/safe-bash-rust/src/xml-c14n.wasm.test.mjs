import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import test from "node:test";
import { RustWasmBash } from "./index.js";
import cases from "../../safe-bash-xml-engine/src/c14n-cases.json" with { type: "json" };

for (const runtime of ["TypeScript", "Rust"]) {
  for (const input of ["stdin", "file"]) {
    for (const { name, xml, mode, expected } of cases) {
      test(`${runtime} xmllint ${input} canonicalization: ${name}`, async () => {
        const { Shell, agentCommands } = await import("@poe-platform/safe-bash");
        const fs = createMemoryFuseFileSystem();
        const shell = runtime === "TypeScript"
          ? new Shell({ fs: fs }).use(agentCommands())
          : new RustWasmBash({ fs, forceNative: true });
        try {
          await writeFuseFile(fs, "/document.xml", new TextEncoder().encode(xml));
          const result = await shell.exec(`xmllint --${mode} ${input === "file" ? "/document.xml" : "-"}`, input === "stdin" ? { stdin: xml } : {});
          assert.deepEqual([result.exitCode, result.stdout, result.stderr], [0, expected, ""]);
          assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/document.xml")), xml);
          if (runtime === "Rust") assert.equal(shell._companion, null);
        } finally {
          await shell.dispose();
        }
      });
    }
  }
}
