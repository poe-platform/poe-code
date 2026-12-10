import { readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createCommandArguments } from "safe-bash-contracts";
import { createPdftotextCommand, createPdftohtmlCommand, runPdftotextCli, extractPdfToTextBytes, runPdftohtmlCli, runPdftohtmlCliSync } from "./index.js";

const input = new Uint8Array(readFileSync(new URL("../../pdf-ast/src/fixtures/occupied-column.pdf", import.meta.url)));

for (const mode of ["logical", "layout", "raw", "bbox", "xml", "html"]) {
  test(`preserves occupied right-column rows in ${mode} on every API`, async () => {
    const html = mode === "xml" || mode === "html";
    const flags = mode === "logical" ? [] : mode === "html" ? ["-c", "-s", "-noframes", "-i"] : [`-${mode}`, ...(html ? ["-hidden", "-i"] : [])];
    const outputPath = html ? mode === "xml" ? "/output.xml" : "/output.html" : "/output.txt";
    const args = [...flags, "/input.pdf", outputPath], outputs: string[] = [];
    for (const route of ["sync", "async", "retained"]) {
      if (route === "retained") {
        const fs = createMemoryFuseFileSystem(); await writeFuseFile(fs, "/input.pdf", input);
        const carrier = createCommandArguments(args);
        const result = await (html ? createPdftohtmlCommand() : createPdftotextCommand()).execute({
          command: html ? "pdftohtml" : "pdftotext", args: carrier.args, argumentValues: carrier, cwd: "/", env: { TMPDIR: "/scratch" }, fs: fs,
          stdin: (async function* () {})(), signal: new AbortController().signal,
          stdout: { async write() {} }, stderr: { async write(bytes) { assert.fail(new TextDecoder().decode(bytes)); } },
        });
        assert.equal(result.exitCode, 0);
        outputs.push(new TextDecoder().decode(await readFuseFile(fs, outputPath)));
        assert.deepEqual(await readFuseDirectory(fs, "/scratch"), []);
      } else {
        const files = new Map<string, Uint8Array>([["/input.pdf", input]]);
        if (html) {
          const result = await (route === "sync" ? runPdftohtmlCliSync : runPdftohtmlCli)(args, files);
          assert.equal(result.exitCode, 0, result.stderr);
          outputs.push(new TextDecoder().decode(files.get(outputPath)!));
        } else {
          const result = route === "sync" ? extractPdfToTextBytes(input, flags) : await runPdftotextCli([...flags, "/input.pdf", "-"], files);
          assert.equal(result.exitCode, 0, result.stderr);
          outputs.push(result.output);
        }
      }
    }
    assert.equal(outputs[1], outputs[0]);
    assert.equal(outputs[2], outputs[0]);
    for (const output of outputs) {
      if (mode === "bbox") {
        for (const word of ["tudin", "tas", "last"]) assert.ok(output.includes(`>${word}</word>`), output);
      } else if (html) {
        const elements = output.split(mode === "xml" ? "</text>" : "</p>");
        assert.ok(elements.some(element => element.includes("tas line") && !element.includes("last line")), output);
        assert.ok(elements.some(element => element.includes("last line") && !element.includes("tas line")), output);
        assert.ok(output.includes("tudin line"), output);
      } else {
        const rows = output.split("\n").map(row => row.trim());
        assert.ok(rows.some(row => row.endsWith("tas line")), output);
        assert.ok(rows.includes("last line"), output);
        assert.ok(rows.findIndex(row => row.endsWith("tas line")) < rows.indexOf("last line"), output);
        assert.ok(output.includes("tudin line"), output);
      }
    }
  });
}
