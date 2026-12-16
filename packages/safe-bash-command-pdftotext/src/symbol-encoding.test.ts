import assert from "node:assert/strict";
import { test } from "node:test";
import { PdfDocument, cosDict, cosName, cosStream, dictSet } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createCommandArguments } from "safe-bash-contracts";
import { createPdftohtmlCommand, createPdftotextCommand, runPdftohtmlCliSync } from "./index.js";

const doc = PdfDocument.create(), page = doc.addPage();
const cmap = doc.cos.allocateObject(cosStream(new TextEncoder().encode(
  "1 begincodespacerange <00> <ff> endcodespacerange 2 beginbfchar <61> <03b1> <62> <2701> endbfchar"
)));
const font = doc.cos.allocateObject(cosDict({ Type: cosName("Font"), Subtype: cosName("Type1"), BaseFont: cosName("Helvetica"), ToUnicode: cmap }));
dictSet(page.getResourcesDict(), "Font", cosDict({ F1: font }));
page.setRawContentStream("BT /F1 12 Tf 72 700 Td (ab) Tj ET");
const input = doc.save();

for (const [encoding, textBytes, charset, decoder] of [
  ["Symbol", [0x61], "Symbol", "latin1"],
  ["ZapfDingbats", [0x21], "ZapfDingbats", "latin1"],
  ["UTF-16", [0x03, 0xb1, 0x27, 0x01], "UTF-16BE", "utf-16be"],
  ["UTF-8", [0xce, 0xb1, 0xe2, 0x9c, 0x81], "UTF-8", "utf-8"]
] as const) {
  for (const mode of ["text", "html", "xml"]) test(`${mode} publishes ${encoding} bytes to files and stdout`, async () => {
    const fs = createMemoryFuseFileSystem();
    await writeFuseFile(fs, "/input.pdf", input);
    const flags = mode === "text" ? ["-raw", "-nopgbrk"] : ["-i", "-noframes", ...(mode === "xml" ? ["-xml"] : [])];
    let fileBytes: Uint8Array | undefined;
    for (const destination of ["/out", "-"]) {
      const args = [...flags, "-enc", encoding, "/input.pdf", destination], carrier = createCommandArguments(args);
      const stdout: Uint8Array[] = [], stderr: Uint8Array[] = [];
      const command = mode === "text" ? createPdftotextCommand() : createPdftohtmlCommand();
      const result = await command.execute({
        command: command.name, args: carrier.args, argumentValues: carrier, fs, cwd: "/", env: { TMPDIR: "/scratch" },
        stdin: (async function* () {})(), signal: new AbortController().signal,
        stdout: { async write(bytes) { stdout.push(bytes.slice()); } },
        stderr: { async write(bytes) { stderr.push(bytes.slice()); } }
      });
      assert.equal(result.exitCode, 0);
      assert.equal(Buffer.concat(stderr).length, 0);
      const path = mode === "text" ? "/out" : `/out.${mode}`;
      const bytes = destination === "-" ? Buffer.concat(stdout) : await readFuseFile(fs, path);
      if (mode === "text") assert.deepEqual([...bytes], textBytes);
      else {
        const content = new TextDecoder(decoder).decode(bytes);
        assert.ok(content.includes(mode === "xml" ? `encoding="${charset}"` : `charset=${charset}`), content);
        assert.ok(content.includes(mode === "xml" ? "</text>" : "</body>"), content);
        const mapped = new TextDecoder(decoder).decode(Uint8Array.from(textBytes));
        assert.ok(content.includes(mode === "xml" ? `>${mapped}</text>` : `\n${mapped}<br/>`), content);
        if (destination !== "-") {
          const files = new Map([["/input.pdf", input]]);
          assert.deepEqual(runPdftohtmlCliSync(args, files), { exitCode: 0, stdout: "", stderr: "" });
          assert.deepEqual(files.get(path), bytes);
        }
      }
      if (destination === "-") assert.deepEqual(new Uint8Array(bytes), fileBytes);
      else { fileBytes = new Uint8Array(bytes); assert.equal(stdout.length, 0); }
      assert.deepEqual(await readFuseFile(fs, "/input.pdf"), input);
      assert.deepEqual(await readFuseDirectory(fs, "/scratch"), []);
    }
  });
}
