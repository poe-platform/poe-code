import { readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createCommandArguments } from "safe-bash-contracts";
import { createPdftohtmlCommand, runPdftohtmlCli, runPdftohtmlCliSync } from "./index.js";

// Mozilla pdf.js, revision 9e2f31c8438ce32e38c4ef686c4698778315e708,
// test/pdfs/bug1997343.pdf (Apache-2.0).
// SHA256: 759755768fbebf2b4ea36dcaa45520fbf66249d6a5844a5ebeecb62d5dfbb37c.
for (const route of ["retained", "async", "sync"]) for (const xml of [false, true]) {
  test(`preserves numeric table cell positions (${route}, XML=${xml})`, async () => {
    const input = new Uint8Array(readFileSync(new URL("./fixtures/pdfjs-bug1997343.pdf", import.meta.url)));
    const path = xml ? "/output.xml" : "/output.html";
    const args = [...(xml ? ["-xml"] : ["-s", "-noframes"]), "-f", "2", "-l", "2", "-i", "/input.pdf", path];
    let output: string;
    if (route === "retained") {
      const fs = createMemoryFuseFileSystem(); await writeFuseFile(fs, "/input.pdf", input);
      const carrier = createCommandArguments(args);
      const result = await createPdftohtmlCommand().execute({ command: "pdftohtml", args: carrier.args, argumentValues: carrier, cwd: "/", env: { TMPDIR: "/scratch" }, fs: fs,
        stdin: (async function* () {})(), signal: new AbortController().signal,
        stdout: { async write() {} }, stderr: { async write(bytes: Uint8Array) { assert.fail(new TextDecoder().decode(bytes)); } } });
      assert.equal(result.exitCode, 0);
      output = new TextDecoder().decode(await readFuseFile(fs, path));
      assert.deepEqual(await readFuseDirectory(fs, "/scratch"), []);
    } else {
      const files = new Map([["/input.pdf", input]]);
      const result = route === "async" ? await runPdftohtmlCli(args, files) : runPdftohtmlCliSync(args, files);
      assert.equal(result.exitCode, 0); assert.equal(result.stderr, "");
      output = new TextDecoder().decode(files.get(path)!);
      if (!xml) {
        const flowingArgs = ["-f", "2", "-l", "2", "-i", "/input.pdf", "-"];
        const flowing = await (route === "async" ? runPdftohtmlCli : runPdftohtmlCliSync)(flowingArgs, files);
        assert.equal(flowing.exitCode, 0);
        // Native pdftohtml keeps these widely separated cells on consecutive
        // lines; the column gap must not become extra spaces within a row.
        assert.ok(flowing.stdout.includes("This <br/>\n11 <br/>"));
        assert.ok(flowing.stdout.includes("That <br/>\n2 <br/>"));
      }
    }
    for (const [text, left, top] of [["Name", 227, 583], ["Value", 283, 583], ["This", 227, 601], ["11", 304, 601], ["That", 227, 619], ["2", 312, 619]] as const) {
      const position = xml ? `top="${top}" left="${left}"` : `top:${top}px;left:${left}px;`;
      const texts = output.split("\n").filter(line => line.includes(position))
        .map(element => element.slice(element.indexOf(">") + 1, element.lastIndexOf("<")).trim()).filter(Boolean);
      assert.deepEqual(texts, [text], `Visible text at ${position}`);
    }
  });
}

for (const run of [runPdftohtmlCli, runPdftohtmlCliSync]) {
  test(`keeps TOC positions, links and flowing text (${run.name})`, async () => {
    const input = new Uint8Array(readFileSync(new URL("../../pdf-ast/src/fixtures/pdfjs-tagged-toc.pdf", import.meta.url)));
    for (const mode of ["xml", "positioned", "flowing"]) {
      const args = [...(mode === "xml" ? ["-xml"] : mode === "positioned" ? ["-s", "-noframes"] : []), "-f", "1", "-l", "1", "-i", "/input.pdf", "-"];
      const result = await run(args, new Map([["/input.pdf", input]]));
      assert.equal(result.exitCode, 0);
      if (mode === "flowing") assert.ok(result.stdout.includes('<a href="#page1">2.1</a><br/>\n<a href="#page1">Mathematics</a><br/>'));
      else {
        for (const left of [130, 165]) assert.ok(result.stdout.includes(mode === "xml" ? `top="637" left="${left}"` : `top:637px;left:${left}px;`));
        assert.ok(result.stdout.includes('>Mathematics</a>'));
      }
    }
  });
}
