import { readFileSync } from "node:fs";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { expect, it, onTestFinished } from "vitest";
import { createDocxInspectionCommandEngine, inspectDocumentFields, readArchive } from "../../src/sdk.js";
import { readPackage } from "../engine-fixtures/assertions.js";

const form = new Uint8Array(readFileSync(new URL("../../../safe-bash-docx-engine/tests/fixtures/apache-poi-forms/form_footnotes.docx", import.meta.url)));
const encode = (value: string) => new TextEncoder().encode(value);

it.each(["fill", "overlength", "cancelled", "limited"])("legacy form CLI %s preserves source and publishes atomically", async mode => {
  const filesystem = createMemoryFuseFileSystem();
  onTestFinished(() => filesystem.destroy());
  await writeFuseFile(filesystem, "/input.docx", form);
  await writeFuseFile(filesystem, "/output.docx", encode("Existing output"));
  const controller = new AbortController();
  if (mode === "cancelled") controller.abort();
  let stderr = "";
  const result = await createDocxInspectionCommandEngine().execute({
    args: ["fields", "set", "/input.docx", "--field", "1", "--result", mode === "overlength" ? "x".repeat(21) : "Ada", "-o", "/output.docx", "--force", ...(mode === "limited" ? ["--limit", "work=1"] : [])].map(encode),
    cwd: "/", signal: controller.signal, filesystem,
    stdin: { async *[Symbol.asyncIterator]() {} }, stdout: { async write() {} },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
  });
  expect(await readFuseFile(filesystem, "/input.docx")).toEqual(form);
  const output = await readFuseFile(filesystem, "/output.docx");
  if (mode !== "fill") {
    expect(result.exitCode).toBe(mode === "cancelled" ? 130 : mode === "limited" ? 4 : 1);
    expect(output).toEqual(encode("Existing output"));
    return;
  }
  expect(result.exitCode, stderr).toBe(0);
  const before = await readArchive(form, { signal: controller.signal }), after = readPackage(output);
  expect(after.size).toBe(before.members.length);
  for (const member of before.members) {
    let expected = new TextDecoder().decode(member.bytes);
    if (member.name === "word/document.xml") for (let i = 0; i < 5; i++) expected = expected.replace("<w:t>\u2002</w:t>", `<w:t>${i === 0 ? "Ada" : ""}</w:t>`);
    expect(after.get(member.name), member.name).toEqual(member.name === "word/document.xml" ? encode(expected) : member.bytes);
  }
  expect((await inspectDocumentFields(output, { field: 1 }, { signal: controller.signal })).items[0]).toMatchObject({ kind: "FORMTEXT", result: "Ada" });
});
