import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { createMemoryFuseFileSystem, writeFuseFile, mkdirFusePath, readFuseFile } from "@poe-code/safe-fs/core";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, readZipArchiveEntries, runSofficeCli, runSofficeFileCli } from "./index.js";

const original = new Uint8Array(readFileSync(new URL("../../xlsx-ast/src/fixtures/vml-textbox-breaks.xlsx", import.meta.url)));
for (const route of ["command", "file", "bytes"]) for (const format of ["xlsx", "pdf"]) {
  for (const malformedSheet of [false, true]) it(`converts VML HTML breaks (${route}, ${format}, malformed sheet: ${malformedSheet})`, async () => {
    let input: Uint8Array = original;
    if (malformedSheet) {
      const parts = readZipArchiveEntries(input), path = "xl/worksheets/sheet1.xml";
      const xml = new TextDecoder().decode(parts.get(path));
      parts.set(path, new TextEncoder().encode(xml.replace('</worksheet>', '<br></worksheet>')));
      input = createStoredZipArchive(Object.fromEntries(parts));
    }
    const previous = new TextEncoder().encode("keep existing output"), path = `/out/input.${format}`;
    const files = new Map([["/input.xlsx", input], [path, previous]]), fs = createMemoryFuseFileSystem();
    await writeFuseFile(fs, "/input.xlsx", input);
    await mkdirFusePath(fs, "/out");
    await writeFuseFile(fs, path, previous);
    const args = ["--headless", "--convert-to", format, "--outdir", "/out", "/input.xlsx"];
    let stderr = "";
    const streams = { stdout: { async write() {} }, stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } } };
    const result = route === "bytes" ? await runSofficeCli(args, files) : route === "file"
      ? await runSofficeFileCli(args, { filesystem:fs, ...streams })
      : await createSofficeCommand().execute({ command: "soffice", cwd: "/", env: {}, fs,
        ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), ...streams });
    const diagnostic = "stderr" in result ? result.stderr : stderr;
    assert.equal(result.exitCode, malformedSheet ? 1 : 0, diagnostic);
    const output = route === "bytes" ? files.get(path)! : await readFuseFile(fs, path);
    if (malformedSheet) {
      assert.ok(diagnostic.includes("Invalid XML"), diagnostic);
      assert.deepEqual(output, previous);
    } else if (format === "pdf") {
      const document = PdfDocument.load(output);
      assert.equal(document.pageCount, 1);
      assert.equal(document.extractText().trim(), "");
    } else {
      const parts = readZipArchiveEntries(output);
      const drawing = [...parts].find(([name]) => name.endsWith(".vml"));
      assert.ok(drawing, "saved workbook retains the button's VML part");
      const xml = new TextDecoder().decode(drawing[1]);
      assert.ok(xml.includes('ObjectType="Button"'));
      for (const text of ["Multi", "Line", "Text", "Button1_Click", "<br"]) assert.ok(xml.includes(text), text);
    }
    assert.deepEqual(route === "bytes" ? files.get("/input.xlsx") : await readFuseFile(fs, "/input.xlsx"), input);
  });
}
