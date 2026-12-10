import { readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import { test } from "node:test";
import { PdfDocument, cosArray, cosDict, cosName, cosRef, cosString, dictSet } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createCommandArguments } from "safe-bash-contracts";
import { createPdftohtmlCommand, runPdftohtmlCli, runPdftohtmlCliSync } from "./index.js";

for (const destination of ["no-outline", "none", "explicit", "legacy", "tree", "action", "missing-name", "missing-page"] as const) {
  for (const mode of ["HTML", "XML", "frames", "frames-stdout", "simple", "simple-noframes"] as const) {
    const xml = mode === "XML", framed = mode.startsWith("frames"), simple = mode === "simple";
    test(`pdftohtml preserves informational outline headings (${destination}, ${mode})`, async () => {
      const doc = PdfDocument.create(); doc.addPage([100, 100]); doc.addPage([100, 100]);
      const catalog = doc.cos.resolveDict(doc.cos.rootRef)!;
      const target = cosArray([doc.getPage(1).ref, cosName("Fit")]);
      const children = ["Before", "Target & details", "After", "Fourth", "Fifth"].map(title => doc.cos.allocateObject(cosDict({ Title: cosString(title) })));
      for (let i = 0; i < children.length - 1; i++) dictSet(doc.cos.resolveDict(children[i])!, "Next", children[i + 1]!);
      const child = doc.cos.resolveDict(children[1])!;
      if (destination === "explicit") dictSet(child, "Dest", target);
      if (destination === "action") dictSet(child, "A", cosDict({ S: cosName("GoTo"), D: target }));
      if (destination === "legacy") {
        dictSet(catalog, "Dests", cosDict({ chapter: cosDict({ D: target }) }));
        dictSet(child, "Dest", cosName("chapter"));
      }
      if (destination === "tree") {
        dictSet(catalog, "Names", cosDict({ Dests: cosDict({ Kids: cosArray([cosDict({ Names: cosArray([cosString("chapter"), cosDict({ D: target })]) })]) }) }));
        dictSet(child, "Dest", cosString("chapter"));
      }
      if (destination === "missing-name") dictSet(child, "Dest", cosName("absent"));
      if (destination === "missing-page") dictSet(child, "Dest", cosArray([cosRef(9999), cosName("Fit")]));
      if (destination !== "no-outline") dictSet(catalog, "Outlines", cosDict({ First: cosDict({ Title: cosString("Heading"), First: children[0]! }) }));
      const input = doc.save(), original = input.slice(), path = xml ? "/view & title.xml" : framed ? "/view & title-outline.html" : simple ? "/view & titles.html" : "/view & title.html";
      const args = [...(simple ? [] : mode === "simple-noframes" ? ["-noframes"] : xml ? ["-xml"] : framed ? ["-c", ...(mode === "frames-stdout" ? ["-stdout"] : [])] : ["-c", "-s", "-noframes"]), "-i", "-q", "-f", "2", "/input.pdf", xml ? "/view & title.xml" : "/view & title.html"];
      const fs = createMemoryFuseFileSystem(); await writeFuseFile(fs, "/input.pdf", input);
      const carrier = createCommandArguments(args);
      const result = await createPdftohtmlCommand().execute({
        command: "pdftohtml", args: carrier.args, argumentValues: carrier, cwd: "/", env: { TMPDIR: "/scratch" }, fs: fs,
        stdin: (async function* () {})(), signal: new AbortController().signal,
        stdout: { async write() {} }, stderr: { async write(bytes) { assert.fail(new TextDecoder().decode(bytes)); } }
      });
      assert.equal(result.exitCode, 0);
      assert.deepEqual(await readFuseFile(fs, "/input.pdf"), original);
      assert.deepEqual(await readFuseDirectory(fs, "/scratch"), []);
      if (framed || simple) assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/view & title_ind.html")).includes(`href="${simple ? "view &amp; titles.html#outline" : "view &amp; title-outline.html"}" target="contents">Outline</a>`), destination !== "no-outline");
      const outputs = [new TextDecoder().decode(await readFuseFile(fs, framed && destination === "no-outline" ? "/view & title-2.html" : path))];
      for (const run of [runPdftohtmlCli, runPdftohtmlCliSync]) {
        const files = new Map([["/input.pdf", input]]);
        const result = await run(args, files);
        assert.equal(result.exitCode, 0, result.stderr); assert.equal(result.stderr, "");
        assert.deepEqual(files.get("/input.pdf"), original);
        if (framed || simple) assert.equal(new TextDecoder().decode(files.get("/view & title_ind.html")).includes(`href="${simple ? "view &amp; titles.html#outline" : "view &amp; title-outline.html"}" target="contents">Outline</a>`), destination !== "no-outline");
        if (destination === "no-outline") assert.ok(!files.has("/view & title-outline.html"));
        outputs.push(new TextDecoder().decode(files.get(framed && destination === "no-outline" ? "/view & title-2.html" : path)));
      }
      const navigable = ["explicit", "legacy", "tree", "action"].includes(destination);
      const targetTitle = "Target &amp; details";
      const expected = xml
        ? `  <outline>\n    <item>Heading</item>\n    <outline>\n      <item>Before</item>\n      <item${navigable ? ' page="2"' : ""}>${targetTitle}</item>\n      <item>After</item>\n      <item>Fourth</item>\n      <item>Fifth</item>\n    </outline>\n  </outline>\n`
        : `<ul>\n<li>Heading\n<ul>\n<li>Before\n</li>\n<li>${navigable ? `<a href="${framed ? "view &amp; title-2.html#2" : "#2"}"${framed ? ' target="contents"' : ""}>${targetTitle}</a>` : targetTitle}\n</li>\n<li>After\n</li>\n<li>Fourth\n</li>\n<li>Fifth\n</li>\n</ul>\n</li>\n</ul>\n`;
      for (const output of outputs) {
        if (destination === "no-outline") assert.ok(!output.includes(xml ? "<outline>" : "Document Outline"));
        else assert.ok(output.includes(expected), output);
      }
      if (framed && destination === "no-outline") assert.ok(!(await readFuseDirectory(fs, "/")).some(entry => new TextDecoder().decode(entry.name) === "view & title-outline.html"));
      assert.deepEqual(input, original);
    });
  }
}
