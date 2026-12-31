import { expect, test } from "vitest";
import { extractParameters } from "./index.js";

// Recorded OpenSCAD 2026.11-RC1 parameter exports; no native executable is needed.
test.each([
  { declared: -2, range: "[0:10]", saved: undefined, initial: -2, min: -2, max: 10, step: 1 },
  { declared: -2, range: "[0:10]", saved: "not a value", initial: -2, min: -2, max: 10, step: 1 },
  { declared: -2, range: "[0:10]", saved: 4, initial: 4, min: 0, max: 10, step: 1 },
  { declared: -2, range: "[0:10]", saved: -3, initial: -2, min: -2, max: 10, step: 1 },
  { declared: -2, range: "[0:10]", saved: 20, initial: 10, min: 0, max: 10, step: 1 },
  { declared: 12, range: "[0:10]", saved: undefined, initial: 12, min: 0, max: 12, step: 1 },
  { declared: 12, range: "[0:10]", saved: "not a value", initial: 12, min: 0, max: 12, step: 1 },
  { declared: 12, range: "[0:10]", saved: 4, initial: 4, min: 0, max: 10, step: 1 },
  { declared: 12, range: "[0:10]", saved: 20, initial: 12, min: 0, max: 12, step: 1 },
  { declared: 12, range: "[-5:10]", saved: -3, initial: -3, min: -5, max: 10, step: 1 },
  { declared: -2, range: "[0:2:10]", saved: 4, initial: 4, min: 0, max: 10, step: 2 },
  { declared: 12, range: "[0:2:10]", saved: 4, initial: 4, min: 0, max: 10, step: 2 },
  { declared: [-2, 12], range: "[0:2:10]", saved: undefined, initial: [-2, 12], min: -2, max: 12, step: 2 },
  { declared: [-2, 12], range: "[0:2:10]", saved: "not a value", initial: [-2, 12], min: -2, max: 12, step: 2 },
  { declared: [-2, 12], range: "[0:2:10]", saved: [4, 5], initial: [4, 5], min: 0, max: 10, step: 2 },
  { declared: [-2, 12], range: "[0:2:10]", saved: [-3, -2], initial: [-2, -2], min: -2, max: 10, step: 2 },
  { declared: [-2, 12], range: "[0:2:10]", saved: [20, 21], initial: [12, 12], min: 0, max: 12, step: 2 }
])("exports preset range for $declared $range with $saved", async ({ declared, range, saved, initial, min, max, step }) => {
  const values = { size: saved }, original = structuredClone(values);
  expect(await extractParameters(`size=${JSON.stringify(declared)}; // ${range}\necho(size);\n`, {
    filename: "main.scad", values
  })).toEqual({ title: "main", parameters: [
    { name: "size", group: "Parameters", type: "number", initial, min, max, step }
  ] });
  expect(values).toEqual(original);
});
