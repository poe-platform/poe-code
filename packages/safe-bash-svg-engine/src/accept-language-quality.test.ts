import { expect, test } from "vitest";
import { decodePng } from "@poe-code/pdf-ast";
import { renderSvgDocument } from "./index.js";

const source = '<svg xmlns="http://www.w3.org/2000/svg" width="12" height="8"><switch><rect systemLanguage="fr" width="12" height="8" fill="blue"/><rect width="12" height="8" fill="red"/></switch></svg>';

test.each([
  ["0", false], ["0.", false], ["0.000", false],
  ["0.001", true], ["0.12", true], ["0.999", true],
  ["1", true], ["1.", true], ["1.0", true], ["1.000", true]
])("accepts HTTP quality %s and preserves zero exclusion", async (quality, accepted) => {
  const image = decodePng(await renderSvgDocument(source, "png", { acceptLanguage: `fr;q=${quality}` }));
  expect([...image.data.slice(0, 4)]).toEqual(accepted ? [0, 0, 255, 255] : [255, 0, 0, 255]);
});

test.each([
  "0.1234", ".5", "1.0000", "00", "01", "00.5", "01.0",
  "1.001", "2", "-0.1", "+0.5", "0..1", "0.1.2", "0.1a", "0e0", ""
])("rejects invalid HTTP quality %j before rendering", async quality => {
  await expect(renderSvgDocument(source, "png", { acceptLanguage: `fr;q=${quality}` }))
    .rejects.toThrow(new SyntaxError("Invalid accept-language quality"));
});
