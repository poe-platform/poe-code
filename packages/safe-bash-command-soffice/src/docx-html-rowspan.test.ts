import assert from "node:assert/strict";
import { it } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, readFuseDirectory, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, runSofficeCli, runSofficeFileCli } from "./index.js";

it("preserves DOCX vertical merge owners, covered cells and ordered labels in HTML", async () => {
  const cases: [number, number, number][][] = [
    [[0, 0, 2]], [[0, 1, 2]], [[0, 2, 2]], [[0, 0, 3]],
    [[1, 0, 2]], [[0, 0, 2], [1, 2, 2]], [[0, 0, 2]], [[0, 0, 1]], []
  ];
  const body = cases.map((merges, index) => `<w:tbl>${Array.from({length: 3}, (_, row) =>
    `<w:tr>${Array.from({length: 3}, (_, column) => {
      const owner = merges.find(([r, c]) => r === row && c === column);
      const covered = merges.some(([r, c, span]) => c === column && row > r && row < r + span);
      const merge = owner ? '<w:vMerge w:val="restart"/>' : covered ? (index === 6 ? '<w:vMerge w:val="continue"/>' : '<w:vMerge/>') : "";
      return `<w:tc><w:tcPr>${merge}</w:tcPr><w:p>${covered ? "" : `<w:r><w:rPr><w:b/></w:rPr><w:t>R${row + 1}C${column + 1}</w:t></w:r>`}</w:p></w:tc>`;
    }).join("")}</w:tr>`
  ).join("")}</w:tbl>`).join("");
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
    const expected = cases.map(merges => `<table>\n${Array.from({length: 3}, (_, row) =>
      `  <tr>${Array.from({length: 3}, (_, column) => {
        if (merges.some(([r, c, span]) => c === column && row > r && row < r + span)) return "";
        const span = merges.find(([r, c]) => r === row && c === column)?.[2] ?? 1;
        return `<td${span > 1 ? ` rowspan="${span}"` : ""}><p><b>R${row + 1}C${column + 1}</b></p></td>`;
      }).join("")}</tr>\n`
    ).join("")}</table>`);
    assert.deepEqual(html.split("<table>").slice(1).map(table => "<table>" + table.split("</table>")[0] + "</table>"), expected, route);
  }
});
