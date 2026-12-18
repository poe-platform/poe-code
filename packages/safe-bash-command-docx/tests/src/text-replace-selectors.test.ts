import { expect, it } from "vitest";
import { createDocxInspectionCommandEngine, extractDocumentText } from "../../src/sdk.js";
import { paragraph, run, textContext, textFixture } from "../engine-fixtures/fixtures/text.js";
import { streamingFixture } from "../fixtures/streaming-filesystem.js";

it("replaces a selected hyperlink through the command entry point", async () => {
  const input = await textFixture(paragraph("coast") + `<w:p>${run("coast ")}<w:hyperlink w:anchor="local">${run("coast")}</w:hyperlink>${run(" coast")}</w:p>`);
  const chunks: Uint8Array[] = [];
  let error = "";
  const result = await createDocxInspectionCommandEngine({ limits: textContext.limits }).execute({
    args: ["text", "replace", "/input", "--paragraph", "2", "--link", "1", "--find", "coast", "--with", "shore", "--all", "--output", "-"].map(value => new TextEncoder().encode(value)),
    cwd: "/", signal: textContext.signal, filesystem: streamingFixture(async function* () { yield input; }),
    stdin: { async *[Symbol.asyncIterator]() {} }, stdout: { async write(bytes) { chunks.push(bytes.slice()); } },
    stderr: { async write(bytes) { error += new TextDecoder().decode(bytes); } }
  });
  expect(result.exitCode, error).toBe(0);
  expect((await extractDocumentText(Buffer.concat(chunks), textContext)).text).toBe("coast\ncoast shore coast");
});
