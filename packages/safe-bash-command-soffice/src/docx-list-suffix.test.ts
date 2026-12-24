import assert from "node:assert/strict";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { PDFDocument, PDFDict, PDFName, PDFArray, PDFNumber } from "pdf-lib";
import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, runSofficeCli, runSofficeCliSync, runSofficeFileCli } from "./index.js";

const encode = (text: string) => new TextEncoder().encode(text);
type Route = "sync" | "async" | "file" | "command";
function document(suffix: string | undefined, tabs = '', levelTabs = '<w:tab w:val="num" w:pos="1080"/>', body = 'First', marker = '%1.', override = '') {
  return createStoredZipArchive({
    'word/document.xml': encode(`<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${[1, 2].map(() => `<w:p><w:pPr><w:numPr><w:ilvl w:val="0"/><w:numId w:val="1"/></w:numPr><w:tabs>${tabs}</w:tabs></w:pPr><w:commentRangeStart w:id="1"/><w:r><w:rPr><w:b/><w:color w:val="CC0000"/></w:rPr><w:t>${body}</w:t></w:r><w:commentRangeEnd w:id="1"/><w:r><w:commentReference w:id="1"/></w:r></w:p>`).join('')}<w:sectPr><w:pgSz w:w="5760" w:h="15840"/><w:pgMar w:top="1440" w:left="1440" w:right="1440" w:bottom="1440"/></w:sectPr></w:body></w:document>`),
    'word/numbering.xml': encode(`<w:numbering xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:abstractNum w:abstractNumId="1"><w:lvl w:ilvl="0"><w:start w:val="1"/><w:numFmt w:val="decimal"/><w:lvlText w:val="${marker}"/>${suffix === undefined ? '' : `<w:suff w:val="${suffix}"/>`}<w:pPr><w:tabs>${levelTabs}</w:tabs><w:ind w:left="720" w:hanging="360"/></w:pPr></w:lvl></w:abstractNum><w:num w:numId="1"><w:abstractNumId w:val="1"/>${override}</w:num></w:numbering>`),
    'word/_rels/document.xml.rels': encode('<Relationships><Relationship Id="comments" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/comments" Target="comments.xml"/></Relationships>'),
    'word/comments.xml': encode('<w:comments xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:comment w:id="1" w:author="Reviewer"><w:p><w:r><w:t>Comment</w:t></w:r></w:p></w:comment></w:comments>')
  });
}
async function convert(input: Uint8Array, route: Route) {
  const original = input.slice(), fs = createMemoryFuseFileSystem(), files = new Map([["/input.docx", input]]);
  const args = ["--convert-to", "pdf", "/input.docx"];
  let stderr = '';
  const io = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {stderr += new TextDecoder().decode(bytes);}}};
  try {
    await writeFuseFile(fs, '/input.docx', input);
    const result = route === 'sync' ? runSofficeCliSync(args, files) : route === 'async' ? await runSofficeCli(args, files)
      : route === 'file' ? await runSofficeFileCli(args, {filesystem: fs, ...io})
      : await createSofficeCommand().execute({fs, cwd: '/', signal: new AbortController().signal, command: 'soffice', env: {}, ...createCommandArguments(args), stdin: toByteSource(''), ...io});
    assert.equal(result.exitCode, 0, 'stderr' in result ? result.stderr : stderr);
    assert.deepEqual(files.get('/input.docx'), original);
    assert.deepEqual(await readFuseFile(fs, '/input.docx'), original);
    assert.deepEqual((await readFuseDirectory(fs, '/')).map(entry => new TextDecoder().decode(entry.name)).sort(), route === 'sync' || route === 'async' ? ['input.docx'] : ['input.docx', 'input.pdf']);
    return route === 'sync' || route === 'async' ? files.get('/input.pdf')! : await readFuseFile(fs, '/input.pdf');
  } finally { await fs.destroy(); }
}

for (const route of ['sync', 'async', 'file', 'command'] as const) {
  for (const suffix of ['space', 'nothing', 'tab', undefined]) it(`honors ${suffix ?? 'omitted'} list suffix, styles and counters (${route})`, async () => {
    const pdf = PdfDocument.load(await convert(document(suffix), route));
    const glyphs = pdf.getPage(0).evaluateDisplayList().glyphs;
    const lines = [...new Set(glyphs.map(g => g.baselineY))].map(y => glyphs.filter(g => g.baselineY === y));
    assert.equal(lines.length, 2);
    for (const [index, line] of lines.entries()) {
      assert.equal(line.map(g => g.unicode).join(''), `${index + 1}.${suffix === 'space' ? ' ' : ''}First`);
      const body = line.find(g => g.unicode === 'F')!, dot = line.find(g => g.unicode === '.')!;
      const expected = suffix === 'nothing' ? dot.matrix[4] + dot.advanceWidth : suffix === 'space' ? line.find(g => g.unicode === ' ')!.matrix[4] + line.find(g => g.unicode === ' ')!.advanceWidth : 126.1;
      // Native labels end at a rounded twip: F starts at 100.95 or 98.45pt.
      assert.ok(Math.abs(body.matrix[4] - expected) < 0.05, `${body.matrix[4]} != ${expected}`);
      assert.notEqual(body.fontName, dot.fontName, 'body style begins after the full label and suffix');
      assert.deepEqual(body.color, {r: 0.8, g: 0, b: 0});
    }
  });
  for (const [name, tabs, levelTabs, expected] of [
    ['paragraph', '<w:tab w:val="left" w:pos="1440"/>', '', 144],
    ['override', '<w:tab w:val="left" w:pos="1440"/><w:tab w:val="clear" w:pos="1080"/>', '<w:tab w:val="num" w:pos="1080"/>', 144],
    ['default grid', '', '', 108]
  ] as const) it(`uses ${name} tab stop for omitted suffix (${route})`, async () => {
    const glyphs = PdfDocument.load(await convert(document(undefined, tabs, levelTabs), route)).getPage(0).evaluateDisplayList().glyphs;
    assert.equal(glyphs.find(g => g.unicode === 'F')!.matrix[4], expected + 0.1);
  });
  it(`honors the selected level override's suffix (${route})`, async () => {
    const override = '<w:lvlOverride w:ilvl="0"><w:startOverride w:val="7"/><w:lvl w:ilvl="0"><w:numFmt w:val="decimal"/><w:lvlText w:val="%1)"/><w:suff w:val="nothing"/></w:lvl></w:lvlOverride>';
    const glyphs = PdfDocument.load(await convert(document('space', '', '', 'First', '%1.', override), route)).getPage(0).evaluateDisplayList().glyphs;
    assert.equal(glyphs.map(g => g.unicode).join(''), '7)First8)First');
  });
  for (const suffix of ['nothing', 'space', 'tab']) it(`keeps Unicode label offsets and wrapped continuation (${suffix}, ${route})`, async () => {
    const bytes = await convert(document(suffix, '', '', 'First café second third fourth END', 'é%1.'), route);
    const glyphs = PdfDocument.load(bytes).getPage(0).evaluateDisplayList().glyphs;
    assert.equal(glyphs.map(g => g.unicode).join('').split(' ').join(''), 'é1.FirstcafésecondthirdfourthENDé2.FirstcafésecondthirdfourthEND');
    const lines = [...new Set(glyphs.map(g => g.baselineY))].map(y => glyphs.filter(g => g.baselineY === y));
    assert.ok(lines.length > 2);
    for (const line of lines) if (line[0]!.unicode !== 'é') assert.equal(line[0]!.matrix[4], 108.1, 'continuation retains the paragraph indent');
    if (route === 'sync') return; // Comments are exported by the retained APIs.
    const pdf = await PDFDocument.load(bytes), annotations = pdf.getPage(0).node.Annots()!;
    assert.equal(annotations.size(), 2);
    for (const [index, last] of glyphs.filter(g => g.unicode === 'D').entries()) {
      const rect = annotations.lookup(index, PDFDict).lookup(PDFName.of('Rect'), PDFArray);
      assert.ok(Math.abs(rect.lookup(0, PDFNumber).asNumber() - (last.bbox[2] - 0.1)) < 0.1, 'comment stays at the range endpoint');
    }
  });
}
