import { readFuseDirectory, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { PdfDocument, dictDelete } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createCommandArguments } from "safe-bash-contracts";
import { createPdftotextCommand, runPdftotextCli } from "./index.js";

const fixture = readFileSync(new URL("../../pdf-ast/src/fixtures/verapdf-centered-table.pdf", import.meta.url));
const logical = "THead-TR-TH\nTBody-TR-TD\nTBody-TR-TD\nTFoot-TR-TD\nTable 1: Example of Table structure types\n\nTHead-TR-TH\nTBody-TR-TD\nTBody-TR-TD\nTFoot-TR-TD\n\n\f";
const layout = "                 THead-TR-TH                              THead-TR-TH\nTBody-TR-TD                                 TBody-TR-TD\nTBody-TR-TD                                 TBody-TR-TD\nTFoot-TR-TD                                 TFoot-TR-TD\nTable 1: Example of Table structure types\n\f";

for (const variant of ["original", "aligned", "untagged"]) for (const physical of [false, true]) {
  it(`keeps the centered table header before its body: ${variant}, layout=${physical}`, async () => {
    let bytes: Uint8Array = fixture;
    if (variant !== "original") {
      const document = PdfDocument.load(fixture);
      if (variant === "aligned") {
        const page = document.getPage(0);
        const content = new TextDecoder().decode(page.getRawContentStream());
        assert.ok(content.includes("249.3 0 Td"));
        assert.ok(content.includes("-333.9 -16.6 Td"));
        page.setRawContentStream(content.replace("249.3 0 Td", "165.4 0 Td").replace("-333.9 -16.6 Td", "-250.0 -16.6 Td"));
      } else dictDelete(document.cos.resolveDict(document.cos.rootRef)!, "StructTreeRoot");
      bytes = document.save();
    }
    const before = bytes.slice();
    const expected = physical
      ? variant === "aligned" ? layout.replace("                              THead-TR-TH", "                THead-TR-TH") : layout
      : variant === "aligned" ? logical : logical.replace("\n\nTHead-TR-TH\n", "\n\nTHead-TR-TH\n\n");
    const args = createCommandArguments([...(physical ? ["-layout"] : []), "/input.pdf", "-"]);
    const helper = await runPdftotextCli(args.args, new Map([["/input.pdf", bytes]]));
    assert.equal(helper.exitCode, 0, helper.stderr);
    assert.equal(helper.output, expected);
    const fs = createMemoryFuseFileSystem(); await writeFuseFile(fs, "/input.pdf", bytes);
    const chunks: Uint8Array[] = [];
    const result = await createPdftotextCommand().execute({
      command: "pdftotext", args: args.args, argumentValues: args, cwd: "/", env: { TMPDIR: "/scratch" }, fs: fs,
      stdin: (async function* () {})(), signal: new AbortController().signal,
      stdout: { async write(chunk) { chunks.push(chunk.slice()); } },
      stderr: { async write(chunk) { assert.fail(new TextDecoder().decode(chunk)); } },
    });
    assert.equal(result.exitCode, 0);
    assert.equal(Buffer.concat(chunks).toString(), expected);
    assert.deepEqual(bytes, before);
    assert.deepEqual(await readFuseDirectory(fs, "/scratch"), []);
  });
}
