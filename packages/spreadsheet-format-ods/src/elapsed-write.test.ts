import { expect, it } from "vitest";
import { defaultSsconvertLimits, type CapabilityContext } from "@poe-code/spreadsheet-engine";
import { createOdfXml } from "@poe-code/spreadsheet-engine/codecs/odf-write-support";
import { createOdfStyles } from "./odf-write-styles.js";

const context: CapabilityContext = { signal: new AbortController().signal, own() {},
  environment: { env: {}, locale: "C", timezone: "UTC" }, limits: defaultSsconvertLimits };

it.each([
  ["[h]:mm:ss", "hours", "short"], ["[hh]:mm:ss", "hours", "long"],
  ["[m]:ss", "minutes", "short"], ["[mm]:ss", "minutes", "long"],
  ["[s]", "seconds", "short"], ["[ss]", "seconds", "long"],
  ["[HH]:mm:ss", "hours", "long"]
])("exports %s as elapsed time without literal brackets", async (format, field, width) => {
  const styles = await createOdfStyles(createOdfXml(context, false), false, { sheets: [] }, context);
  expect(await styles.register({ format })).toMatchObject({ kind: "time" });
  const xml = styles.styles.join("");
  expect(xml).toContain('number:truncate-on-overflow="false"');
  expect(xml).toContain(`<number:${field} number:style="${width}"/>`);
  expect(xml).not.toContain("<number:text>[</number:text>");
  expect(xml).not.toContain("<number:text>]</number:text>");
});

it.each(["hh:mm:ss", '"["hh:mm:ss"]"', "\\[hh:mm:ss\\]"])("keeps %s as a clock format", async format => {
  const styles = await createOdfStyles(createOdfXml(context, false), false, { sheets: [] }, context);
  await styles.register({ format });
  const xml = styles.styles.join("");
  expect(xml).not.toContain("number:truncate-on-overflow");
  if (format !== "hh:mm:ss") {
    expect(xml).toContain("<number:text>[</number:text>");
    expect(xml).toContain("<number:text>]</number:text>");
  }
});
