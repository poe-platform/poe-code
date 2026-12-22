import { describe, expect, it } from "vitest";
import { documentDialects } from "./dialect.js";
import { validateDocumentArchive, type DocumentArchive } from "./index.js";

for (const [dialect, { w, r, m }] of Object.entries(documentDialects)) {
  for (const prefix of ["m:", "math:", ""]) describe(`${dialect} OMML with ${prefix || "default namespace"}`, () => {
    const attributePrefix = prefix || "math:";
    const run = (text: string) => `<${prefix}r><${prefix}t>${text}</${prefix}t></${prefix}r>`;
    const rows = [["α", "β"], ["γ", "δ"]].map(row =>
      `<${prefix}mr>${row.map(text => `<${prefix}e>${run(text)}</${prefix}e>`).join("")}</${prefix}mr>`).join("");
    const properties = `<${prefix}mcs><${prefix}mc><${prefix}mcPr><${prefix}count ${attributePrefix}val="2"/><${prefix}mcJc ${attributePrefix}val="center"/></${prefix}mcPr></${prefix}mc></${prefix}mcs>`;
    const matrix = (name = "m", property = "mPr") =>
      `<${prefix}${name}>${property ? `<${prefix}${property}>${properties}</${prefix}${property}>` : ""}${rows}</${prefix}${name}>`;
    const equation = (body: string) => `<${prefix}oMath xmlns${prefix ? ":" + prefix.slice(0, -1) : ""}="${m}" ${prefix === "math:" ? "" : `xmlns:math="${m}"`}>${body}</${prefix}oMath>`;
    function archive(body: string, header = ""): DocumentArchive {
      const parts: Record<string, string> = {
        "[Content_Types].xml": `<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>${header ? '<Override PartName="/word/header.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.header+xml"/>' : ""}</Types>`,
        "_rels/.rels": `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="main" Type="${r}/officeDocument" Target="word/document.xml"/></Relationships>`,
        "word/document.xml": `<w:document xmlns:w="${w}"><w:body><w:p>${body}</w:p></w:body></w:document>`
      };
      if (header) {
        parts["word/_rels/document.xml.rels"] = `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="header" Type="${r}/header" Target="header.xml"/></Relationships>`;
        parts["word/header.xml"] = `<w:hdr xmlns:w="${w}"><w:p>${header}</w:p></w:hdr>`;
      }
      return { comment: new Uint8Array(), members: Object.entries(parts).map(([name, xml]) => ({
        name, bytes: new TextEncoder().encode(xml), directory: false, modified: new Date(0)
      })) };
    }

    it.each([["mtx", "mPr"], ["m", "mtxPr"], ["matrix", "mPr"]])("rejects unknown %s/%s despite intact Greek cells", (name, property) => {
      const unknown = name === "m" ? property : name;
      const report = validateDocumentArchive(archive(equation(matrix(name, property))));
      expect(report).toMatchObject({ valid: false,
        checks: expect.arrayContaining([{ id: "structure", status: "failed" }]),
        diagnostics: [expect.objectContaining({ code: "unknown-math-element", part: "/word/document.xml",
          location: expect.stringContaining(`/${unknown}[`), message: expect.stringContaining(unknown) })]
      });
    });

    it.each(["", "mPr"])("accepts a matrix with optional '%s' and neighboring equations outside the editing grammar", property => {
      const radical = `<${prefix}rad><${prefix}radPr><${prefix}degHide ${attributePrefix}val="1"/></${prefix}radPr><${prefix}deg/><${prefix}e>${run("x")}</${prefix}e></${prefix}rad>`;
      const sum = `<${prefix}nary><${prefix}naryPr><${prefix}chr ${attributePrefix}val="∑"/></${prefix}naryPr><${prefix}sub>${run("1")}</${prefix}sub><${prefix}sup>${run("n")}</${prefix}sup><${prefix}e>${run("k")}</${prefix}e></${prefix}nary>`;
      const report = validateDocumentArchive(archive(equation(radical) + equation(matrix("m", property)) + equation(sum)));
      expect(report).toMatchObject({ valid: true, diagnostics: [],
        checks: expect.arrayContaining([{ id: "structure", status: "passed" }, { id: "extension-coverage", status: "unvalidated" }]),
        warnings: expect.arrayContaining([expect.stringContaining("no full conformance")])
      });
    });

    it("locates unknown math in a related story and applies diagnostic limits", () => {
      const input = archive(equation(matrix()), equation(matrix("mtx", "mtxPr")));
      expect(validateDocumentArchive(input).diagnostics).toEqual([
        expect.objectContaining({ code: "unknown-math-element", part: "/word/header.xml", location: "/hdr[1]/p[1]/oMath[1]/mtx[1]" }),
        expect.objectContaining({ code: "unknown-math-element", part: "/word/header.xml", location: "/hdr[1]/p[1]/oMath[1]/mtx[1]/mtxPr[1]" })
      ]);
      expect(() => validateDocumentArchive(input, { maxDiagnostics: 1 })).toThrowError(expect.objectContaining({ code: "limit-exceeded" }));
    });

    it("checks the active MCE branch while preserving opaque extension payloads", () => {
      const choice = (active: string, fallback: string) => `<mc:AlternateContent xmlns:mc="http://schemas.openxmlformats.org/markup-compatibility/2006"><mc:Choice Requires="w">${active}</mc:Choice><mc:Fallback>${fallback}</mc:Fallback></mc:AlternateContent>`;
      expect(validateDocumentArchive(archive(choice(equation(matrix()), equation(matrix("mtx"))))).valid).toBe(true);
      expect(validateDocumentArchive(archive(choice(equation(matrix("mtx")), equation(matrix())))).valid).toBe(false);
      expect(validateDocumentArchive(archive('<m:mtx xmlns:m="urn:extension" xmlns:mc="http://schemas.openxmlformats.org/markup-compatibility/2006" mc:Ignorable="m"/>')).valid).toBe(true);
    });
  });
}
