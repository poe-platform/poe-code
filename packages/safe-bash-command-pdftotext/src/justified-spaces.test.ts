import { readFuseDirectory, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import { test } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createCommandArguments } from "safe-bash-contracts";
import { createPdftohtmlCommand, runPdftohtmlCli, runPdftohtmlCliSync } from "./index.js";

for (const route of ["retained", "async", "sync"]) for (const xml of [false, true]) for (const wordSpacing of [0, 4]) {
  test(`justified source spaces stay exact (${route}, XML=${xml}, Tw=${wordSpacing})`, async () => {
    const doc = PdfDocument.create(), page = doc.addPage([400, 200]);
    page.drawText("A", { x: 10, y: 100, size: 12, font: "Courier" });
    page.drawText("F", { x: 220, y: 100, size: 12, font: "Courier-Oblique" });
    page.setRawContentStream(`BT /F1 12 Tf ${wordSpacing} Tw 10 100 Td (one two  three) Tj
      /F2 12 Tf 1 0 0 1 220 100 Tm ( F) Tj
      /F1 12 Tf 1 0 0 1 10 70 Tm [(gap) -300 (only)] TJ ET`);
    const input = doc.save(), args = [...(xml ? ["-xml"] : ["-s", "-noframes"]), "-i", "/input.pdf", "-"];
    let output: string;
    if (route === "retained") {
      const fs = createMemoryFuseFileSystem(); await writeFuseFile(fs, "/input.pdf", input);
      const carrier = createCommandArguments(args), chunks: Uint8Array[] = [];
      const result = await createPdftohtmlCommand().execute({
        command: "pdftohtml", args: carrier.args, argumentValues: carrier, cwd: "/", env: { TMPDIR: "/scratch" }, fs: fs,
        stdin: (async function* () {})(), signal: new AbortController().signal,
        stdout: { async write(bytes) { chunks.push(bytes.slice()); } },
        stderr: { async write(bytes) { assert.fail(new TextDecoder().decode(bytes)); } }
      });
      assert.equal(result.exitCode, 0);
      output = new TextDecoder().decode(Buffer.concat(chunks));
      assert.deepEqual(await readFuseDirectory(fs, "/scratch"), []);
    } else {
      const result = await (route === "async" ? runPdftohtmlCli : runPdftohtmlCliSync)(args, new Map([["/input.pdf", input]]));
      assert.equal(result.exitCode, 0); assert.equal(result.stderr, ""); output = result.stdout;
    }
    const text = output.split("\n").find(line => line.includes(">one"));
    assert.ok(text?.includes(xml ? '>one two  three</text>' : '>one two &#160;three</p>'), output);
    assert.ok(text?.includes(xml ? `top="139" left="15" width="${wordSpacing ? 169 : 151}" height="14"` : 'top:139px;left:15px;'));
    const italic = output.split("\n").find(line => line.includes("<i> F</i>"));
    assert.ok(italic?.includes(xml ? 'top="139" left="330"' : 'top:139px;left:330px;'), output);
    // Inferred gaps keep separate positions; source spaces above stay in one run.
    for (const [word, left] of [['gap', 15], ['only', 53]] as const) {
      const run = output.split('\n').find(line => line.includes(xml ? `>${word}</text>` : `>${word}</p>`));
      assert.ok(run?.includes(xml ? `left="${left}"` : `left:${left}px;`), output);
    }
  });
}
