import { readFuseDirectory, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createCommandArguments } from "safe-bash-contracts";
import { createPdftotextCommand, extractPdfToTextBytes } from "./index.js";

const original = readFileSync(new URL("../../pdf-ast/src/fixtures/pdfbox-angled-example.pdf", import.meta.url));
function control(verticalOnly: boolean): Uint8Array {
  const document = PdfDocument.load(original), page = document.getPage(0);
  let content = new TextDecoder().decode(page.getRawContentStream());
  if (verticalOnly) {
    content = content.split("BT").map((part, index) => {
      if (!index) return part;
      const end = part.indexOf("ET") + 2;
      return part.slice(0, end).includes("-1 1") ? "BT" + part : part.slice(end);
    }).join("");
  } else content = content.replaceAll("-0.000000044", "0");
  page.setRawContentStream(content);
  return document.save();
}

for (const [name, input] of [["original", original], ["exact angle", control(false)], ["vertical only", control(true)]] as const) {
  for (const flags of [[], ["-layout"], ["-raw"], ["-bbox"], ["-bbox-layout"]]) {
    test(`keeps mixed cardinal words intact (${name}, ${flags.join(" ") || "logical"})`, async () => {
      const fs = createMemoryFuseFileSystem(); await writeFuseFile(fs, "/input.pdf", input);
      const args = createCommandArguments([...flags, "/input.pdf", "-"]), chunks: Uint8Array[] = [];
      const result = await createPdftotextCommand().execute({
        command: "pdftotext", args: args.args, argumentValues: args, cwd: "/", env: { TMPDIR: "/scratch" }, fs: fs,
        stdin: (async function* () {})(), signal: new AbortController().signal,
        stdout: { async write(bytes) { chunks.push(bytes.slice()); } },
        stderr: { async write(bytes) { assert.fail(new TextDecoder().decode(bytes)); } },
      });
      assert.equal(result.exitCode, 0);
      const direct = extractPdfToTextBytes(input, flags);
      assert.equal(direct.exitCode, 0);
      const retained = Buffer.concat(chunks).toString();
      assert.equal(retained, direct.output);
      if (flags.some(flag => flag.startsWith("-bbox"))) {
        const words = [...retained.matchAll(/<word\b[^>]*>([^<]*)<\/word>/g)].map(match => match[1]);
        assert.deepEqual(words, name === "vertical only" ? ["Vertical", "Text"] : ["Vertical", "Text", "Horizontal", "Text"]);
      } else if (flags.includes("-raw")) {
        assert.equal(retained, name === "vertical only" ? "Vertical Text\f" : "Vertical Text\nHorizontal Text\f");
      } else if (!flags.length) {
        assert.deepEqual(retained.trim().split("\n").filter(Boolean), name === "vertical only" ? ["Vertical Text"] : ["Vertical Text", "Horizontal Text"]);
        if (name === "original") assert.equal(retained, "Vertical Text\n\nHorizontal Text\n\n\f");
      } else {
        assert.equal(retained.trim().split(/\s+/).join(" "), name === "vertical only" ? "Vertical Text" : "Vertical Text Horizontal Text");
        assert.ok(retained.includes("Vertical Text"), retained);
      }
      assert.deepEqual(await readFuseDirectory(fs, "/scratch"), []);
    });
  }
}
