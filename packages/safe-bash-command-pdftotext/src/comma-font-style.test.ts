import assert from "node:assert/strict";
import { test } from "node:test";
import { PdfDocument, cosName, dictGet, dictSet } from "@poe-code/pdf-ast";
import { createMemoryFileSystem } from "@poe-code/safe-fs";
import { createCommandArguments } from "safe-bash-contracts";
import { createPdftohtmlCommand, runPdftohtmlCli, runPdftohtmlCliSync } from "./index.js";

for (const route of ["retained", "async", "sync"]) for (const xml of [false, true]) for (const full of [false, true]) {
  test(`comma font styles preserve family, styling and coordinates (${route}, xml=${xml}, full=${full})`, async () => {
    const doc = PdfDocument.create();
    const cases = [
      { name: "Arial,Italic", family: "Arial", text: "<i>Sample</i>" },
      { name: "Arial", family: "Arial", text: "Sample" },
      { name: "Arial,BoldItalic", family: "Arial", text: "<b><i>Sample</i></b>" },
      { name: "Arial,Regular", family: "Arial", text: "Sample" },
      { name: "Family,Other", family: "Family,Other", text: "Sample" },
      { name: 'Odd"\\\n</style>,Italic', family: 'Odd\\"\\\\\\a \\3c /style>', text: "<i>Sample</i>" },
      // Split the comma suffix across the retained formatter's font-name chunks.
      { name: "A".repeat(2045) + ",Italic", family: "A".repeat(2045), text: "<i>Sample</i>" }
    ];
    for (const { name } of cases) {
      const page = doc.addPage([200, 200]);
      page.drawText("Sample", { x: 10, y: 100, size: 12 });
      const fonts = doc.cos.resolveDict(dictGet(page.getResourcesDict()!, "Font"))!;
      dictSet(doc.cos.resolveDict(fonts.entries[0]!.value)!, "BaseFont", cosName(name));
    }
    const input = doc.save();
    const args = [xml ? "-xml" : "-s", "-noframes", "-i", "-zoom", "1", ...(full ? ["-fontfullname"] : []), "/input.pdf", "-"];
    let output = "";
    if (route === "retained") {
      const fs = createMemoryFileSystem(); await fs.writeFile("/input.pdf", input);
      const carrier = createCommandArguments(args);
      const result = await createPdftohtmlCommand().execute({
        command: "pdftohtml", args: carrier.args, argumentValues: carrier, cwd: "/", env: { TMPDIR: "/scratch" }, fs,
        stdin: (async function* () {})(), signal: new AbortController().signal,
        stdout: { async write(bytes) { output += new TextDecoder().decode(bytes); } },
        stderr: { async write(bytes) { assert.fail(new TextDecoder().decode(bytes)); } }
      });
      assert.equal(result.exitCode, 0);
      assert.deepEqual(await fs.readdir("/scratch"), []);
    } else {
      const files = new Map([["/input.pdf", input]]);
      const result = route === "async" ? await runPdftohtmlCli(args, files) : runPdftohtmlCliSync(args, files);
      assert.equal(result.exitCode, 0, result.stderr);
      output = result.stdout;
    }
    for (const [page, { name, family, text }] of cases.entries()) {
      if (xml) {
        const escaped = name.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;");
        assert.ok(output.includes(`family="${escaped}"`), name);
        assert.ok(output.includes(`${text}</text>`), name);
      } else {
        const expected = full ? name.replaceAll("\\", "\\\\").replaceAll('"', '\\"').replaceAll("\n", "\\a ").replaceAll("<", "\\3c ") : family;
        assert.ok(output.includes(`.ft${page}0{font-size:12px;font-family:"${expected}";`), name);
        assert.ok(output.includes(`left:10px;white-space:pre;margin:0;" class="ft${page}0">${text}</p>`), name);
      }
    }
    assert.equal(output.includes("<script>"), false);
  });
}
