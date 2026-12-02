import { expect, it } from "vitest";
import { createFormattingCapability } from "./cell-text.js";
import { defaultSsconvertLimits } from "../engine.js";

const context = { signal: new AbortController().signal, own() {}, limits: defaultSsconvertLimits,
  environment: { env: {}, locale: "C", timezone: "UTC" } };

for (const rounding of [undefined, "decimal"] as const) {
  it.each(["General", "GENERAL", "gEnErAl"])(`fits %s numbers with ${rounding ?? "default"} rounding`, async pattern => {
    const formatter = createFormattingCapability(rounding);
    for (const [value, expected] of [[0.9642379999999999, "0.964238"], [0.8946649999999999, "0.894665"],
      [0.46832799999999997, "0.468328"], [0.6221409999999999, "0.622141"]] as const) {
      const cell = { kind: "number" as const, value };
      expect(await formatter.format(cell, pattern, context, { generalLayout: { width: 8, measure: text => text.length } })).toBe(expected);
      expect(cell.value).toBe(value);
      expect(await formatter.format(cell, pattern, context)).toBe(await formatter.format(cell, "General", context));
      expect(await formatter.format(cell, "0.0000000000", context, { generalLayout: { width: 8, measure: text => text.length } })).toBe(Number(expected).toFixed(10));
    }
    if (rounding === "decimal") expect(await formatter.format({ kind: "number", value: 9.99200722162641e-16 }, pattern,
      context, { generalLayout: { width: 3, measure: text => text.length } })).toBe("###");
  });
}
