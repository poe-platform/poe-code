import { readFuseDirectory, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { readFile } from "node:fs/promises";
import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createCommandArguments } from "safe-bash-contracts";
import { createPdftohtmlCommand, runPdftohtmlCli } from "./index.js";

for (const retained of [false, true]) test(`extracts visible LibreOffice text as HTML and XML (retained=${retained})`, async () => {
  const bytes = await readFile(new URL("../../pdf-ast/src/fixtures/libreoffice-writer.pdf", import.meta.url));
  for (const xml of [false, true]) for (const hidden of [false, true]) {
    const args = [...(xml ? ["-xml"] : []), ...(hidden ? ["-hidden"] : []), "-i", "-stdout", "/input.pdf"];
    let output: string;
    if (!retained) {
      const result = await runPdftohtmlCli(args, new Map([["/input.pdf", bytes]]));
      assert.equal(result.exitCode, 0); assert.equal(result.stderr, ""); output = result.stdout;
    } else {
      const fs = createMemoryFuseFileSystem(); await writeFuseFile(fs, "/input.pdf", bytes);
      const carrier = createCommandArguments(args), stdout: Uint8Array[] = [], stderr: Uint8Array[] = [];
      const result = await createPdftohtmlCommand().execute({ command: "pdftohtml", args: carrier.args, argumentValues: carrier,
        cwd: "/", env: { TMPDIR: "/scratch" }, fs: fs, signal: new AbortController().signal,
        stdin: (async function* () {})(), stdout: { async write(value) { stdout.push(value.slice()); } },
        stderr: { async write(value) { stderr.push(value.slice()); } } });
      assert.equal(result.exitCode, 0); assert.equal(Buffer.concat(stderr).toString(), "");
      output = Buffer.concat(stdout).toString(); assert.deepEqual(await readFuseDirectory(fs, "/scratch"), []);
    }
    assert.ok(output.includes("Hello from Writer")); assert.ok(output.includes("Second paragraph."));
    if (xml) assert.equal(output.split("<text ").length, 3);
  }
});
