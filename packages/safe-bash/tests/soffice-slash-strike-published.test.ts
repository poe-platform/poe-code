import assert from "node:assert/strict";
import {test} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createStoredZipArchive, evalSyncSoffice} from "../src/commands/soffice/index.js";

test("bundled soffice clips slash strikes around nested off spans", () => {
  const input = createStoredZipArchive({
    "content.xml": new TextEncoder().encode(`<office:document-content xmlns:office="office" xmlns:style="style" xmlns:text="text" xmlns:fo="fo"><office:automatic-styles><style:style style:name="On" style:family="paragraph"><style:text-properties fo:font-family="Arial" fo:font-size="18pt" style:text-line-through-style="solid" style:text-line-through-type="double" style:text-line-through-text="/"/></style:style><style:style style:name="Off" style:family="text"><style:text-properties style:text-line-through-style="none"/></style:style></office:automatic-styles><office:body><office:text><text:p text:style-name="On">A<text:span text:style-name="Off">B</text:span>C</text:p></office:text></office:body></office:document-content>`)
  });
  const original = input.slice(), files = new Map([["/input.odt", input]]);
  assert.notEqual(evalSyncSoffice(["--convert-to", "pdf", "/input.odt"],
    path => files.get(path), (path, bytes) => {files.set(path, bytes); return true;}), undefined);
  assert.deepEqual(files.get("/input.odt"), original);
  assert.deepEqual([...files.keys()], ["/input.odt", "/input.pdf"]);
  const page = PdfDocument.load(files.get("/input.pdf")!).getPage(0).evaluateDisplayList();
  const body = page.glyphs.filter(glyph => glyph.unicode !== "/"), marks = page.glyphs.filter(glyph => glyph.unicode === "/");
  assert.equal(body.map(glyph => glyph.unicode).join(""), "ABC");
  assert.equal(marks.length, 6);
  assert.equal(page.paths.length, 0);
  const middle = body[1]!.matrix[4] + body[1]!.advanceWidth / 2;
  for (const mark of marks) {
    const clip = mark.clipPaths?.at(-1);
    assert.ok(clip);
    const segments = "segments" in clip ? clip.segments : clip;
    const xs = segments.flatMap(segment => segment.kind === "move" || segment.kind === "line" ? [segment.x] : segment.kind === "rect" ? [segment.x, segment.x + segment.width] : []);
    assert.ok(Math.max(...xs) < middle || Math.min(...xs) > middle, "off span remains outside each decoration clip");
  }
});
