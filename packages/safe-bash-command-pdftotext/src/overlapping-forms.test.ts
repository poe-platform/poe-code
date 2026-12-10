import { readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createCommandArguments } from "safe-bash-contracts";
import { createPdftotextCommand, createPdftohtmlCommand, runPdftotextCli, extractPdfToTextBytes, runPdftohtmlCli, runPdftohtmlCliSync } from "./index.js";

for (const control of ["", "-potato-only", "-original-only", "-separated", "-kern300", "-kern300-single", "-kern100", "-duplicate"]) for (const mode of ["logical", "layout", "bbox-layout", "xml", "html", "positioned"]) {
  test(`preserves overlapping Form text${control} in ${mode} on every API`, async () => {
    const input = new Uint8Array(readFileSync(new URL(`../../pdf-ast/src/fixtures/overlapping-forms${control}.pdf`, import.meta.url)));
    const html = mode === "xml" || mode === "html" || mode === "positioned";
    const flags = mode === "logical" ? [] : mode === "html" ? ["-noframes", "-i"] : mode === "positioned" ? ["-c", "-s", "-noframes", "-i"] : [`-${mode}`, ...(html ? ["-hidden", "-i"] : [])];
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
      const text = html || mode === "bbox-layout" ? output.replace(/<[^>]*>/g, " ").replace(/\s+/g, " ") : output;
      for (const phrase of ["Potato", "Original page 4", "Page 7 - blue, 180"]) {
        const absent = ["-kern300", "-kern300-single", "-kern100", "-duplicate"].includes(control) && phrase === "Original page 4"
          || control === "-kern300-single" && phrase !== "Potato"
          || control === "-potato-only" && phrase === "Original page 4"
          || control === "-original-only" && phrase === "Potato";
        assert.equal(text.split(phrase).length - 1, absent ? 0 : 1, output);
      }
    }
  });
}
