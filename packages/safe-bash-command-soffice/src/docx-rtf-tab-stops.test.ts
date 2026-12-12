import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { renderRtf, tokenizeRtf } from "safe-bash-command-unrtf";
import { createSofficeCommand, createStoredZipArchive, runSofficeFileCli } from "./index.js";

const encode = (text: string) => new TextEncoder().encode(text);
const paragraph = (text: string, stops: number[] = []) => `<w:p><w:pPr><w:tabs>${stops.map(position => `<w:tab w:val="left" w:pos="${position}"/>`).join("")}</w:tabs></w:pPr><w:r><w:t>${text.split("\t").join("</w:t><w:tab/><w:t>")}</w:t></w:r></w:p>`;
const multiple = createStoredZipArchive({"word/document.xml": encode(`<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${paragraph("First\tSecond\tThird", [1441, 2883])}${paragraph("Reset\tDefault")}${paragraph("Changed\tStop", [2160])}</w:body></w:document>`)});

for (const route of ["command", "file"] as const) {
  for (const stop of [72, 144, "multiple"] as const) it(`preserves editable DOCX left tab stops and tab characters (${stop}, ${route})`, async () => {
    const source = stop === "multiple" ? multiple : new Uint8Array(await readFile(new URL(`./fixtures/rtf/docx-rtf-layout-tab${stop}.docx`, import.meta.url)));
    const fs = createMemoryFuseFileSystem(), signal = new AbortController().signal;
    try {
      await writeFuseFile(fs, "/input.docx", source);
      const args = ["--headless", "--convert-to", "rtf", "/input.docx"];
      let diagnostic = "";
      const io = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) { diagnostic += new TextDecoder().decode(bytes); }}};
      const result = route === "file" ? await runSofficeFileCli(args, {filesystem: fs, ...io}) : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal, stdin: toByteSource(""), ...io});
      assert.equal(result.exitCode, 0, diagnostic);
      assert.deepEqual(await readFuseFile(fs, "/input.docx"), source);
      assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.docx", "input.rtf"]);
      const output = await readFuseFile(fs, "/input.rtf");
      const paragraphs: {stops: number[]; tabs: number}[] = [];
      let current = {stops: [] as number[], tabs: 0};
      for await (const token of tokenizeRtf(toByteSource(output), {signal})) {
        if (token.kind !== "control") continue;
        if (token.name === "pard") current = {stops: [], tabs: 0};
        if (token.name === "tx") current.stops.push(token.parameter!);
        if (token.name === "tab") current.tabs++;
        if (token.name === "par") paragraphs.push(current);
      }
      // LibreOffice WASM 24.8.8 reopens the attached 72/144pt stops with
      // First at X90.1pt and Second at X162.1/234.1pt, respectively.
      assert.deepEqual(paragraphs, stop === "multiple" ? [
        {stops: [1441, 2883], tabs: 2}, {stops: [], tabs: 1}, {stops: [2160], tabs: 1}
      ] : [{stops: [stop * 20], tabs: 1}]);
      let text = "";
      for await (const bytes of renderRtf(toByteSource(output), {format: "text", signal})) text += new TextDecoder().decode(bytes);
      assert.equal(text.trim(), stop === "multiple" ? "First\tSecond\tThird\nReset\tDefault\nChanged\tStop" : "First\tSecond");
    } finally { await fs.destroy(); }
  });
}

for (const failure of ["output limit", "cancel publication"] as const) it(`preserves tabbed source and existing RTF on ${failure}`, async () => {
  const backing = createMemoryFuseFileSystem(), controller = new AbortController(), previous = encode("previous RTF");
  const fs = {...backing, async publish(...args: Parameters<NonNullable<typeof backing.publish>>) {
    if (failure === "cancel publication") controller.abort();
    return backing.publish!(...args);
  }};
  try {
    await writeFuseFile(fs, "/input.docx", multiple);
    await writeFuseFile(fs, "/input.rtf", previous);
    const operation = runSofficeFileCli(["--convert-to", "rtf", "/input.docx"], {
      filesystem: fs, signal: controller.signal, limits: failure === "output limit" ? {maxOutputBytes: 10} : {},
      stdout: {async write() {}}, stderr: {async write() {}}
    });
    if (failure === "cancel publication") await assert.rejects(operation, {name: "AbortError"});
    else assert.equal((await operation).exitCode, 1);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), multiple);
    assert.deepEqual(await readFuseFile(fs, "/input.rtf"), previous);
  } finally { await backing.destroy(); }
});
