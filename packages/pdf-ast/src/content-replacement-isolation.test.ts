import { describe, expect, it } from "vitest";
import { PdfDocument, parseContentStream, rgb, type PdfPage } from "./index.js";

const blue = rgb(0, 0, 1);
const drawings = {
  rectangle: (page: PdfPage) => page.drawRect({ x: 10, y: 10, width: 20, height: 20, fill: blue }),
  path: (page: PdfPage) => page.drawPath([
    { kind: "move", x: 10, y: 10 },
    { kind: "line", x: 30, y: 10 },
    { kind: "line", x: 10, y: 30 },
    { kind: "close" },
  ], { fill: blue }),
  text: (page: PdfPage) => page.drawText("H", { x: 10, y: 10, size: 20, color: blue }),
};
const replacements = {
  transform: "1 0 0 1 50 0 cm",
  clip: "0 0 1 1 re\nW\nn",
};

for (const [state, content] of Object.entries(replacements)) {
  describe(`replacing content with ${state} state`, () => {
    for (const [name, draw] of Object.entries(drawings)) {
      it(`isolates appended ${name} independently of discarded drawing and reload`, () => {
        const clean = PdfDocument.create();
        const cleanPage = clean.addPage([100, 60]);
        draw(cleanPage);
        const expected = cleanPage.renderToBitmap({ scale: 1 });

        for (const variant of ["fresh-raw", "drawn-raw", "fresh-ast", "drawn-ast", "drawn-ast-reloaded"]) {
          let document = PdfDocument.create();
          let page = document.addPage([100, 60]);
          if (variant.startsWith("drawn")) {
            page.drawRect({ x: 0, y: 0, width: 1, height: 1, fill: rgb(1, 0, 0) });
          }
          if (variant.endsWith("raw")) page.setRawContentStream(content);
          else page.setContentAst(parseContentStream(new TextEncoder().encode(content)));
          expect(new TextDecoder().decode(page.getRawContentStream()).trim(), variant).toBe(content);
          if (variant.endsWith("reloaded")) {
            document = PdfDocument.load(document.save());
            page = document.getPage(0);
          }
          draw(page);
          expect(page.renderToBitmap({ scale: 1 }), variant).toEqual(expected);
          expect(PdfDocument.load(document.save()).getPage(0).renderToBitmap({ scale: 1 }), variant).toEqual(expected);
        }
      });
    }
  });
}

it.each(["empty", "raw", "ast"])("keeps repeated drawing flat and reuses the %s content stream", initial => {
  const document = PdfDocument.create();
  const page = document.addPage([100, 60]);
  if (initial === "raw") page.setRawContentStream(replacements.transform);
  if (initial === "ast") {
    page.drawRect({ x: 0, y: 0, width: 1, height: 1, fill: blue });
    page.setContentAst(parseContentStream(new TextEncoder().encode(replacements.transform)));
  }
  const image = document.embedRgbImage(1, 1, new Uint8Array([0, 0, 255]));
  const append = () => {
    for (const draw of Object.values(drawings)) draw(page);
    page.drawImage(image, { x: 40, y: 10, width: 10, height: 10 });
  };
  append();
  const objectCount = document.cos.objects.size;
  for (let i = 0; i < 4; i++) append();
  const ast = page.getContentAst();
  expect(ast).toHaveLength(20 + (initial === "empty" ? 0 : 1));
  for (const group of ast) {
    expect(group.kind).toBe("graphics-group");
    if (group.kind === "graphics-group") {
      expect(group.ops.some(node => node.kind === "graphics-group")).toBe(false);
    }
  }
  expect(document.cos.objects.size).toBe(objectCount);
});

it("scales existing content while leaving subsequent drawing in page coordinates", () => {
  const document = PdfDocument.create();
  const page = document.addPage([100, 60]);
  drawings.rectangle(page);
  page.scaleContent(2, 0.5);
  drawings.rectangle(page);

  const expected = PdfDocument.create().addPage([100, 60]);
  expected.drawRect({ x: 20, y: 5, width: 40, height: 10, fill: blue });
  drawings.rectangle(expected);
  expect(page.renderToBitmap({ scale: 1 })).toEqual(expected.renderToBitmap({ scale: 1 }));
  expect(page.getContentAst()).toHaveLength(2);
  expect(PdfDocument.load(document.save()).getPage(0).renderToBitmap({ scale: 1 }))
    .toEqual(expected.renderToBitmap({ scale: 1 }));
});


it.each([false, true])("preserves isolated replacement drawing positions (marked=%s)", marked => {
  const page = PdfDocument.create().addPage([100, 60]);
  drawings.rectangle(page);
  const original = page.getContentAst();
  const content = marked ? [{ kind: "marked-content" as const, tag: "Artifact", children: original }] : original;
  page.setContentAst(content);
  drawings.text(page);
  expect(page.getContentAst().slice(0, content.length)).toEqual(content);
  expect(page.getContentAst()).toHaveLength(content.length + 1);
});

it("isolates unscoped state inside replacement marked content", () => {
  const page = PdfDocument.create().addPage([100, 60]);
  page.setContentAst([{ kind: "marked-content", tag: "Artifact", children: parseContentStream(new TextEncoder().encode(replacements.transform)) }]);
  drawings.rectangle(page);
  const expected = PdfDocument.create().addPage([100, 60]);
  drawings.rectangle(expected);
  expect(page.renderToBitmap({ scale: 1 })).toEqual(expected.renderToBitmap({ scale: 1 }));
});
