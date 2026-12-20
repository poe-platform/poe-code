import { describe, expect, it } from "vitest";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { mkdirFusePath, readFuseDirectory } from "@poe-code/safe-fs/runtime-core";
import { serializeContentEventChunks } from "./content/serializer.js";
import { PdfDocument, cosNumber, rgb, type PdfPage, type PdfRgbColor } from "./index.js";

const drawings: Record<string, (page: PdfPage, color: PdfRgbColor) => void> = {
  rectangle: (page, color) => page.drawRect({ x: 4, y: 4, width: 24, height: 24, fill: color, stroke: color, strokeWidth: 2 }),
  path: (page, color) => page.drawPath([
    { kind: "move", x: 4, y: 4 },
    { kind: "line", x: 28, y: 4 },
    { kind: "line", x: 28, y: 28 },
    { kind: "line", x: 4, y: 28 },
    { kind: "close" },
  ], { fill: color, stroke: color, strokeWidth: 2 }),
  line: (page, color) => page.drawLine({ x1: 4, y1: 16, x2: 28, y2: 16, stroke: color, strokeWidth: 4 }),
  text: (page, color) => page.drawText("H", { x: 4, y: 4, size: 24, color }),
};

for (const [name, draw] of Object.entries(drawings)) {
  describe(`${name} RGB serialization`, () => {
    it.each([[238, 244, 255], [34, 68, 136], [192, 0, 0], [0, 0, 0], [255, 255, 255]])(
      "preserves authored RGB (%i, %i, %i) through save and reload",
      (r, g, b) => {
        const color = rgb(r / 255, g / 255, b / 255);
        const document = PdfDocument.create();
        draw(document.addPage([32, 32]), color);
        const page = PdfDocument.load(document.save()).getPage(0);
        expect([page.width, page.height]).toEqual([32, 32]);
        const display = page.evaluateDisplayList();
        if (name === "text") {
          expect(page.extractText().trim()).toBe("H");
          expect(display.glyphs[0]!.color).toEqual(color);
        } else {
          expect(display.paths[0]!.strokeColor).toEqual(color);
          if (name !== "line") expect(display.paths[0]!.fillColor).toEqual(color);
        }
        const bitmap = page.renderToBitmap({ dpi: 72 });
        const pixels = new Set<string>();
        for (let offset = 0; offset < bitmap.data.length; offset += 4) {
          pixels.add(Array.from(bitmap.data.subarray(offset, offset + 4)).join(","));
        }
        expect(pixels.has(`${r},${g},${b},255`)).toBe(true);
      }
    );
  });
}

it("keeps geometry and line-width precision unchanged", () => {
  const document = PdfDocument.create();
  const page = document.addPage([32, 32]);
  page.drawRect({ x: 1 / 3, y: 2 / 3, width: 10, height: 10, strokeWidth: 1 / 3, stroke: rgb(34 / 255, 68 / 255, 136 / 255) });
  const content = new TextDecoder().decode(PdfDocument.load(document.save()).getPage(0).getRawContentStream());
  expect(content).toContain("0.333333 0.666667 10 10 re");
  expect(content).toContain("0.333333 w");
});

it("preserves colors supplied as direct graphics and text state operators", () => {
  const document = PdfDocument.create();
  const page = document.addPage([32, 32]);
  const color = rgb(34 / 255, 68 / 255, 136 / 255);
  const operands = [color.r, color.g, color.b].map(value => cosNumber(value));
  page.setContentAst([
    { kind: "state-op", operator: "RG", operands },
    { kind: "path-op", segments: [{ kind: "rect", x: 4, y: 4, width: 24, height: 24 }], paint: "S" },
    { kind: "text-object", commands: [{ kind: "state-op", operator: "rg", operands }] },
  ]);
  const saved = PdfDocument.load(document.save()).getPage(0);
  expect(saved.evaluateDisplayList().paths[0]!.strokeColor).toEqual(color);
  const content = new TextDecoder().decode(saved.getRawContentStream());
  expect(content).toContain(`${color.r} ${color.g} ${color.b} RG`);
  expect(content).toContain(`${color.r} ${color.g} ${color.b} rg`);
});

it("preserves RGB operands in retained graphics and text serialization", async () => {
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, "/scratch");
  const operands = [34, 68, 136].map(channel => cosNumber(channel / 255));
  const chunks: Uint8Array[] = [];
  for await (const chunk of serializeContentEventChunks([
    { kind: "state-op", operator: "RG", operands },
    { kind: "text-object", end: true, commands: [{ kind: "state-op", operator: "rg", operands }] },
  ], { fs, directory: "/scratch" }, { chunkBytes: 7 })) chunks.push(chunk);
  const expected = "0.13333333333333333 0.26666666666666666 0.5333333333333333";
  expect(Buffer.concat(chunks).toString()).toBe(`${expected} RG\nBT\n${expected} rg\nET`);
  expect(await readFuseDirectory(fs, "/scratch")).toEqual([]);
});
