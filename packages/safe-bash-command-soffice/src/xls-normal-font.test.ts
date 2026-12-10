import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { createMemoryFuseFileSystem, writeFuseFile, readFuseFile } from "@poe-code/safe-fs/core";
import { parseXml } from "@poe-code/safe-fs/xml";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, runSofficeCli, readZipArchiveEntries } from "./index.js";

const original = readFileSync(new URL("./fixtures/44010-SingleChart.xls", import.meta.url));
for (const name of ["Arial", "Times"]) test(`preserves BIFF Normal ${name} through both APIs`, async () => {
  assert.equal(createHash("sha256").update(original).digest("hex"), "ada058980e702715d28204ef2001aca2e53c35c2b1d3668f19c7a40ac1886ee0");
  const input = new Uint8Array(original);
  // Change only FONT 0's five UTF-16 characters and point size; explicit cell fonts remain Arial.
  assert.equal(Buffer.from(input.subarray(1853, 1863)).toString("utf16le"), "Arial");
  if (name === "Times") {
    input.set(Buffer.from(name, "utf16le"), 1853);
    new DataView(input.buffer).setUint16(1837, 240, true);
  }
  let reference: Uint8Array | undefined;
  for (const route of ["buffered", "command"]) {
    const files = new Map([["/input.xls", input]]), fs = createMemoryFuseFileSystem();
    await writeFuseFile(fs, "/input.xls", input);
    const args = ["--convert-to", "xlsx", "--outdir", "/out", "/input.xls"];
    let stderr = "";
    const result = route === "buffered" ? await runSofficeCli(args, files) : await createSofficeCommand().execute({
      command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal,
      stdin: toByteSource(""), stdout: { async write() {} }, stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
    });
    assert.equal(result.exitCode, 0);
    assert.equal("stderr" in result ? result.stderr : stderr, "");
    const output = route === "buffered" ? files.get("/out/input.xlsx")! : await readFuseFile(fs, "/out/input.xlsx");
    if (reference) assert.deepEqual(readZipArchiveEntries(output), readZipArchiveEntries(reference));
    reference = output;
    const root = parseXml(new TextDecoder().decode(readZipArchiveEntries(output).get("xl/styles.xml")));
    const normal = root.children.find(n => n.localName === "cellStyleXfs")!.children[0]!;
    const fonts = root.children.find(n => n.localName === "fonts")!.children;
    const font = fonts[Number(normal.attributes.find(a => a.localName === "fontId")!.value)]!;
    assert.equal(font.children.find(n => n.localName === "name")!.attributes[0]!.value, name);
    assert.equal(font.children.find(n => n.localName === "sz")!.attributes[0]!.value, name === "Times" ? "12" : "10");
    assert.ok(fonts.slice(1).some(f => f.children.some(n => n.localName === "name" && n.attributes[0]!.value === "Arial")));
  }
});
