import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { tokenizeRtf } from "safe-bash-command-unrtf";
import { createSofficeCommand, createStoredZipArchive } from "./index.js";

const encode = (value: string) => new TextEncoder().encode(value);
const asymmetric = createStoredZipArchive({"content.xml": encode(`<office:document-content xmlns:office="office" xmlns:table="table" xmlns:text="text" xmlns:style="style" xmlns:fo="fo"><office:automatic-styles>
<style:default-style style:family="table-cell"><style:table-cell-properties fo:padding="3pt"/></style:default-style>
<style:style style:name="Base" style:family="table-cell"><style:table-cell-properties fo:padding-left="9pt" fo:padding-bottom="27pt"/></style:style>
<style:style style:name="Child" style:family="table-cell" style:parent-style-name="Base"><style:table-cell-properties fo:padding-top="18pt" fo:padding-right="36pt"/></style:style>
</office:automatic-styles><office:body><office:text><table:table><table:table-row>
<table:table-cell table:style-name="Child"><text:p>First cell</text:p></table:table-cell>
<table:table-cell><text:p>Second cell</text:p></table:table-cell>
</table:table-row></table:table></office:text></office:body></office:document-content>`)});

// Twips recorded from LibreOffice WASM 24.8 RTF reopen. Every cell must
// override every inset, so a neighboring cell cannot inherit its padding.
for (const [name, input, expected] of [
  ["zero", new Uint8Array(await readFile(new URL("./fixtures/odt-rtf-grid-equal.odt", import.meta.url))), [[0, 0, 0, 0], [0, 0, 0, 0]]],
  ["18pt", new Uint8Array(await readFile(new URL("./fixtures/odt-rtf-grid-padding18.odt", import.meta.url))), [[360, 360, 360, 360], [360, 360, 360, 360]]],
  ["asymmetric inherited and default", asymmetric, [[180, 360, 720, 540], [60, 60, 60, 60]]]
] as const) it(`preserves ${name} cell insets without moving table boundaries`, async () => {
  const fs = createMemoryFuseFileSystem(), signal = new AbortController().signal;
  await writeFuseFile(fs, "/input.odt", input);
  let diagnostic = "";
  const result = await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, signal,
    ...createCommandArguments(["--headless", "--convert-to", "rtf", "/input.odt"]), stdin: toByteSource(""),
    stdout: {async write() {}}, stderr: {async write(bytes) { diagnostic += new TextDecoder().decode(bytes); }}});
  assert.equal(result.exitCode, 0, diagnostic);
  const cells: number[][] = [], edges: number[] = [], properties = new Map<string, number>();
  for await (const token of tokenizeRtf(toByteSource(await readFuseFile(fs, "/input.rtf")), {signal})) {
    if (token.kind !== "control") continue;
    if (token.parameter !== undefined) properties.set(token.name, token.parameter);
    if (token.name === "cellx") {
      for (const side of ["l", "t", "r", "b"]) assert.equal(properties.get(`clpadf${side}`), 3);
      // Writer reopens clpadt as left and clpadl as top (legacy RTF convention).
      cells.push(["t", "l", "r", "b"].map(side => properties.get(`clpad${side}`)!));
      edges.push(token.parameter!);
      properties.clear();
    }
    if (token.name === "trleft") assert.equal(token.parameter, 0);
  }
  assert.deepEqual(cells, expected);
  assert.deepEqual(edges.map(edge => edge / edges[1]!), [0.5, 1]);
  assert.deepEqual(await readFuseFile(fs, "/input.odt"), input);
});
