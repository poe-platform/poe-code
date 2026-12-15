import assert from "node:assert/strict";
import { it } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, readFuseDirectory, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, runSofficeCli, runSofficeFileCli } from "./index.js";

it("preserves DOCX horizontal cell spans and ordered labels in HTML", async () => {
  const cases = [[2, 1, 1], [1, 2, 1], [1, 1, 2], [3, 1], [4], [1, 1, 1, 1], [1, 1, 1, 1]];
  const body = cases.map((spans, index) => {
    const row = (values: number[], prefix: string) => `<w:tr>${values.map((span, cell) =>
      `<w:tc><w:tcPr><w:tcW w:w="${span * 1000}" w:type="dxa"/>${index === 5 ? "" : `<w:gridSpan w:val="${span}"/>`}</w:tcPr><w:p><w:r><w:rPr><w:b/></w:rPr><w:t>${prefix}${String.fromCharCode(65 + cell)}</w:t></w:r></w:p></w:tc>`
    ).join("")}</w:tr>`;
    return `<w:tbl><w:tblGrid>${'<w:gridCol w:w="1000"/>'.repeat(4)}</w:tblGrid>${row(spans, "Top")}${row([1, 1, 1, 1], "Bottom")}</w:tbl>`;
  }).join("");
  const input = createStoredZipArchive({"word/document.xml": new TextEncoder().encode(`<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${body}</w:body></w:document>`)});
  for (const route of ["async", "command", "file"] as const) {
    const fs = createMemoryFuseFileSystem();
    await writeFuseFile(fs, "/input.docx", input);
    const args = ["--headless", "--convert-to", "html", "/input.docx"];
    const sinks = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {assert.fail(new TextDecoder().decode(bytes));}}};
    let output: Uint8Array;
    if (route === "async") {
      const files = new Map([["/input.docx", input.slice()]]);
      assert.equal((await runSofficeCli(args, files)).exitCode, 0);
      assert.deepEqual(files.get("/input.docx"), input);
      output = files.get("/input.html")!;
    } else {
      const result = route === "file" ? await runSofficeFileCli(args, {filesystem: fs, ...sinks}) : await createSofficeCommand().execute({
        command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), ...sinks
      });
      assert.equal(result.exitCode, 0);
      output = await readFuseFile(fs, "/input.html");
      assert.deepEqual(await readFuseFile(fs, "/input.docx"), input);
      assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.docx", "input.html"]);
    }
    const html = new TextDecoder().decode(output);
    const expected = cases.map(spans => {
      const row = (values: number[], prefix: string) => `  <tr>${values.map((span, cell) =>
        `<td${span > 1 ? ` colspan="${span}"` : ""}><p><b>${prefix}${String.fromCharCode(65 + cell)}</b></p></td>`
      ).join("")}</tr>\n`;
      return `<table>\n${row(spans, "Top")}${row([1, 1, 1, 1], "Bottom")}</table>`;
    });
    assert.deepEqual(html.split("<table>").slice(1).map(table => "<table>" + table.split("</table>")[0] + "</table>"), expected, route);
  }
});
