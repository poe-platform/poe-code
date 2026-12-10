import { mkdirFusePath, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import { test } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createCommandArguments } from "safe-bash-contracts";
import { createPdftohtmlCommand, runPdftohtmlCli, runPdftohtmlCliSync } from "./index.js";

const cases = [
  { output: ["out"], flags: [], names: ["out-html.html", "outs.html"] },
  { output: [], flags: [], names: ["two-html.html", "twos.html"] },
  { output: ["out.html"], flags: [], names: ["out-html.html", "outs.html"] },
  { output: ["out.HTML"], flags: [], names: ["out-html.html", "outs.html"] },
  { output: ["out.xml"], flags: [], names: ["out.xml-html.html", "out.xmls.html"] },
  { output: ["sub/report.html"], flags: ["-f", "2", "-l", "2"], names: ["sub/report-html.html", "sub/reports.html"] },
  { output: ["out"], flags: ["-noframes"], names: ["out.html"] },
  { output: ["out"], flags: ["-xml"], names: ["out.xml"] },
  { output: ["out"], flags: ["-c"], names: ["out-html.html"] },
  { output: ["out"], flags: ["-stdout"], names: [] },
  { output: ["-"], flags: [], names: [] }
];

for (const route of ["retained", "async", "sync"]) for (const { output, flags, names } of cases) {
  test(`single HTML filenames (${route}, ${[...flags, ...output].join(" ") || "default"})`, async () => {
    const doc = PdfDocument.create();
    for (const text of ["First page", "Second page"]) doc.addPage().drawText(text, { x: 20, y: 100 });
    const input = doc.save(), files = new Map([["two.pdf", input]]);
    const args = ["-q", "-s", "-i", ...flags, "two.pdf", ...output];
    let stdout: string;
    if (route === "retained") {
      const fs = createMemoryFuseFileSystem(); await writeFuseFile(fs, "/two.pdf", input); await mkdirFusePath(fs, "/sub");
      const carrier = createCommandArguments(args), chunks: Uint8Array[] = [];
      const result = await createPdftohtmlCommand().execute({
        command: "pdftohtml", args: carrier.args, argumentValues: carrier, cwd: "/", env: { TMPDIR: "/scratch" }, fs: fs,
        stdin: (async function* () {})(), signal: new AbortController().signal,
        stdout: { async write(bytes: Uint8Array) { chunks.push(bytes.slice()); } },
        stderr: { async write(bytes: Uint8Array) { assert.fail(new TextDecoder().decode(bytes)); } }
      });
      assert.equal(result.exitCode, 0);
      stdout = Buffer.concat(chunks).toString();
      for (const dir of ["", "sub/"]) for (const entry of await readFuseDirectory(fs, "/" + dir)) {
        if (new TextDecoder().decode(entry.name).endsWith(".html") || new TextDecoder().decode(entry.name).endsWith(".xml")) files.set(dir + new TextDecoder().decode(entry.name), await readFuseFile(fs, "/" + dir + new TextDecoder().decode(entry.name)));
      }
      assert.deepEqual(await readFuseFile(fs, "/two.pdf"), input);
      assert.deepEqual(await readFuseDirectory(fs, "/scratch"), []);
    } else {
      const result = route === "async" ? await runPdftohtmlCli(args, files) : runPdftohtmlCliSync(args, files);
      assert.equal(result.exitCode, 0, result.stderr);
      assert.equal(result.stderr, ""); stdout = result.stdout;
    }
    assert.deepEqual([...files.keys()].sort(), ["two.pdf", ...names].sort());
    const html = names.length ? new TextDecoder().decode(files.get(names[0]!)) : stdout;
    assert.ok(html.includes("Second page"));
    assert.equal(html.includes("First page"), !flags.includes("-f"));
    assert.equal(html.includes('<div class="page"'), !flags.includes("-xml"));
    if (names.length) assert.equal(stdout, "");
    if (names.length === 2) {
      const companion = new TextDecoder().decode(files.get(names[1]!));
      assert.ok(companion.includes("<body>"));
      assert.ok(companion.includes("</html>"));
      assert.ok(!companion.includes("First page"));
      assert.ok(!companion.includes("Second page"));
    }
  });
}

test("single HTML keeps image filenames relative to the requested output base", () => {
  const doc = PdfDocument.create(), page = doc.addPage();
  page.drawImage(doc.embedRgbImage(1, 1, new Uint8Array([255, 0, 0])), { x: 0, y: 0, width: 8, height: 8 });
  const files = new Map([["input.pdf", doc.save()]]);
  assert.equal(runPdftohtmlCliSync(["-s", "input.pdf", "sub/report.html"], files).exitCode, 0);
  assert.deepEqual([...files.keys()].sort(), ["input.pdf", "sub/report-html.html", "sub/report001.png", "sub/reports.html"]);
  assert.ok(new TextDecoder().decode(files.get("sub/report-html.html")).includes('src="report001.png"'));
});
