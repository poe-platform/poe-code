import { expect, it } from "vitest";
import { audioGraphFilterNames } from "./filters.js";
import { formatIntrospectionOutput } from "./introspection.js";

it("advertises aintegral as a single-input audio filter and admits it in graphs", () => {
  expect(formatIntrospectionOutput("-filters", []).split("\n")
    .some(line => line.includes("aintegral") && line.includes("A->A"))).toBe(true);
  expect(audioGraphFilterNames.has("aintegral")).toBe(true);
});
