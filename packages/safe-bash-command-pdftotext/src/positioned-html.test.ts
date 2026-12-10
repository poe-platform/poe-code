import { readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import { test } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createCommandArguments } from "safe-bash-contracts";
import { createPdftohtmlCommand, runPdftohtmlCli, runPdftohtmlCliSync } from "./index.js";

for (const route of ["retained", "async", "sync"]) for (const mode of [["-c"], ["-c", "-noframes"], ["-s", "-noframes"]]) {
  test(`positioned HTML preserves font styles, colours and pixel geometry (${route}, ${mode})`, async () => {
    const doc = PdfDocument.create(), first = doc.addPage([595.28, 841.89]);
    first.drawText("Chapter One", { x: 72, y: 760, size: 18, font: "Times-Bold" });
    first.drawText("Body text on page one.", { x: 72, y: 730, size: 12 });
    first.drawText("Red text", { x: 72, y: 700, size: 12, color: { r: 1, g: 0, b: 0 } });
    first.drawText("Red again", { x: 72, y: 670, size: 12, color: { r: 1, g: 0, b: 0 } });
    first.drawText("Long line that must not wrap ".repeat(8), { x: 72, y: 640, size: 12 });
    first.drawText("prefix", { x: 72, y: 600, size: 10, font: "Courier-Bold", color: { r: 0, g: 0, b: 1 } });
    first.drawText(" leading  & <spaces>", { x: 108, y: 600, size: 10, font: "Courier-Oblique" });
    first.drawText("joined", { x: 72, y: 580, size: 10, font: "Courier-Bold" });
    first.drawText("word", { x: 108, y: 580, size: 10, font: "Courier-Oblique" });
    const second = doc.addPage([595.28, 841.89]);
    second.drawText("Italic note", { x: 72, y: 760, size: 10, font: "Helvetica-Oblique", color: { r: 0, g: 0.5, b: 1 } });
    const input = doc.save(), args = [...mode, "-q", "-i", "/input.pdf", "/output.html"];
    const files = new Map([["/input.pdf", input]]);
    let read: (name: string) => Promise<string>;
    if (route === "retained") {
      const fs = createMemoryFuseFileSystem(); await writeFuseFile(fs, "/input.pdf", input);
      const carrier = createCommandArguments(args);
      const result = await createPdftohtmlCommand().execute({ command: "pdftohtml", args: carrier.args, argumentValues: carrier, cwd: "/", env: { TMPDIR: "/scratch" }, fs: fs,
        stdin: (async function* () {})(), signal: new AbortController().signal,
        stdout: { async write() {} }, stderr: { async write(bytes: Uint8Array) { assert.fail(new TextDecoder().decode(bytes)); } } });
      assert.equal(result.exitCode, 0);
      assert.deepEqual(await readFuseDirectory(fs, "/scratch"), []);
      read = async name => new TextDecoder().decode(await readFuseFile(fs, name));
    } else {
      const result = route === "async" ? await runPdftohtmlCli(args, files) : runPdftohtmlCliSync(args, files);
      assert.equal(result.exitCode, 0); assert.equal(result.stderr, "");
      read = async name => new TextDecoder().decode(files.get(name)!);
    }
    const frames = mode.length === 1 && mode[0] === "-c";
    const html = await read(frames ? "/output-1.html" : "/output.html");
    const page2 = frames ? await read("/output-2.html") : html;
    assert.ok(html.includes('id="page1-div" style="position:relative;width:892px;height:1262px;"'));
    assert.ok(html.includes('.ft00{font-size:27px;font-family:"Times";color:#000000;}'));
    assert.ok(html.includes('.ft01{font-size:18px;font-family:"Helvetica";color:#000000;}'));
    assert.ok(html.includes('.ft02{font-size:18px;font-family:"Helvetica";color:#ff0000;}'));
    assert.equal(html.split('.ft02{').length, 2);
    assert.ok(html.includes('top:104px;left:108px;white-space:pre;margin:0;" class="ft00"><b>Chapter One</b>'));
    assert.ok(html.includes('class="ft02">Red text</p>'));
    assert.ok(html.includes('class="ft02">Red again</p>'));
    assert.ok(page2.includes('.ft10{font-size:15px;font-family:"Helvetica";color:#0080ff;}'));
    assert.ok(page2.includes('class="ft10"><i>Italic note</i>'));
    assert.ok(html.includes('<b>prefix</b></p>'));
    assert.ok(html.includes('<i> leading &#160;&amp; &lt;spaces&gt;</i></p>'));
    assert.ok(html.includes('<b>joined</b></p>'));
    assert.ok(html.includes('<i>word</i></p>'));
    assert.ok(!html.includes("white-space:nowrap"));
    assert.ok(html.includes('<a id="page1"></a>'));
    assert.ok(!html.includes('pt;'));
    assert.ok(html.includes('p {margin: 0; padding: 0;}'));
  });
}
