import assert from "node:assert/strict";
import { it } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, runSofficeCli } from "./index.js";

const ns = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";
const style = (id: string, alignment: string, base = "", defaultStyle = false) => `<w:style w:type="paragraph" w:styleId="${id}"${defaultStyle ? ' w:default="1"' : ""}>${base ? `<w:basedOn w:val="${base}"/>` : ""}<w:pPr>${alignment ? `<w:jc w:val="${alignment}"/>` : ""}</w:pPr></w:style>`;

for (const alignment of ["left", "center", "right", "both"]) {
  for (const inheritance of ["direct", "style", "chain", "default style", "document default", "direct override"]) {
    it(`writes ${alignment} RTF paragraph alignment from ${inheritance} without leaking to the next paragraph`, async () => {
      const properties = inheritance === "direct" ? `<w:jc w:val="${alignment}"/>` : inheritance === "direct override" ? `<w:pStyle w:val="Base"/><w:jc w:val="${alignment}"/>` : inheritance === "style" || inheritance === "chain" ? '<w:pStyle w:val="Child"/>' : "";
      const definitions = inheritance === "document default" ? `<w:docDefaults><w:pPrDefault><w:pPr><w:jc w:val="${alignment}"/></w:pPr></w:pPrDefault></w:docDefaults>` : inheritance === "direct override" ? style("Base", "center") : inheritance === "chain" ? style("Base", alignment) + style("Middle", "", "Base") + style("Child", "", "Middle") : style("Child", alignment, "", inheritance === "default style");
      const source = createStoredZipArchive({
        "word/document.xml": new TextEncoder().encode(`<w:document xmlns:w="${ns}"><w:body><w:p><w:pPr>${properties}</w:pPr><w:r><w:t>Target</w:t></w:r></w:p><w:p><w:pPr><w:jc w:val="left"/></w:pPr><w:r><w:t>After</w:t></w:r></w:p></w:body></w:document>`),
        "word/styles.xml": new TextEncoder().encode(`<w:styles xmlns:w="${ns}">${definitions}</w:styles>`)
      });
      const original = source.slice(), files = new Map([["/input.docx", source]]);
      const result = await runSofficeCli(["--convert-to", "rtf", "/input.docx"], files);
      assert.equal(result.exitCode, 0, result.stderr);
      assert.deepEqual(files.get("/input.docx"), original);
      const paragraphs = new TextDecoder().decode(files.get("/input.rtf")!).split("\\pard").slice(1);
      assert.equal(paragraphs.length, 2);
      const control = {left: "ql", center: "qc", right: "qr", both: "qj"}[alignment]!;
      assert.ok(paragraphs[0]!.split(" ")[0]!.split("\\").includes(control), paragraphs[0]);
      assert.ok(paragraphs[1]!.split(" ")[0]!.split("\\").includes("ql"), paragraphs[1]);
    });
  }
}

for (const mode of ["convert", "output limit", "cancel publication"]) it(`retains aligned DOCX source and atomic RTF output on ${mode}`, async () => {
  const source = createStoredZipArchive({"word/document.xml": new TextEncoder().encode(`<w:document xmlns:w="${ns}"><w:body><w:p><w:pPr><w:jc w:val="center"/></w:pPr><w:r><w:t>Target</w:t></w:r></w:p></w:body></w:document>`)});
  const backing = createMemoryFuseFileSystem(), controller = new AbortController(), previous = Uint8Array.of(1, 2, 3);
  const fs = {...backing, async publish(...args: Parameters<NonNullable<typeof backing.publish>>) {
    if (mode === "cancel publication") controller.abort();
    return backing.publish!(...args);
  }};
  try {
    await writeFuseFile(fs, "/input.docx", source);
    await writeFuseFile(fs, "/input.rtf", previous);
    const command = createSofficeCommand(mode === "output limit" ? {limits: {maxOutputBytes: 8}} : {});
    let stderr = "";
    const execution = command.execute({command: command.name, cwd: "/", env: {}, fs,
      ...createCommandArguments(["--convert-to", "rtf", "/input.docx"]), signal: controller.signal,
      stdin: toByteSource(""), stdout: {async write() {}}, stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}}
    });
    if (mode === "convert") {
      assert.equal((await execution).exitCode, 0, stderr);
      assert.ok(new TextDecoder().decode(await readFuseFile(fs, "/input.rtf")).includes("\\qc\\fs22 "));
    } else {
      if (mode === "output limit") {
        assert.notEqual((await execution).exitCode, 0);
        assert.ok(stderr.includes("outputBytes limit exceeded"), stderr);
      } else await assert.rejects(async () => execution);
      assert.deepEqual(await readFuseFile(fs, "/input.rtf"), previous);
    }
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), source);
  } finally {await backing.destroy();}
});
