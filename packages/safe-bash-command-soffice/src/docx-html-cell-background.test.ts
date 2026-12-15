import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, readFuseDirectory, writeFuseFile } from "@poe-code/safe-fs/core";
import { PagedStorage } from "@poe-code/safe-fs/storage";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, runSofficeCli, runSofficeFileCli } from "./index.js";

const namespace = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";
const shading = (fill: string) => `<w:shd w:val="clear" w:fill="${fill}"/>`;
const cases = [
  {name: "plain", properties: "", style: "", fill: undefined},
  ...["FF0000", "00FF00", "FFFFFF"].map(fill => ({name: fill, properties: shading(fill), style: "", fill: `#${fill}`})),
  {name: "table style", properties: "", style: "Cyan", fill: "#00FFFF"},
  {name: "basedOn", properties: "", style: "Derived", fill: "#FF00FF"},
  {name: "dark green backdrop", properties: shading("auto"), style: "DarkGreen", fill: "transparent"},
  {name: "white backdrop", properties: shading("auto"), style: "White", fill: "transparent"},
  {name: "green cell on cyan", properties: shading("00FF00"), style: "Cyan", fill: "#00FF00"},
  {name: "firstRow", properties: "", style: "Conditional", fill: "#FFFF00"},
  {name: "auto", properties: shading("auto"), style: "", fill: "transparent"},
  {name: "table reset", properties: shading("auto"), style: "Cyan", fill: "transparent"},
  {name: "firstRow reset", properties: shading("auto"), style: "Conditional", fill: "transparent"}
];
const inputFor = (properties: string, style = "") => {
  const cell = (text: string, shading: string) => `<w:tc><w:tcPr>${shading}</w:tcPr><w:p><w:r><w:t>${text}</w:t></w:r></w:p></w:tc>`;
  return createStoredZipArchive({
    "word/document.xml": new TextEncoder().encode(`<w:document xmlns:w="${namespace}"><w:body><w:tbl><w:tblPr><w:tblStyle w:val="${style}"/><w:tblLook w:firstRow="1"/></w:tblPr><w:tr>${cell("Target", properties)}${cell("Top right", shading("auto"))}</w:tr><w:tr>${cell("Bottom left", shading("auto"))}${cell("Bottom right", shading("auto"))}</w:tr></w:tbl><w:tbl><w:tr>${cell("Neighbor", shading("auto"))}</w:tr></w:tbl></w:body></w:document>`),
    "word/styles.xml": new TextEncoder().encode(`<w:styles xmlns:w="${namespace}"><w:style w:type="table" w:styleId="Cyan"><w:tcPr>${shading("00FFFF")}</w:tcPr></w:style><w:style w:type="table" w:styleId="Magenta"><w:tcPr>${shading("FF00FF")}</w:tcPr></w:style><w:style w:type="table" w:styleId="Derived"><w:basedOn w:val="Magenta"/></w:style><w:style w:type="table" w:styleId="DarkGreen"><w:tcPr>${shading("008000")}</w:tcPr></w:style><w:style w:type="table" w:styleId="White"><w:tcPr>${shading("FFFFFF")}</w:tcPr></w:style><w:style w:type="table" w:styleId="Conditional"><w:tblStylePr w:type="firstRow"><w:tcPr>${shading("FFFF00")}</w:tcPr></w:tblStylePr></w:style></w:styles>`)
  });
};

describe("DOCX HTML resolved cell background", () => {
  for (const route of ["async", "file", "command"] as const) it(`preserves cell ownership and transparent resets (${route})`, async () => {
    for (const test of route === "async" ? cases : [cases[5]!, cases[8]!, cases[9]!, cases[11]!, cases[12]!]) {
      const input = inputFor(test.properties, test.style), original = input.slice();
      const args = ["--convert-to", "html", "/input.docx"];
      let output: Uint8Array;
      if (route === "async") {
        const files = new Map([["/input.docx", input]]);
        const result = await runSofficeCli(args, files);
        assert.equal(result.exitCode, 0, result.stderr);
        assert.deepEqual(files.get("/input.docx"), original);
        output = files.get("/input.html")!;
      } else {
        const fs = createMemoryFuseFileSystem();
        await writeFuseFile(fs, "/input.docx", input);
        const sinks = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {assert.fail(new TextDecoder().decode(bytes));}}};
        const result = route === "file" ? await runSofficeFileCli(args, {filesystem: fs, ...sinks}) : await createSofficeCommand().execute({
          command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), ...sinks
        });
        assert.equal(result.exitCode, 0);
        assert.deepEqual(await readFuseFile(fs, "/input.docx"), original);
        output = await readFuseFile(fs, "/input.html");
        assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.docx", "input.html"]);
      }
      const html = new TextDecoder().decode(output);
      const target = `<td${test.fill ? ` style="background-color:${test.fill}"` : ""}><p>Target</p></td>`;
      const backdrop = ({Cyan: "00FFFF", Derived: "FF00FF", DarkGreen: "008000", White: "FFFFFF"} as Record<string, string>)[test.style];
      assert.ok(html.includes(`<table${backdrop ? ` style="background-color:#${backdrop}"` : ""}>\n  <tr>${target}<td style="background-color:transparent"><p>Top right</p></td></tr>\n  <tr><td style="background-color:transparent"><p>Bottom left</p></td><td style="background-color:transparent"><p>Bottom right</p></td></tr>\n</table>`), test.name + ": " + html);
      assert.ok(html.includes(`<table>\n  <tr><td style="background-color:transparent"><p>Neighbor</p></td></tr>\n</table>`));

    }
  });

  for (const mode of ["cancel", "budget"] as const) it(`preserves the HTML destination and cleans storage on ${mode}`, async () => {
    const input = inputFor(shading("FFFF00"), "Cyan");
    const fs = createMemoryFuseFileSystem(), controller = new AbortController(), reason = new Error("cancelled");
    const saved = new TextEncoder().encode("existing output");
    await writeFuseFile(fs, "/input.docx", input);
    await writeFuseFile(fs, "/input.html", saved);
    const filesystem = new Proxy(fs, {get(target, key) {
      if (key === "publish") return async (...args: Parameters<NonNullable<typeof fs.publish>>) => {
        controller.abort(reason);
        return target.publish!(...args);
      };
      const value = Reflect.get(target, key, target);
      return typeof value === "function" ? value.bind(target) : value;
    }});
    await assert.rejects(runSofficeFileCli(["--convert-to", "html", "/input.docx"], {
      filesystem, signal: controller.signal, limits: mode === "budget" ? {maxOutputBytes: 10} : {},
      stdout: {async write() {}}, stderr: {async write(bytes) {assert.fail(new TextDecoder().decode(bytes));}}
    }), error => mode === "cancel" ? error === reason : error instanceof RangeError);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), input);
    assert.deepEqual(await readFuseFile(fs, "/input.html"), saved);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.docx", "input.html"]);
  });

  it("keeps storage reads bounded", async context => {
    const reads = context.mock.method(PagedStorage.prototype, "read");
    const files = new Map([["/input.docx", inputFor("", "Derived")]]);
    const result = await runSofficeCli(["--convert-to", "html", "/input.docx"], files);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.ok(new TextDecoder().decode(files.get("/input.html")).includes("background-color:#FF00FF"));
    assert.ok(reads.mock.calls.length > 0);
    assert.ok(reads.mock.calls.every(call => call.arguments[1] <= 65536));
  });
});
