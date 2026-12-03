import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { layoutMermaid, parseMermaid, parseCssColor, type SceneTextLine } from "./index.js";

// Both language suites consume the same reviewed layout contract.
const fixtures = JSON.parse(readFileSync(new URL("../testdata/renderer-parity.json", import.meta.url), "utf8")) as {
  name: string; source: string; scenes: { theme: "light" | "dark"; width: number; height: number; text: unknown[][] }[];
}[];
for (const fixture of fixtures) test(`shared Rust/TypeScript layout: ${fixture.name}`, () => {
  for (const expected of fixture.scenes) {
    const scene = layoutMermaid(parseMermaid(fixture.source), { theme: expected.theme });
    const text: (string | number | boolean | readonly number[])[][] = [];
    const round = (n: number): number => Math.round(n * 100) / 100;
    const visit = (value: unknown): void => {
      if (!value || typeof value !== "object") return;
      if ("text" in value && "fontSize" in value && "x" in value) {
        const line = value as SceneTextLine;
        if (line.text) text.push([line.text, round(line.x - (line.align === "center" ? line.width / 2 : line.align === "right" ? line.width : 0)), round(line.y), round(line.width), line.fontSize, line.fontWeight >= 600, Object.values(parseCssColor(line.color))]);
        return;
      }
      for (const child of Object.values(value)) visit(child);
    };
    visit(scene);
    text.sort((a, b) => a[0]! < b[0]! ? -1 : a[0]! > b[0]! ? 1 : Number(a[1]) - Number(b[1]) || Number(a[2]) - Number(b[2]));
    assert.deepEqual({ width: scene.viewBox.width, height: scene.viewBox.height, text }, { width: expected.width, height: expected.height, text: expected.text }, expected.theme);
  }
});
