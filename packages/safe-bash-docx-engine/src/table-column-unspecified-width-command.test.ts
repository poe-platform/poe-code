import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { Volume } from "memfs";
import { createMemoryFuseFileSystem, readFuseFile, statFusePath, writeFuseFile } from "@poe-code/safe-fs/core";
import { DocumentArchiveEditor, editDocumentTables, readArchive, validateDocumentArchive } from "./index.js";
import { createDocxInspectionCommandEngine } from "../../safe-bash-command-docx/src/inspection-command.js";
import { textContext, textFixture } from "../tests/fixtures/text.js";

// python-docx MIT fixture, e45454602b53e8e572b179ccf1c91093ec9f4ed7:
// https://github.com/python-openxml/python-docx/blob/e45454602b53e8e572b179ccf1c91093ec9f4ed7/features/steps/test_files/tbl-col-props.docx
const original = new Uint8Array(readFileSync(new URL("../tests/fixtures/table-column-widths/tbl-col-props.docx", import.meta.url)));
const encode = (value: string) => new TextEncoder().encode(value);

for (const route of ["typed-api", "cli"] as const) it.each([false, true])(`adds a one-inch column to the original unspecified-width fixture via ${route}, inPlace=%s`, async inPlace => {
  const filesystem = createMemoryFuseFileSystem(), volume = Volume.fromJSON({ "/stdout": "", "/stderr": "" });
  const stdout = { async write(bytes: Uint8Array) { volume.appendFileSync("/stdout", bytes); } };
  try {
    await writeFuseFile(filesystem, "/input.docx", original);
    if (route === "typed-api") {
      await editDocumentTables(original, {
        operation: "tables.columns.add", input: { path: "/input.docx", stat: await statFusePath(filesystem, "/input.docx") },
        options: { table: 1, width: { value: 1, unit: "in" }, ...(inPlace ? { inPlace: true } : { output: "/output.docx" }) }
      }, { ...textContext, filesystem, stdout, encoding: { order: "input", compression: "store" } });
    } else {
      const result = await createDocxInspectionCommandEngine({ limits: textContext.limits }).execute({
        args: ["tables", "columns", "add", "/input.docx", "--table", "1", "--width", "1in", ...(inPlace ? ["--in-place"] : ["-o", "/output.docx"])].map(encode),
        cwd: "/", signal: textContext.signal, filesystem, stdin: { async *[Symbol.asyncIterator]() {} }, stdout,
        stderr: { async write(bytes) { volume.appendFileSync("/stderr", bytes); } }
      });
      expect(result.exitCode, volume.readFileSync("/stderr", "utf8") as string).toBe(0);
    }
    const output = await readFuseFile(filesystem, inPlace ? "/input.docx" : "/output.docx");
    const before = await readArchive(original, textContext), after = await readArchive(output, textContext);
    expect(validateDocumentArchive(before).valid).toBe(true);
    expect(validateDocumentArchive(after).valid).toBe(true);
    if (!inPlace) expect(await readFuseFile(filesystem, "/input.docx")).toEqual(original);
    const xml = new DocumentArchiveEditor(after).xml("word/document.xml");
    const table = xml.root.children[0]!.children.find(n => n.localName === "tbl")!;
    const columns = table.children.find(n => n.localName === "tblGrid")!.children;
    expect(columns).toHaveLength(3);
    expect(columns.map(c => c.attributes.find(a => a.localName === "w")?.value)).toEqual([undefined, "1440", "1440"]);
    let retained = new TextDecoder().decode(after.members.find(p => p.name === "word/document.xml")!.bytes).replace(xml.sourceXml(columns[2]!), "");
    const rows = table.children.filter(n => n.localName === "tr");
    expect(rows).toHaveLength(2);
    for (const row of rows) {
      const cells = row.children.filter(n => n.localName === "tc");
      expect(cells).toHaveLength(3);
      const added = cells[2]!, width = added.children.find(n => n.localName === "tcPr")!.children.find(n => n.localName === "tcW")!;
      expect(width.attributes.find(a => a.localName === "w")?.value).toBe("1440");
      expect(width.attributes.find(a => a.localName === "type")?.value).toBe("dxa");
      expect(added.children.filter(n => n.localName === "p")).toMatchObject([{ children: [] }]);
      retained = retained.replace(xml.sourceXml(added), "");
    }
    // Removing only generated markup must recover every original XML byte.
    expect(retained).toBe(new TextDecoder().decode(before.members.find(p => p.name === "word/document.xml")!.bytes));
    expect(after.members.map(p => p.name)).toEqual(before.members.map(p => p.name));
    for (const part of before.members) if (part.name !== "word/document.xml") expect(after.members.find(p => p.name === part.name)!.bytes).toEqual(part.bytes);
    expect(original).toEqual(new Uint8Array(readFileSync(new URL("../tests/fixtures/table-column-widths/tbl-col-props.docx", import.meta.url))));
  } finally { await filesystem.destroy(); }
});

for (const inPlace of [false, true]) it.each([
  { name: "row requiring grid widths", command: ["rows", "add", "--width", "1in"] },
  { name: "column requiring inferred geometry", command: ["columns", "add"] },
  { name: "invalid grid width", command: ["columns", "add", "--width", "1in"], body: '<w:tbl><w:tblGrid><w:gridCol w:w="bad"/></w:tblGrid><w:tr><w:tc><w:p/></w:tc></w:tr></w:tbl>' }
])(`keeps source and destination on CLI rejection: $name, inPlace=${inPlace}`, async ({ command, body }) => {
  const input = body ? await textFixture(body) : original, filesystem = createMemoryFuseFileSystem();
  const volume = Volume.fromJSON({ "/stdout": "", "/stderr": "" });
  try {
    await writeFuseFile(filesystem, "/input.docx", input);
    await writeFuseFile(filesystem, "/output.docx", encode("existing destination"));
    const result = await createDocxInspectionCommandEngine({ limits: textContext.limits }).execute({
      args: ["tables", ...command, "/input.docx", "--table", "1", ...(inPlace ? ["--in-place"] : ["-o", "/output.docx", "--force"])].map(encode),
      cwd: "/", signal: textContext.signal, filesystem, stdin: { async *[Symbol.asyncIterator]() {} },
      stdout: { async write(bytes) { volume.appendFileSync("/stdout", bytes); } }, stderr: { async write(bytes) { volume.appendFileSync("/stderr", bytes); } }
    });
    expect(result.exitCode).toBe(1);
    expect(volume.readFileSync("/stderr", "utf8")).toContain("unsupported-edit");
    expect(await readFuseFile(filesystem, "/input.docx")).toEqual(input);
    expect(await readFuseFile(filesystem, "/output.docx")).toEqual(encode("existing destination"));
  } finally { await filesystem.destroy(); }
});
