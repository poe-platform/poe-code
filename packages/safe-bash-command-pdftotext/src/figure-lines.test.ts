import { readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { PdfDocument } from "@poe-code/pdf-ast";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createCommandArguments } from "safe-bash-contracts";
import { createPdftotextCommand, createPdftohtmlCommand, runPdftotextCli, extractPdfToTextBytes, runPdftohtmlCli, runPdftohtmlCliSync } from "./index.js";

function figurePdf(): Uint8Array {
  const document = PdfDocument.create(), page = document.addPage([612, 792]);
  page.drawText("A", { x: 150, y: 547.0955, size: 99.08 });
  for (const [text, y, size] of [
    ["References", 567.599, 14.3462],
    ["[1] Taco Hoekwater. LuaTEX. TUGboat,", 545.768, 9.96264],
    ["28(3):312–313, 2007.", 533.813, 9.96264],
    ["[2] Don Knuth. Comments on quality in", 513.888, 9.96264],
  ] as const) page.drawText(text, { x: 302, y, size });
  return document.save();
}
const inputs = [
  ["synthetic", figurePdf()],
  ["original", new Uint8Array(readFileSync(new URL("../../pdf-ast/src/fixtures/pdfjs-tagged-toc.pdf", import.meta.url)))],
  ["small figure", new Uint8Array(readFileSync(new URL("../../pdf-ast/src/fixtures/pdfjs-tagged-toc-small-a.pdf", import.meta.url)))],
] as const;

for (const [fixture, input] of inputs) for (const mode of ["logical", "layout", "bbox", "xml", "html"]) {
  test(`preserves reference lines beside large figure text in ${mode} on every API (${fixture})`, async () => {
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
    for (const output of outputs) {
      if (mode === "bbox") {
        for (const word of ["References", "[1]", "Hoekwater.", "[2]", "Knuth.", "A"]) assert.ok(output.includes(`>${word}</word>`), word);
      } else {
        const text = output.replaceAll(/<[^>]*>/g, "").replaceAll("&#160;", " ");
        for (const line of ["References", "[1] Taco Hoekwater. LuaTEX. TUGboat,", "28(3):312–313, 2007.", "[2] Don Knuth. Comments on quality in"]) assert.ok(text.replaceAll(/\s+/g, "").includes(line.replaceAll(/\s+/g, "")), line);
        assert.ok(text.split(/\s+/).includes("A"));
        if (mode === "layout") {
          const references = ["References", "[1] Taco Hoekwater. LuaTEX. TUGboat,", "28(3):312–313, 2007.", "[2] Don Knuth. Comments on quality in", ...(fixture === "synthetic" ? [] : ["publishing. TUGboat, 5(1):67–67, May 1984."])];
          const rows = output.split("\n").map(row => row.trim().split(/\s+/).join(" "));
          const positions = references.map(line => rows.findIndex(row => row.endsWith(line)));
          assert.ok(positions.every(position => position >= 0), output);
          assert.deepEqual(positions, [...positions].sort((a, b) => a - b));
          assert.equal(new Set(positions).size, references.length);
          for (const position of positions) assert.equal(references.filter(line => rows[position]!.includes(line)).length, 1);
        }
      }
    }
  });
}
