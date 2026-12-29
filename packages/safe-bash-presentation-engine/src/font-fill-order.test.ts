import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import * as sdk from "./index.js";
import { Font } from "./text-paragraphs.js";
import { parseXmlPart } from "./xml.js";

const context = {
  limits: { maxBytes: 1000000, maxReads: 1000, chunkBytes: 4096 },
  archiveLimits: {
    maxArchiveBytes: 1000000,
    maxEntryBytes: 100000,
    maxTotalBytes: 1000000,
    maxMembers: 100,
    maxPathBytes: 256,
    maxDepth: 16,
    maxPaxBytes: 1024,
    maxTextBytes: 100000,
    chunkSize: 4096
  },
  xmlLimits: { maxBytes: 100000, maxNodes: 10000, maxDepth: 40 },
  relationshipLimits: { maxBytes: 100000, maxParts: 100, maxRelationships: 200 }
};
beforeAll(() => {
  const timer = globalThis.setTimeout;
  vi.spyOn(globalThis, "setTimeout").mockImplementation(((callback: () => void, delay?: number) =>
    delay === 0 ? setImmediate(callback) : timer(callback, delay)) as typeof setTimeout);
});
afterAll(() => vi.restoreAllMocks());

for (const dialect of ["transitional", "strict"] as const) {
  const namespace =
    dialect === "strict"
      ? "http://purl.oclc.org/ooxml/drawingml/main"
      : "http://schemas.openxmlformats.org/drawingml/2006/main";
  describe(dialect, () => {
    it.each(["gradient", "patterned"] as const)(
      "keeps shape and line %s fills in order",
      (kind) => {
        const shape = new sdk.Shape(
          parseXmlPart(
            new TextEncoder().encode(
              `<p:sp xmlns:p="${dialect === "strict" ? "http://purl.oclc.org/ooxml/presentationml/main" : "http://schemas.openxmlformats.org/presentationml/2006/main"}" xmlns:a="${namespace}"><p:spPr><a:xfrm/><a:prstGeom prst="rect"/><a:ln><a:prstDash val="solid"/><a:round/></a:ln><a:effectLst/></p:spPr></p:sp>`
            )
          )
        );
        shape.fill[kind]();
        shape.line.fill[kind]();
        const properties = shape.xml.root.children[0]!;
        const fill = kind === "gradient" ? "gradFill" : "pattFill";
        expect(properties.children.map((node) => node.name.localName)).toEqual([
          "xfrm",
          "prstGeom",
          fill,
          "ln",
          "effectLst"
        ]);
        expect(properties.children[3]!.children.map((node) => node.name.localName)).toEqual([
          fill,
          "prstDash",
          "round"
        ]);
      }
    );
    for (const owner of ["rPr", "defRPr", "endParaRPr"]) {
      for (const kind of ["solid", "background", "gradient", "patterned"] as const) {
        it.each([
          "effectLst",
          "effectDag",
          "highlight",
          "uLnTx",
          "uLn",
          "uFillTx",
          "uFill",
          "latin",
          "ea",
          "cs",
          "sym",
          "hlinkClick",
          "hlinkMouseOver",
          "rtl",
          "extLst"
        ])(`inserts ${owner} ${kind} after its outline and before %s`, (successor) => {
          const retained = `<a:${successor}/>`;
          let document = parseXmlPart(
            new TextEncoder().encode(
              `<a:${owner} xmlns:a="${namespace}"><a:ln/>${retained}</a:${owner}>`
            )
          );
          const font = new Font({
            read: () => ({ document, node: document.root }),
            write: (next) => {
              document = next;
            }
          });
          font.fill[kind]();
          const fill = {
            solid: "solidFill",
            background: "noFill",
            gradient: "gradFill",
            patterned: "pattFill"
          }[kind];
          expect(document.root.children.map((node) => node.name.localName)).toEqual([
            "ln",
            fill,
            successor
          ]);
          font.italic = true;
          expect(font.italic).toBe(true);
          expect(document.markup(document.root)).toContain(retained);
          font.fill.background();
          font.fill.solid();
          expect(document.root.children.map((node) => node.name.localName)).toEqual([
            "ln",
            "solidFill",
            successor
          ]);
        });
      }
    }

    for (const owner of ["run", "paragraph", "cellrun"] as const) {
      for (const order of ["name-color", "color-name", "name"] as const) {
        for (const reopen of [false, true]) {
          it.each(["italic", "bold", "size", "name"] as const)(
            `${owner} ${order} ${reopen ? "reopened" : "live"} preserves formatting after %s`,
            async (edit) => {
              let deck = await sdk.Presentation(
                await sdk.createPresentation({ dialect, slides: [{}] }, context),
                context
              );
              const slide = deck.slides[0]!;
              if (owner === "cellrun") {
                slide.shapes.add_table(
                  1,
                  1,
                  new sdk.Inches(1),
                  new sdk.Inches(1),
                  new sdk.Inches(4),
                  new sdk.Inches(1)
                );
              } else {
                slide.shapes.add_textbox(
                  new sdk.Inches(1),
                  new sdk.Inches(1),
                  new sdk.Inches(4),
                  new sdk.Inches(1)
                );
              }
              const frame = () =>
                owner === "cellrun"
                  ? (deck.slides[0]!.shapes[0] as sdk.GraphicFrame).table.cell(0, 0).text_frame
                  : (deck.slides[0]!.shapes[0] as sdk.Shape).text_frame;
              frame().text = "Report";
              const font = () =>
                owner === "paragraph"
                  ? frame().paragraphs[0]!.font
                  : frame().paragraphs[0]!.runs[0]!.font;
              for (const op of order.split("-")) {
                if (op === "name") font().name = "DejaVu Sans";
                else font().color.rgb = new sdk.RGBColor(0, 51, 102);
              }
              const assertOrder = () => {
                const xml = new TextDecoder().decode(frame().xml.bytes());
                if (order !== "name") {
                  expect(xml.indexOf(":solidFill")).toBeLessThan(xml.indexOf(":latin"));
                }
              };
              assertOrder();
              if (reopen) deck = await sdk.Presentation(await deck.save(), context);
              if (edit === "size") font().size = new sdk.Pt(18);
              else if (edit === "name") font().name = "Liberation Sans";
              else font()[edit] = true;
              deck = await sdk.Presentation(await deck.save(), context);
              expect(frame().text).toBe("Report");
              expect(font().name).toBe(edit === "name" ? "Liberation Sans" : "DejaVu Sans");
              if (edit === "size") expect(font().size?.pt).toBe(18);
              else if (edit !== "name") expect(font()[edit]).toBe(true);
              assertOrder();
              if (order !== "name") expect(font().color.rgb?.toString()).toBe("003366");
            }
          );
        }
      }
    }
  });
}
