import { expect, it } from "vitest";
import { cosDict, cosName, cosNumber } from "../ast.js";
import { serializeFormAppearanceChunks } from "./form-appearance-chunks.js";
import { formAppearanceFontSteps } from "./form-appearance-font.js";

// PDFtk-java 3.3.3 baselines, measured with MuPDF stext at 72 DPI.
it.each([
  { height: 30, baseline: 11.41 },
  { height: 20, baseline: 6.41 },
])("centers fixed 10-point single-line and comb text in a $height-point field", ({ height, baseline }) => {
  for (const comb of [false, true]) {
    const content = Buffer.concat([...serializeFormAppearanceChunks("123", { width: 90, height, fontSize: 10, comb, maxLength: 3 })]).toString();
    const tokens = content.split(" "), operator = tokens.indexOf(comb ? "Tm" : "Td");
    expect(Number(tokens[operator - 1])).toBeCloseTo(baseline, 2);
  }
});

it("resolves vertical metrics from the font descriptor", () => {
  const descriptor = cosDict({ Ascent: cosNumber(850), Descent: cosNumber(-250) });
  const steps = formAppearanceFontSteps(cosDict({ Subtype: cosName("TrueType"), BaseFont: cosName("Custom"), Encoding: cosName("WinAnsiEncoding"), FontDescriptor: descriptor }));
  let next = steps.next(); while (!next.done) next = steps.next(next.value);
  expect(next.value).toMatchObject({ ascent: 0.85, descent: -0.25 });
});
