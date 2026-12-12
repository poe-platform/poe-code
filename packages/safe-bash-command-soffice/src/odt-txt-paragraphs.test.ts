import assert from "node:assert/strict";
import { it } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, runSofficeFileCli } from "./index.js";

const cases = [
  ["two paragraphs", "<text:p>Alpha</text:p><text:p>Beta</text:p>", "Alpha\nBeta\n"],
  ["three paragraphs", "<text:p>Alpha</text:p><text:p>Beta</text:p><text:p>Gamma</text:p>", "Alpha\nBeta\nGamma\n"],
  ["empty paragraph", "<text:p>Alpha</text:p><text:p/><text:p>Beta</text:p>", "Alpha\n\nBeta\n"],
  ["paired empty paragraph", "<text:p>Alpha</text:p><text:p></text:p><text:p>Beta</text:p>", "Alpha\n\nBeta\n"],
  ["leading and trailing empty paragraphs", "<text:p/><text:p>Alpha</text:p><text:p/>", "\nAlpha\n\n"],
  ["hard line breaks", "<text:p>Alpha<text:line-break/>Beta</text:p><text:p>Gamma</text:p>", "Alpha\nBeta\nGamma\n"],
  ["edge hard line breaks", "<text:p><text:line-break/>Alpha<text:line-break/></text:p>", "\nAlpha\n\n"]
];
for (const route of ["command", "file"] as const) for (const [name, body, expected] of cases) {
  it(`preserves TXT paragraph boundaries: ${name} (${route})`, async () => {
    const fs = createMemoryFuseFileSystem();
    const input = createStoredZipArchive({"content.xml": new TextEncoder().encode(`<office:document-content xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0"><office:body><office:text>${body}</office:text></office:body></office:document-content>`)});
    try {
      await writeFuseFile(fs, "/input.odt", input);
      const args = ["--headless", "--convert-to", "txt", "--outdir", "/output", "/input.odt"];
      const stdout = {async write() {}}, stderr = {async write(bytes: Uint8Array) { assert.fail(new TextDecoder().decode(bytes)); }};
      const result = route === "file" ? await runSofficeFileCli(args, {filesystem: fs, stdout, stderr}) : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), stdout, stderr});
      assert.equal(result.exitCode, 0);
      assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/output/input.txt")), expected);
      assert.deepEqual(await readFuseFile(fs, "/input.odt"), input);
    } finally { await fs.destroy(); }
  });
}
