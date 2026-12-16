import { expect, it } from "vitest";
import { createFormatRegistry, convert } from "./index.js";
import { createStandalonePandocCommand } from "./safe-bash.js";
// Load the lazy capability during setup, before timing the registry/adapter contract.
import "./pptx.js";

it("exposes verified PPTX conversion through the registry and byte command adapter", async () => {
  const registry = createFormatRegistry();
  expect(registry.list("read")).toContain("pptx");
  expect(registry.list("write")).toContain("pptx");
  const input = new TextEncoder().encode("## Spring\n\n## Summer");
  const options = {from: "commonmark", to: "pptx", metadata: {"pptx-slide-level": {t: "MetaString" as const, c: "2"}}};
  const sdk = await convert([{bytes: input}], options, {});
  const chunks: Uint8Array[] = [], warnings: Uint8Array[] = [];
  const result = await createStandalonePandocCommand().execute({
    args: ["-f", "commonmark", "-t", "pptx", "--metadata", "pptx-slide-level=2"],
    stdin: [input], signal: new AbortController().signal,
    stdout: {write: async bytes => {chunks.push(new Uint8Array(bytes));}},
    stderr: {write: async bytes => {warnings.push(new Uint8Array(bytes));}}
  });
  expect(result, new TextDecoder().decode(Buffer.concat(warnings))).toEqual({exitCode: 0});
  expect(new TextDecoder().decode(Buffer.concat(warnings))).toContain("W_LAYOUT_UNMEASURED");
  if (sdk.kind !== "binary") throw new Error("Expected presentation bytes");
  expect(new Uint8Array(Buffer.concat(chunks))).toEqual(sdk.bytes);
});

it("exports captioned spanning tables through the command and preserves output atomicity on failure", async () => {
  const html = '<table><caption>Harvest</caption><tr><th colspan="2">Fruit</th></tr><tr><td>Apple</td><td>2</td></tr><tfoot><tr><td>Total</td><td>2</td></tr></tfoot></table>';
  const input = new TextEncoder().encode(html);
  const sdk = await convert([{bytes: input}], {from: "html", to: "pptx"}, {});
  const chunks: Uint8Array[] = [];
  const command = createStandalonePandocCommand();
  const context = {args: ["-f", "html", "-t", "pptx"], stdin: [input], signal: new AbortController().signal,
    stdout: {write: async (bytes: Uint8Array) => {chunks.push(new Uint8Array(bytes));}}, stderr: {write: async () => {}}};
  expect(await command.execute(context)).toEqual({exitCode: 0});
  if (sdk.kind !== "binary") throw new Error("Expected presentation bytes");
  expect(new Uint8Array(Buffer.concat(chunks))).toEqual(sdk.bytes);
  chunks.length = 0;
  const oversized = new TextEncoder().encode('<table>' + '<tr><td>Row</td></tr>'.repeat(20) + '</table>');
  expect((await command.execute({...context, stdin: [oversized]})).exitCode).not.toBe(0);
  expect(chunks).toHaveLength(0);
});
