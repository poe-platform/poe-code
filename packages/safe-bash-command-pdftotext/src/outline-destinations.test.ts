import assert from "node:assert/strict";
import { test } from "node:test";
import { PdfDocument, cosArray, cosDict, cosName, cosRef, cosString, dictSet } from "@poe-code/pdf-ast";
import { createMemoryFileSystem } from "@poe-code/safe-fs";
import { createCommandArguments } from "safe-bash-contracts";
import { createPdftohtmlCommand, runPdftohtmlCli, runPdftohtmlCliSync } from "./index.js";

for (const destination of ["none", "explicit", "legacy", "tree", "action", "missing-name", "missing-page"] as const) {
  for (const xml of [false, true]) {
    test(`pdftohtml preserves informational outline headings (${destination}, ${xml ? "XML" : "HTML"})`, async () => {
      const doc = PdfDocument.create(); doc.addPage([100, 100]);
      const catalog = doc.cos.resolveDict(doc.cos.rootRef)!;
      const target = cosArray([doc.getPage(0).ref, cosName("Fit")]);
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
      dictSet(catalog, "Outlines", cosDict({ First: cosDict({ Title: cosString("Heading"), First: children[0]! }) }));
      const input = doc.save(), original = input.slice(), path = xml ? "/view.xml" : "/view.html";
      const args = [...(xml ? ["-xml"] : ["-c", "-s", "-noframes"]), "-i", "-q", "/input.pdf", path];
      const fs = createMemoryFileSystem(); await fs.writeFile("/input.pdf", input);
      const carrier = createCommandArguments(args);
      const result = await createPdftohtmlCommand().execute({
        command: "pdftohtml", args: carrier.args, argumentValues: carrier, cwd: "/", env: { TMPDIR: "/scratch" }, fs,
        stdin: (async function* () {})(), signal: new AbortController().signal,
        stdout: { async write() {} }, stderr: { async write(bytes) { assert.fail(new TextDecoder().decode(bytes)); } }
      });
      assert.equal(result.exitCode, 0);
      assert.deepEqual(await fs.readFile("/input.pdf"), original);
      assert.deepEqual(await fs.readdir("/scratch"), []);
      const outputs = [new TextDecoder().decode(await fs.readFile(path))];
      for (const run of [runPdftohtmlCli, runPdftohtmlCliSync]) {
        const files = new Map([["/input.pdf", input]]);
        const result = await run(args, files);
        assert.equal(result.exitCode, 0, result.stderr); assert.equal(result.stderr, "");
        assert.deepEqual(files.get("/input.pdf"), original);
        outputs.push(new TextDecoder().decode(files.get(path)));
      }
      const navigable = ["explicit", "legacy", "tree", "action"].includes(destination);
      const targetTitle = "Target &amp; details";
      const expected = xml
        ? `  <outline>\n    <item>Heading</item>\n    <outline>\n      <item>Before</item>\n      <item${navigable ? ' page="1"' : ""}>${targetTitle}</item>\n      <item>After</item>\n      <item>Fourth</item>\n      <item>Fifth</item>\n    </outline>\n  </outline>\n`
        : `<ul>\n<li>Heading\n<ul>\n<li>Before\n</li>\n<li>${navigable ? `<a href="#1">${targetTitle}</a>` : targetTitle}\n</li>\n<li>After\n</li>\n<li>Fourth\n</li>\n<li>Fifth\n</li>\n</ul>\n</li>\n</ul>\n`;
      for (const output of outputs) assert.ok(output.includes(expected), output);
      assert.deepEqual(input, original);
    });
  }
}
