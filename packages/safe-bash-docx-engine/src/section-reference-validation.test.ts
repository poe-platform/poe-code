import { describe, expect, it } from "vitest";
import { documentDialects } from "./dialect.js";
import type { DocumentArchive } from "./archive.js";
import { validateDocumentArchive } from "./validation.js";

for (const [dialect, { w, r }] of Object.entries(documentDialects)) {
  for (const kind of ["header", "footer"]) {
    describe(`${dialect} ${kind} relationship validation`, () => {
      function document(attribute = 'r:id="story"', relationship = `<Relationship Id="story" Type="${r}/${kind}" Target="story.xml"/>`): DocumentArchive {
        const parts = {
          "[Content_Types].xml": `<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/><Override PartName="/word/story.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.${kind}+xml"/></Types>`,
          "_rels/.rels": `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="main" Type="${r}/officeDocument" Target="word/document.xml"/></Relationships>`,
          "word/document.xml": `<w:document xmlns:w="${w}" xmlns:r="${r}"><w:body><w:p/><w:sectPr><w:${kind}Reference w:type="default" ${attribute}/></w:sectPr></w:body></w:document>`,
          "word/_rels/document.xml.rels": `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${relationship}</Relationships>`,
          "word/story.xml": `<w:${kind === "header" ? "hdr" : "ftr"} xmlns:w="${w}"><w:p><w:r><w:t>FOOTER-017</w:t></w:r></w:p></w:${kind === "header" ? "hdr" : "ftr"}>`
        };
        return { comment: new Uint8Array(), members: Object.entries(parts).map(([name, xml]) => ({
          name, bytes: new TextEncoder().encode(xml), directory: false, modified: new Date(0)
        })) };
      }

      it.each([
        'r:id="story"',
        `rel:id="story" xmlns:rel="${r}"`
      ])("accepts the expanded relationship name: %s", attribute => {
        expect(validateDocumentArchive(document(attribute))).toMatchObject({ valid: true, diagnostics: [] });
      });

      it.each(['', 'w:id="story"', 'id="story"', 'r:id=""', 'r:embed="story"'])
        ("rejects a missing required relationship ID: %s", attribute => {
          expect(validateDocumentArchive(document(attribute))).toMatchObject({ valid: false,
            diagnostics: expect.arrayContaining([expect.objectContaining({ code: "relationship-reference", part: "/word/document.xml", location: expect.stringContaining(`${kind}Reference`) })])
          });
        });

      it.each([
        ["missing relationship", ""],
        ["wrong relationship type", `<Relationship Id="story" Type="${r}/hyperlink" Target="story.xml"/>`],
        ["external target", `<Relationship Id="story" Type="${r}/${kind}" Target="https://example.com/story.xml" TargetMode="External"/>`],
        ["missing target part", `<Relationship Id="story" Type="${r}/${kind}" Target="missing.xml"/>`],
        ["fragment target", `<Relationship Id="story" Type="${r}/${kind}" Target="story.xml#fragment"/>`],
        ["duplicate relationship", `<Relationship Id="story" Type="${r}/${kind}" Target="story.xml"/><Relationship Id="story" Type="${r}/${kind}" Target="story.xml"/>`]
      ])("rejects %s", (_name, relationship) => {
        expect(validateDocumentArchive(document('r:id="story"', relationship)).valid).toBe(false);
      });
    });
  }
}
