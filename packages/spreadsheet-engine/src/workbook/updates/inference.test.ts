import { expect, it } from "vitest";
import { inferText } from "./inference.js";

it.each([["-$3", -3], ["-$1,250.75", -1250.75], ["+$3", 3], ["$-3", -3]])("infers signed currency %s", (text, value) => {
  expect(inferText(text, { sheets: [] }).value).toEqual({ kind: "number", value });
});

it.each(["-$-3", "-$+3", "-$oops", "-$1,25.75", "(-$3)"])("keeps malformed currency %s as text", text => {
  expect(inferText(text, { sheets: [] }).value).toEqual({ kind: "string", value: text });
});

it("preserves explicit text for signed currency", () => {
  expect(inferText("-$3", { sheets: [] }, "@").value).toEqual({ kind: "string", value: "-$3" });
  expect(inferText("'-$3", { sheets: [] }).value).toEqual({ kind: "string", value: "-$3" });
});
