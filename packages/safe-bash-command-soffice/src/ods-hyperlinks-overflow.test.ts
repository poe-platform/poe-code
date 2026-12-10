import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, writeFuseFile, readFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, runSofficeCli } from "./index.js";

// LibreOffice/core 8d2c7f9d472e7445b58f10df5fb1a365ebbb5573,
// sc/qa/extras/testdocuments/tdf159065.ods (MPL-2.0).
for (const format of ["ods", "xlsx"]) it(`covers the complete overflowing ${format} hyperlink in command and async PDF exports`, async () => {
  const source = new Uint8Array(readFileSync(new URL("./fixtures/hyperlinks-overflow.ods", import.meta.url)));
  const files = new Map([["/input.ods", source]]);
  if (format === "xlsx") {
    const result = await runSofficeCli(["--convert-to", "xlsx", "/input.ods"], files);
    assert.equal(result.exitCode, 0, result.stderr);
  }
  const args = ["--headless", "--convert-to", "pdf", `/input.${format}`];
  const result = await runSofficeCli(args, files);
  assert.equal(result.exitCode, 0, result.stderr);
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, `/input.${format}`, files.get(`/input.${format}`)!);
  let stderr = "";
  const command = await createSofficeCommand().execute({
    command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args),
    signal: new AbortController().signal, stdin: toByteSource(""), stdout: { async write() {} },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
  });
  assert.equal(command.exitCode, 0, stderr);
  assert.deepEqual(await readFuseFile(fs, "/input.pdf"), files.get("/input.pdf"));
  const display = PdfDocument.load(files.get("/input.pdf")!).getPage(0).evaluateDisplayList();
  assert.equal(display.annotations.length, 2);
  for (const annotation of display.annotations) {
    assert.equal(annotation.uri, "https://bugs.documentfoundation.org/show_bug.cgi?id=159065");
    const rect = annotation.rect;
    const label = display.glyphs.filter(g => g.bbox[1] >= rect[1] && g.bbox[3] <= rect[3]);
    assert.ok(label.length > 0);
    assert.ok(label.every(g => g.bbox[0] >= rect[0] - 0.01 && g.bbox[2] <= rect[2] + 0.01), "annotation covers every glyph through the URL suffix");
    assert.ok(rect[2] < 400, "link does not extend to the page edge");
  }
});
