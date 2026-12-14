import { expect, it, onTestFinished } from "vitest";
import { createMemoryFuseFileSystem, readFuseFile, statFusePath, writeFuseFile } from "@poe-code/safe-fs/core";
import * as docx from "./index.js";
import { textContext, textFixture, paragraph, w } from "../tests/fixtures/text.js";
import { assertPreserved, readPackage } from "../tests/assertions.js";

const encoding = { order: "input", compression: "store" } as const;
const extension = 'xmlns:qa="urn:tabs-preservation" xmlns:mc="http://schemas.openxmlformats.org/markup-compatibility/2006" mc:Ignorable="qa"';

async function fixture(strict: boolean, tabs: string) {
  const properties = `<w:pPr><w:keepNext/>${tabs}<w:spacing w:after="120"/></w:pPr>`;
  return textFixture('<w:p><w:pPr><w:tabs/></w:pPr><w:r><w:t>Untouched paragraph</w:t></w:r></w:p>' + `<w:p>${properties}<w:r><w:t>日本 עברית 🌊</w:t></w:r></w:p>` +
    '<w:sectPr><w:headerReference w:type="default" r:id="header1"/><w:footerReference w:type="default" r:id="footer1"/></w:sectPr>', {
    styles: { kind: "styles", xml: `<w:styles xmlns:w="${w}"><w:style w:type="paragraph" w:styleId="Tabs"><w:name w:val="Tabs"/>${properties}</w:style></w:styles>` },
    header1: { kind: "header", xml: `<w:hdr xmlns:w="${w}">${paragraph("Retained header")}</w:hdr>` },
    footer1: { kind: "footer", xml: `<w:ftr xmlns:w="${w}">${paragraph("Retained footer")}</w:ftr>` }
  }, strict);
}

for (const strict of [false, true]) {
  const stop = `<w:tab w:pos="720" w:val="${strict ? "start" : "left"}"/>`;
  const last = '<w:tab w:pos="1440" w:val="center"/>';
  for (const route of ["paragraph", "style"] as const) {
    for (const index of [0, -1]) for (const count of [1, 2]) {
      it(`retains attributed tabs after deletion; strict=${strict}, ${route}, index=${index}, stops=${count}`, async () => {
        const input = await fixture(strict, `<w:tabs ${extension} qa:stamp="must-survive">${stop}${count === 2 ? last : ""}</w:tabs>`);
        const filesystem = createMemoryFuseFileSystem();
        onTestFinished(() => filesystem.destroy());
        await writeFuseFile(filesystem, "/input.docx", input);
        await writeFuseFile(filesystem, "/output.docx", new TextEncoder().encode("TAB-GUARD"));
        const context = { ...textContext, encoding, filesystem };
        const part = route === "paragraph" ? "word/document.xml" : "word/styles.xml";
        const output = index === -1 ? "/input.docx" : "/output.docx";
        let bytes: Uint8Array = input;
        for (let remaining = count; remaining > 0; remaining--) {
          const before = readPackage(bytes);
          const path = remaining === count ? "/input.docx" : output;
          const inputFile = { path, stat: await statFusePath(filesystem, path, { followFinal: false }) };
          const publication = path === output ? { inPlace: true } : { output, force: true };
          if (route === "paragraph") {
            await docx.editDocumentParagraphs(bytes, { operation: "paragraphs.set", input: inputFile,
              options: { paragraph: 2, tabStopDelete: index, ...publication } }, context);
          } else {
            await docx.editDocumentStyles(bytes, { operation: "styles.set", name: "Tabs", input: inputFile,
              tabStopDelete: index, ...publication }, context);
          }
          bytes = await readFuseFile(filesystem, output);
          const removed = count === 1 || (remaining === 2 ? index === 0 : index === -1) ? stop : last;
          const expected = new TextDecoder().decode(before.get(part)).replace(removed, "");
          assertPreserved(before, readPackage(bytes), new Map([[part, new TextEncoder().encode(expected)]]));
        }
        if (output !== "/input.docx") expect(await readFuseFile(filesystem, "/input.docx")).toEqual(input);
        expect(docx.validateDocumentArchive(await docx.readDocumentArchive(bytes, textContext)).valid).toBe(true);
      });
    }
  }

  it(`cleans up a plain last-stop container; strict=${strict}`, async () => {
    const tabs = `<w:tabs xmlns:w="${strict ? "http://purl.oclc.org/ooxml/wordprocessingml/main" : w}">${stop}</w:tabs>`;
    const input = await fixture(strict, tabs), before = readPackage(input);
    const filesystem = createMemoryFuseFileSystem();
    onTestFinished(() => filesystem.destroy());
    await writeFuseFile(filesystem, "/output.docx", new TextEncoder().encode("TAB-GUARD"));
    await docx.editDocumentParagraphs(input, { operation: "paragraphs.set", options: { paragraph: 2, tabStopDelete: -1, output: "/output.docx", force: true } }, { ...textContext, encoding, filesystem });
    const expected = new TextDecoder().decode(before.get("word/document.xml")).replace(tabs, "");
    assertPreserved(before, readPackage(await readFuseFile(filesystem, "/output.docx")), new Map([["word/document.xml", new TextEncoder().encode(expected)]]));
  });

  for (const failure of ["missing index", "opaque stop", "duplicate containers"] as const) for (const inPlace of [false, true]) {
    it(`preserves source and destination on ${failure}; strict=${strict}, inPlace=${inPlace}`, async () => {
      const ownedStop = failure === "opaque stop" ? stop.replace("/>", ' qa:owned="retain"/>') : stop;
      const tabs = `<w:tabs ${extension} qa:stamp="must-survive">${ownedStop}</w:tabs>`;
      const input = await fixture(strict, tabs + (failure === "duplicate containers" ? '<w:tabs/>' : ""));
      const filesystem = createMemoryFuseFileSystem();
      onTestFinished(() => filesystem.destroy());
      const sentinel = new TextEncoder().encode("TAB-GUARD");
      await writeFuseFile(filesystem, "/input.docx", input);
      await writeFuseFile(filesystem, "/output.docx", sentinel);
      await expect(docx.editDocumentParagraphs(input, {
        operation: "paragraphs.set",
        input: { path: "/input.docx", stat: await statFusePath(filesystem, "/input.docx", { followFinal: false }) },
        options: { paragraph: 2, tabStopDelete: failure === "missing index" ? 1 : -1,
          ...(inPlace ? { inPlace: true } : { output: "/output.docx", force: true }) }
      }, { ...textContext, encoding, filesystem })).rejects.toMatchObject({ code: "unsupported-edit" });
      expect(await readFuseFile(filesystem, "/input.docx")).toEqual(input);
      expect(await readFuseFile(filesystem, "/output.docx")).toEqual(sentinel);
    });
  }
}
