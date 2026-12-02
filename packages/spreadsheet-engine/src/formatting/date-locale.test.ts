import { expect, it } from "vitest";
import { defaultSsconvertLimits, type CapabilityContext } from "../index.js";
import { createFormattingCapability } from "./cell-text.js";

const context: CapabilityContext = { signal: new AbortController().signal, own() {},
  environment: { env: {}, locale: "de_DE", timezone: "UTC" }, limits: defaultSsconvertLimits };
const formatter = createFormattingCapability();

it.each([
  ['[$-40E]mmmm', "március"], ['[$-040e]mmm', "márc."], ['[$-hu-HU]dddd', "kedd"],
  ['[$-409]mmmm', "March"], ['[$-407]mmmm', "März"], ['mmmm', "März"], ['[$-f8f2]mmmm', "März"],
  ['[>50000][$-40E]mmmm;[$-409]mmmm', "March"], ['[>50000][$-40E]mmmm;mmmm', "März"]
])("renders the selected date locale independently of the invocation: %s", async (pattern, expected) => {
  expect(await formatter.format({ kind: "number", value: 45356 }, pattern, context)).toBe(expected);
});

it("leaves ordinary numeric and currency formats under the invocation locale", async () => {
  expect(await formatter.format({ kind: "number", value: 1234.567 }, '[$-40E]0.000', context)).toBe("1234,567");
  expect(await formatter.format({ kind: "number", value: 1234.567 }, '[$€-407]0.000', context)).toBe("€1234,567");
});

it("refuses uncaptured date locales instead of silently displaying English names", async () => {
  await expect(formatter.format({ kind: "number", value: 45356 }, '[$-409junk]mmmm', context))
    .rejects.toMatchObject({ code: "unsupported-feature" });
});
