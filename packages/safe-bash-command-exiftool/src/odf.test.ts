import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/fs/memory";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createExiftoolCommand } from "./command.js";
import { inspectContainerOrWebp } from "./containers.js";
import { Resources } from "./resources.js";
import { createExiftoolArguments } from "./sdk.js";
import fixtures from "../tests/odf-fixtures.json" with { type: "json" };

// Recorded stored ZIPs: mimetype and content.xml (<r/>), independently of the reader.
for (const [fileType, subtype] of [["ODS", "spreadsheet"], ["ODP", "presentation"], ["ODT", "text"]] as const) {
  test(`${fileType} identification follows MIME bytes, including renamed operands`, () => {
    const bytes = Buffer.from(fixtures[fileType], "hex");
    const mimeType = `application/vnd.oasis.opendocument.${subtype}`;
    for (const extension of ["ODS", "ODP", "ODT", "ZIP", "BIN", "DOCX", "PPTX", "XLSX", "EPUB", ""]) {
      const resources = new Resources({ signal: new AbortController().signal, maxDecodedBytes: mimeType.length * 3 + "mimetype".length * 2 });
      const result = inspectContainerOrWebp(bytes, extension, resources);
      assert.deepEqual(result?.tags.map(tag => [tag.name, tag.value]), [["ZipCompression", "0"], ["FileType", fileType], ["MIMEType", mimeType], ["ZipFileName", "mimetype"]], extension);
      assert.equal(resources.usage.decoded, mimeType.length * 3 + "mimetype".length * 2, "decode the MIME member and its name once and skip content.xml");
    }
  });
}

for (const sdk of [false, true]) {
  test(`OpenDocument classification through ${sdk ? "SDK" : "CLI"} preserves renamed input`, async () => {
    const fs = createMemoryFuseFileSystem();
    const file = "renamed.odt";
    const bytes = Buffer.from(fixtures.ODS, "hex");
    await writeFuseFile(fs, "/" + file, bytes);
    const signal = new AbortController().signal;
    const args = sdk ? createExiftoolArguments({ files: [file], tags: ["FileType", "MIMEType"], format: "json" }, { signal }).args
      : ["-j", "-FileType", "-MIMEType", file];
    let stdout = "", stderr = "";
    const result = await createExiftoolCommand().execute({ command: "exiftool", args, fs, cwd: "/", env: {}, signal,
      stdin: (async function* () {})(),
      stdout: { async write(chunk) { stdout += new TextDecoder().decode(chunk); } },
      stderr: { async write(chunk) { stderr += new TextDecoder().decode(chunk); } },
    });
    assert.equal(result.exitCode, 0, stderr);
    assert.equal(stderr, "");
    assert.deepEqual(JSON.parse(stdout), [{ SourceFile: file, FileType: "ODS", MIMEType: "application/vnd.oasis.opendocument.spreadsheet" }]);
    assert.deepEqual(await readFuseFile(fs, "/" + file), new Uint8Array(bytes));
  });
}
