import assert from "node:assert/strict";
import {it} from "node:test";
import {PdfDocument, encodePng} from "@poe-code/pdf-ast";
import {createStoredZipArchive, runSofficeCli} from "./index.js";

for (const placement of ["inline", "page", "table"] as const)
it(`keeps contrast per frame when ${placement} pictures share a transparent resource`, async () => {
  const encode = (text: string) => new TextEncoder().encode(text);
  const frame = (style: string) => `<draw:frame draw:style-name="${style}" text:anchor-type="${placement === "page" ? "page" : "as-char"}" svg:x="54pt" svg:y="72pt" svg:width="72pt" svg:height="36pt"><draw:image xlink:href="picture.png"/></draw:frame>`;
  const paragraphs = `<text:p>${frame("Adjusted")}</text:p><text:p>${frame("Plain")}</text:p>`;
  const png = encodePng({width: 1, height: 1, data: Uint8Array.of(225, 35, 45, 128)});
  const input = createStoredZipArchive({
    "content.xml": encode(`<office:document-content xmlns:office="office" xmlns:style="style" xmlns:draw="draw" xmlns:text="text" xmlns:svg="svg" xmlns:xlink="xlink" xmlns:table="table"><office:automatic-styles><style:style style:name="Adjusted" style:family="graphic"><style:graphic-properties draw:contrast="25%"/></style:style></office:automatic-styles><office:body><office:text>${placement === "table" ? `<table:table><table:table-row><table:table-cell>${paragraphs}</table:table-cell></table:table-row></table:table>` : paragraphs}</office:text></office:body></office:document-content>`),
    "picture.png": png
  });
  const original = input.slice(), files = new Map([["/doc.odt", input]]);
  const result = await runSofficeCli(["--convert-to", "pdf", "/doc.odt"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  const display = PdfDocument.load(files.get("/doc.pdf")!).getPage(0).evaluateDisplayList();
  assert.equal(display.images.length, 2);
  assert.deepEqual(display.images[0]!.decodedRgba, Uint8Array.of(255, 4, 18, 128));
  assert.deepEqual(display.images[1]!.decodedRgba, Uint8Array.of(225, 35, 45, 128));
  assert.deepEqual(files.get("/doc.odt"), original);
});
