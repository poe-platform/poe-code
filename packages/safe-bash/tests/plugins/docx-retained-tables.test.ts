import assert from "node:assert/strict";
import { test } from "node:test";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { readDocumentArchive, writeDocumentArchive } from "safe-bash-command-docx/sdk";
import { Shell } from "../../src/shell/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { docxCommands } from "../../src/commands/docx/index.js";

const context = {
  signal: new AbortController().signal,
  limits: { maxArchiveBytes: 131072, maxEntryBytes: 65536, maxTotalBytes: 131072,
    maxMembers: 32, maxPathBytes: 256, maxDepth: 32, maxExtraBytes: 1024,
    maxCommentBytes: 1024, maxRetainedBytes: 32 * 1024 * 1024, chunkSize: 1024 }
};
const cell = (body: string, properties = "") => `<w:tc><w:tcPr>${properties}</w:tcPr>${body}</w:tc>`;
const paragraph = (text: string) => `<w:p><w:r><w:t>${text}</w:t></w:r></w:p>`;

async function fixture(rows: string, columns = 2) {
  const fs = createMemoryFuseFileSystem(), shell = new Shell({ fs }).use(docxCommands());
  try {
    await writeFuseFile(fs, "/content.json", new TextEncoder().encode(JSON.stringify({ version: 1,
      blocks: [{ kind: "paragraph", runs: [{ text: "Seed" }] }] })));
    const created = await shell.exec("docx create --content-file /content.json -o /seed.docx");
    assert.equal(created.exitCode, 0, created.stderr);
    const archive = await readDocumentArchive(new Uint8Array(await readFuseFile(fs, "/seed.docx") as Uint8Array), context);
    const document = `<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:tbl><w:tblGrid>${'<w:gridCol w:w="1000"/>'.repeat(columns)}</w:tblGrid>${rows}</w:tbl></w:body></w:document>`;
    await writeDocumentArchive({ ...archive, members: archive.members.map(member => member.name === "word/document.xml"
      ? { ...member, bytes: new TextEncoder().encode(document) } : member) }, {
      async write(chunk) { await writeFuseFile(fs, "/input.docx", chunk, { flag: "a" }); }
    }, { order: "input", compression: "store" }, context);
    return { fs, shell };
  } catch (error) { await shell.dispose(); await fs.destroy(); throw error; }
}

for (const wrapper of ["direct", "sdt", "customXml"]) {
  test(`bundled docx merges and splits ${wrapper} cells while retaining fields, bookmarks and omitted slots`, async () => {
    const marked = '<w:p><w:bookmarkStart w:id="1" w:name="Kept"/><w:r><w:fldChar w:fldCharType="begin"/><w:instrText> PAGE </w:instrText><w:fldChar w:fldCharType="separate"/><w:t>1</w:t><w:fldChar w:fldCharType="end"/></w:r><w:bookmarkEnd w:id="1"/></w:p>';
    const cells = cell(marked) + cell(paragraph("Right"));
    const wrapped = wrapper === "direct" ? cells : wrapper === "sdt"
      ? `<w:sdt><w:sdtPr/><w:sdtContent>${cells}</w:sdtContent></w:sdt>`
      : `<w:customXml w:element="cells"><w:customXmlPr/>${cells}</w:customXml>`;
    const { fs, shell } = await fixture(`<w:tr><w:trPr><w:gridAfter w:val="1"/></w:trPr>${wrapped}</w:tr>`, 3);
    try {
      const input = await readFuseFile(fs, "/input.docx");
      const merge = await shell.exec("docx tables merge /input.docx --table 1 --from A1 --to B1 --join paragraphs -o /merged.docx --json");
      assert.equal(merge.exitCode, 0, merge.stdout + merge.stderr);
      assert.equal(JSON.parse(merge.stdout).affected, 1);
      const split = await shell.exec("docx tables split /merged.docx --table 1 --cell A1 --rows 1 --cols 2 --distribute paragraphs -o /split.docx --json");
      assert.equal(split.exitCode, 0, split.stdout + split.stderr);
      for (const [file, texts] of [["merged", ["1\nRight"]], ["split", ["1", "Right"]]] as const) {
        const read = await shell.exec(`docx tables get /${file}.docx --table 1 --json`);
        assert.equal(read.exitCode, 0, read.stderr);
        const details = JSON.parse(read.stdout).data.item.details;
        assert.deepEqual(details.cells.map((cell: { text: string }) => cell.text), texts);
        assert.deepEqual(details.omitted, [{ row: 1, before: 0, after: 1 }]);
        const archive = await readDocumentArchive(new Uint8Array(await readFuseFile(fs, `/${file}.docx`) as Uint8Array), context);
        const xml = new TextDecoder().decode(archive.members.find(member => member.name === "word/document.xml")!.bytes);
        assert.ok(xml.includes('<w:bookmarkStart w:id="1" w:name="Kept"/>'));
        assert.ok(xml.includes('<w:bookmarkEnd w:id="1"/>'));
        for (const kind of ["begin", "separate", "end"]) assert.equal(xml.split(`w:fldCharType="${kind}"`).length, 2);
        assert.ok(xml.includes('<w:instrText> PAGE </w:instrText>'));
        if (wrapper !== "direct") assert.ok(xml.includes(`<w:${wrapper}`));
      }
      assert.deepEqual(await readFuseFile(fs, "/input.docx"), input);
    } finally { await shell.dispose(); await fs.destroy(); }
  });
}

test("bundled docx splits legacy horizontal merge carriers without losing content", async () => {
  const { fs, shell } = await fixture(`<w:tr>${cell(paragraph("Left"), '<w:hMerge w:val="restart"/>')}${cell(paragraph("Right"), '<w:hMerge/>')}</w:tr>`);
  try {
    const input = await readFuseFile(fs, "/input.docx");
    const split = await shell.exec("docx tables split /input.docx --table 1 --cell A1 --rows 1 --cols 2 --distribute paragraphs -o /split.docx --json");
    assert.equal(split.exitCode, 0, split.stdout + split.stderr);
    const read = await shell.exec("docx tables get /split.docx --table 1 --json");
    assert.equal(read.exitCode, 0, read.stderr);
    assert.deepEqual(JSON.parse(read.stdout).data.item.details.cells.map((cell: { text: string }) => cell.text), ["Left", "Right"]);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), input);
  } finally { await shell.dispose(); await fs.destroy(); }
});

test("bundled docx rejects merging across separate cell controls without overwriting output", async () => {
  const { fs, shell } = await fixture(`<w:tr><w:sdt><w:sdtPr/><w:sdtContent>${cell(paragraph("Left"))}</w:sdtContent></w:sdt>${cell(paragraph("Right"))}</w:tr>`);
  try {
    const input = await readFuseFile(fs, "/input.docx");
    const existing = new TextEncoder().encode("Retained output");
    await writeFuseFile(fs, "/output.docx", existing);
    const result = await shell.exec("docx tables merge /input.docx --table 1 --from A1 --to B1 --join paragraphs -o /output.docx --force --json");
    assert.equal(result.exitCode, 1, result.stdout + result.stderr);
    assert.equal(JSON.parse(result.stdout).errors[0].code, "unsupported-edit");
    assert.deepEqual(new Uint8Array(await readFuseFile(fs, "/output.docx") as Uint8Array), existing);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), input);
  } finally { await shell.dispose(); await fs.destroy(); }
});
