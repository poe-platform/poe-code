import { expect, it } from "vitest";
import { defaultSsconvertLimits, type CapabilityContext } from "@poe-code/spreadsheet-engine";
import { createOdfXml } from "@poe-code/spreadsheet-engine/codecs/odf-write-support";
import { createOdfStyles } from "./odf-write-styles.js";

const context: CapabilityContext = { signal: new AbortController().signal, own() {},
  environment: { env: {}, locale: "C", timezone: "UTC" }, limits: defaultSsconvertLimits };

it.each(["h:mm AM/PM", "h:mm:ss AM/PM", "h:mm am/pm", "h:mm A/P", "h:mm a/p", "yyyy-mm-dd h:mm:ss AM/PM"])(
  "writes a single AM/PM field for %s", async format => {
    const styles = await createOdfStyles(createOdfXml(context, false), false, { sheets: [] }, context);
    await styles.register({ format });
    const xml = styles.styles.join("");
    expect(xml.split("<number:am-pm/>")).toHaveLength(2);
    expect(xml).not.toContain("<number:text>A</number:text>");
    expect(xml).not.toContain("<number:text>P</number:text>");
    expect(xml.split("<number:minutes ")).toHaveLength(2);
    expect(xml.split("<number:month ")).toHaveLength(format.startsWith("yyyy") ? 2 : 1);
  }
);

it.each(['h:mm "AM/PM"', 'h:mm "A/P"', 'h:mm \\A\\M\\/\\P\\M', 'h:mm A"M"/PM', "h:mm"])(
  "keeps literal text and 24-hour formats unchanged for %s", async format => {
    const styles = await createOdfStyles(createOdfXml(context, false), false, { sheets: [] }, context);
    await styles.register({ format });
    expect(styles.styles.join("")).not.toContain("<number:am-pm");
  }
);
