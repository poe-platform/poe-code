import { expect, it, vi } from "vitest";
import { Volume } from "memfs";
import { createDocxInspectionCommandEngine } from "../../src/inspection-command.js";
import { Document } from "safe-bash-docx-engine/document-model";
import { streamingFixture } from "../fixtures/streaming-filesystem.js";
import { paragraph, textContext, textFixture } from "../engine-fixtures/fixtures/text.js";

it.each([false, true])("runs mixed CLI edits with one publication or no effects on failure; fail=%s", async fail => {
  const input = await textFixture(paragraph("First"));
  const memory = Volume.fromJSON({ "/stdout": "", "/stderr": "" });
  const write = vi.fn(async (bytes: Uint8Array) => { memory.appendFileSync("/stdout", bytes); });
  const operations = [
    { operation: "text.replace", arguments: { find: "First", with: "Second", all: true } },
    { operation: "paragraphs.get", arguments: { paragraph: 1 }, resultHandle: "paragraph" },
    { operation: "model.text.paragraph.Paragraph.text.set", receiver: { resultHandle: "paragraph" }, arguments: { value: "Third" } },
    ...(fail ? [{ id: "missing", operation: "paragraphs.get", arguments: { paragraph: 999 } }] : [])
  ];
  const result = await createDocxInspectionCommandEngine({ limits: textContext.limits }).execute({
    args: ["batch", "input.docx", "--ops-json", JSON.stringify({ version: 1, operations }), "--output", "-"].map(value => new TextEncoder().encode(value)),
    cwd: "/", filesystem: streamingFixture(async function* () { yield input; }), signal: textContext.signal,
    stdin: { async *[Symbol.asyncIterator]() {} }, stdout: { write },
    stderr: { async write(bytes) { memory.appendFileSync("/stderr", bytes); } }
  });
  expect(result.exitCode, String(memory.readFileSync("/stderr", "utf8"))).toBe(fail ? 1 : 0);
  if (fail) {
    expect(write).not.toHaveBeenCalled();
    expect(String(memory.readFileSync("/stderr", "utf8"))).toContain("missing-selection");
  }
  else {
    expect(write).toHaveBeenCalledTimes(1);
    expect((await Document(new Uint8Array(memory.readFileSync("/stdout") as Buffer), textContext)).paragraphs[0]?.text).toBe("Third");
  }
  expect((await Document(input, textContext)).paragraphs[0]?.text).toBe("First");
});
