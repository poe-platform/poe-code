import { expect, it } from "vitest";
import { createDocxInspectionCommandEngine } from "../../src/sdk.js";
import { readPackage } from "../engine-fixtures/assertions.js";
import { paragraph, run, textContext, textFixture } from "../engine-fixtures/fixtures/text.js";
import { streamingFixture } from "../fixtures/streaming-filesystem.js";

it.each(["direct", "batch"])("replaces split deleted text and revision authors through package scope (%s)", async transport => {
  const input = await textFixture(`<w:p><w:del w:id="9" w:author="Mira Vale"><w:r><w:delText>Mira </w:delText></w:r><w:r><w:delText>Vale</w:delText></w:r></w:del></w:p>`
    + `<w:p>${run("Mira ")}${run("Vale")}</w:p>` + paragraph("Mira Valley"));
  const args = transport === "direct"
    ? ["text", "replace", "/input", "--scope", "package", "--find", "Mira Vale", "--with", "Reviewer 7", "--all", "--output", "-"]
    : ["batch", "/input", "--ops-json", JSON.stringify({ version: 1, operations: [{ operation: "text.replace", arguments: { scope: "package", find: "Mira Vale", with: "Reviewer 7", all: true } }] }), "--output", "-"];
  const chunks: Uint8Array[] = [];
  let error = "";
  const result = await createDocxInspectionCommandEngine({ limits: textContext.limits }).execute({
    args: args.map(value => new TextEncoder().encode(value)),
    cwd: "/", signal: textContext.signal, filesystem: streamingFixture(async function* () { yield input; }),
    stdin: { async *[Symbol.asyncIterator]() {} }, stdout: { async write(bytes) { chunks.push(bytes.slice()); } },
    stderr: { async write(bytes) { error += new TextDecoder().decode(bytes); } }
  });
  expect(result.exitCode, error).toBe(0);
  const xml = new TextDecoder().decode(readPackage(new Uint8Array(Buffer.concat(chunks))).get("word/document.xml"));
  expect(xml).toContain('<w:del w:id="9" w:author="Reviewer 7">');
  expect(xml).toContain('<w:delText>Reviewer 7</w:delText>');
  expect(xml).toContain('<w:t>Reviewer 7</w:t>');
  expect(xml).toContain("Mira Valley");
  expect(xml).not.toContain("Mira Vale");
});
