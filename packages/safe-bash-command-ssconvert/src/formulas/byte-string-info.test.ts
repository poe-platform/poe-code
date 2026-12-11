import { expect, it } from "vitest";
import { createEngine } from "../engine.js";
import { perlSampleFunctions } from "./optional-providers.js";
import { byteStringInfoCase } from "./byte-string-info-fixtures.js";

it("retains native text categories through TYPE/N/T/CELL and numerical argument coercion", async () => {
  const bytes = (hex: string) => Uint8Array.from(hex.match(/../g) ?? [], h => parseInt(h, 16)), chunks: Uint8Array[] = [];
  const engine = createEngine({ codecs: [], runtimeFunctions: perlSampleFunctions, environment: { env: {}, locale: "C", timezone: "UTC" },
    limits: { inputBytes: 1000000, outputBytes: 1000000, cells: 1000, sheets: 3, operations: 1000 } });
  try {
    const result = await engine.convert({ input: { kind: "stream", filename: "input.gnumeric", source: [bytes(byteStringInfoCase.inputHex)] }, recalc: true,
      exportType: "Gnumeric_stf:stf_csv", destination: { kind: "stream", sink: { async write(b) { chunks.push(new Uint8Array(b)); } } } }, { signal: new AbortController().signal });
    expect(result.exitCode).toBe(0);
    // The variable-width lookbehind compiles once on load and once on forced recalculation.
    expect(result.diagnostics).toEqual([
      { code: "perl-regex", severity: "warning", message: "Variable length lookbehind is experimental" },
      { code: "perl-regex", severity: "warning", message: "Variable length lookbehind is experimental" }
    ]);
    // Keep the native byte capture, correcting only its trailing ISODD/ISEVEN
    // pair: Excel returns #VALUE! for both functions on these nonnumeric strings.
    const expected = byteStringInfoCase.stdoutHex.replaceAll(
      "2c46414c53452c2356414c554521", "2c2356414c5545212c2356414c554521");
    expect(new Uint8Array(chunks.flatMap(b => [...b]))).toEqual(bytes(expected));
  } finally { await engine.dispose(); }
});
