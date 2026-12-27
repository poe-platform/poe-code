import { expect, test } from "vitest";
import { decodePng } from "@poe-code/pdf-ast";
import { renderSvgDocument } from "./index.js";

const shape = "http://www.w3.org/TR/SVG11/feature#Shape";
const structure = "http://www.w3.org/TR/SVG11/feature#BasicStructure";

for (const artwork of [false, true]) test.each([
  [shape, true],
  [structure, true],
  [`${shape} ${structure}`, true],
  [`  ${shape}\t\n ${structure}  `, true],
  ["urn:unsupported", false],
  [`${shape} urn:unsupported`, false],
  ["http://www.w3.org/TR/SVG11/feature#Animation", false],
  ["http://www.w3.org/TR/SVG11/feature#shape", false],
] as const)(`selects the first supported switch branch for %j (artwork: ${artwork})`, async (features, supported) => {
  const source = `<svg width="8" height="8"><switch fill="red"><g requiredFeatures="${features}"><rect width="8" height="8"/></g><rect width="8" height="8" fill="blue"/></switch>${artwork ? '<path d="M0 0A1 1 0 0 0 0 0"/>' : ""}</svg>`;
  const image = decodePng(await renderSvgDocument(source, "png"));
  expect([image.width, image.height]).toEqual([8, 8]);
  expect([...image.data]).toEqual(Array.from({ length: 64 }, () => supported ? [255, 0, 0, 255] : [0, 0, 255, 255]).flat());
});

test("requires language and extension conditions as well as supported features", async () => {
  const source = `<svg width="8" height="8"><switch fill="red"><rect requiredFeatures="${shape}" systemLanguage="fr" width="8" height="8" fill="blue"/><rect requiredFeatures="${shape}" requiredExtensions="urn:unsupported" width="8" height="8" fill="blue"/><rect requiredFeatures="${shape}" systemLanguage="en" width="8" height="8"/><rect width="8" height="8" fill="blue"/></switch></svg>`;
  const image = decodePng(await renderSvgDocument(source, "png", { acceptLanguage: "en-US" }));
  expect([...image.data]).toEqual(Array.from({ length: 64 }, () => [255, 0, 0, 255]).flat());
});
