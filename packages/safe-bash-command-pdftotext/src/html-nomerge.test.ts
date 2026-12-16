import assert from "node:assert/strict";
import { test } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { readFuseDirectory, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createCommandArguments } from "safe-bash-contracts";
import { createPdftohtmlCommand, runPdftohtmlCli, runPdftohtmlCliSync } from "./index.js";

// Recorded with Poppler 26.09.0: the first three lines form one paragraph;
// -nomerge splits them. The distant and indented lines stay separate. XML
// implies -nomerge. Native tools are not used by this test.
for (const route of ["retained", "async", "sync"]) for (const mode of ["positioned", "flowing", "xml"]) {
  test(`pdftohtml paragraph merging (${route}, ${mode})`, async () => {
    const document = PdfDocument.create(), page = document.addPage([200, 200]);
    for (const [text, x, y] of [["First line", 10, 160], ["Second line", 10, 148], ["Third line", 10, 136], ["Separate", 10, 100], ["Indented", 40, 88]] as const) {
      page.drawText(text, { x, y, size: 12 });
    }
    const input = document.save(), outputs: string[] = [];
    for (const noMerge of [false, true]) {
      const args = ["-i", "-stdout", ...(mode === "positioned" ? ["-s"] : mode === "xml" ? ["-xml"] : []), ...(noMerge ? ["-nomerge"] : []), "/input.pdf"];
      let stdout = "";
      if (route === "retained") {
        const fs = createMemoryFuseFileSystem(); await writeFuseFile(fs, "/input.pdf", input);
        const carrier = createCommandArguments(args);
        const result = await createPdftohtmlCommand().execute({ command: "pdftohtml", args: carrier.args, argumentValues: carrier, cwd: "/", env: { TMPDIR: "/scratch" }, fs,
          stdin: (async function* () {})(), signal: new AbortController().signal,
          stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
          stderr: { async write(bytes) { assert.fail(new TextDecoder().decode(bytes)); } } });
        assert.equal(result.exitCode, 0);
        assert.deepEqual(await readFuseDirectory(fs, "/scratch"), []);
        assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.pdf", "scratch"]);
      } else {
        const files = new Map([["/input.pdf", input]]);
        const result = route === "async" ? await runPdftohtmlCli(args, files) : runPdftohtmlCliSync(args, files);
        assert.equal(result.exitCode, 0); assert.equal(result.stderr, "");
        assert.deepEqual([...files.keys()], ["/input.pdf"]);
        stdout = result.stdout;
      }
      outputs.push(stdout);
      if (mode === "xml") assert.equal(stdout.split("<text ").length - 1, 5);
      else if (mode === "positioned") {
        assert.equal(stdout.split("<p ").length - 1, noMerge ? 5 : 3);
        assert.ok(stdout.includes(noMerge ? "First line</p>" : "First line<br/>Second line<br/>Third line</p>"));
        assert.ok(stdout.includes("Separate</p>")); assert.ok(stdout.includes("Indented</p>"));
        if (!noMerge) assert.ok(stdout.includes("line-height:18px;"));
      } else assert.ok(stdout.includes(noMerge ? "First line<br/>\nSecond line<br/>\nThird line<br/>" : "First line<br/>Second line<br/>Third line<br/>"));
    }
    if (mode === "xml") assert.equal(outputs[0], outputs[1]);
    else assert.notEqual(outputs[0], outputs[1]);
  });
}
