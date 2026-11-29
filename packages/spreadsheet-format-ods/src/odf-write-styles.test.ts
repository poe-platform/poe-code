import { expect, it } from "vitest";
import { defaultSsconvertLimits, type CapabilityContext } from "@poe-code/spreadsheet-engine";
import { createOdfXml } from "@poe-code/spreadsheet-engine/codecs/odf-write-support";
import { createOdfStyles } from "./odf-write-styles.js";

it.each([
  { format: "000-00-0000", minimum: 9, embedded: [[6, "-"], [4, "-"]] },
  { format: "(000) 000-0000", minimum: 10, embedded: [[7, ") "], [4, "-"]], prefix: "(" },
  { format: '000"<&>"00\\-0000', minimum: 9, embedded: [[6, "&lt;&amp;&gt;"], [4, "-"]] },
  { format: "###-000", minimum: 3, embedded: [[3, "-"]] },
  { format: '00","000.00', minimum: 5, decimals: 2, embedded: [[3, ","]] },
  { format: "00000", minimum: 5, embedded: [] },
  { format: "#,##0.00", minimum: 1, decimals: 2, grouping: true, embedded: [] }
])("exports digit-mask literals in $format", async item => {
  const context: CapabilityContext = { signal: new AbortController().signal, own() {},
    environment: { env: {}, locale: "C", timezone: "UTC" }, limits: defaultSsconvertLimits };
  const styles = await createOdfStyles(createOdfXml(context, false), false, { sheets: [] }, context);
  await styles.register({ format: item.format });
  const embedded = item.embedded.map(([position, text]) =>
    `<number:embedded-text number:position="${position}">${text}</number:embedded-text>`).join("");
  const number = `<number:number number:decimal-places="${item.decimals ?? 0}" number:min-integer-digits="${item.minimum}" number:grouping="${item.grouping ?? false}"${embedded ? `>${embedded}</number:number>` : "/>"}`;
  const prefix = item.prefix ? `<number:text>${item.prefix}</number:text>` : "";
  expect(styles.styles[0]).toBe(`<number:number-style style:name="Nce0">${prefix}${number}</number:number-style>`);
});
