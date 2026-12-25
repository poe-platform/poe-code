import { readFileSync } from "node:fs";
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { CategoryChartData } from "./chart-data-model.js";
import { XL_CHART_TYPE } from "./chart-enums.js";
import { Inches } from "./length.js";
import { Presentation } from "./presentation-model.js";
import { GraphicFrame } from "./slide-model.js";

// Recorded with python-pptx 1.0.2: one blank slide, categories Alpha/Café/Ω,
// series Readings=[4, 5, 6], and RADAR/RADAR_MARKERS/RADAR_FILLED in that order.
// The upstream getter returned these values both before and after saving.
const reference = [
  ["RADAR", -4151],
  ["RADAR_MARKERS", 81],
  ["RADAR_FILLED", 82]
] as const;

beforeAll(() => {
  const timer = globalThis.setTimeout;
  vi.spyOn(globalThis, "setTimeout").mockImplementation(((callback: () => void, delay?: number) =>
    delay === 0 ? setImmediate(callback) : timer(callback, delay)) as typeof setTimeout);
});
afterAll(() => vi.restoreAllMocks());

it.each(["current", "python-pptx 1.0.2"])(
  "matches recorded radar getter values from the %s writer before and after saving",
  async (writer) => {
    const model = await Presentation(
      writer === "current"
        ? undefined
        : readFileSync(new URL("../tests/fixtures/python-radar.pptx", import.meta.url))
    );
    if (writer === "current") {
      const slide = model.slides.add_slide(model.slide_layouts[0]!);
      const data = new CategoryChartData();
      data.categories = ["Alpha", "Café", "Ω"];
      data.add_series("Readings", [4, 5, 6]);
      for (const [name] of reference)
        slide.shapes.add_chart(XL_CHART_TYPE[name], Inches(1), Inches(1), Inches(4), Inches(3), data);
    }
    const before = reference.map((_, index) => {
      const shape = model.slides[0]!.shapes[index];
      expect(shape).toBeInstanceOf(GraphicFrame);
      return (shape as GraphicFrame).chart.part.blob;
    });
    for (const reopen of [false, true]) {
      const deck = reopen ? await Presentation(await model.save()) : model;
      for (const [index, [, expected]] of reference.entries()) {
        const chart = (deck.slides[0]!.shapes[index] as GraphicFrame).chart;
        expect.soft(chart.chart_type).toBe(expected);
        expect(chart.part.blob).toEqual(before[index]);
      }
    }
  }
);
