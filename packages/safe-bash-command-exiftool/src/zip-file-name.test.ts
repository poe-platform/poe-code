import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/fs/memory";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import recording from "../tests/office-dates.json" with { type: "json" };
import { zip } from "../tests/zip.js";
import { createExiftoolCommand } from "./command.js";
import { inspectContainerOrWebp } from "./containers.js";
import { Resources, type ResourceLimits } from "./resources.js";
import { createExiftoolArguments } from "./sdk.js";

const signal = new AbortController().signal;

async function invoke(input: Uint8Array, args: readonly string[], limits: Partial<ResourceLimits> = {}) {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/chart.docx", input);
  let stdout = "", stderr = "";
  try {
    const result = await createExiftoolCommand({ limits }).execute({ command: "exiftool", args, fs, cwd: "/", env: {}, signal,
      stdin: (async function* () {})(),
      stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
    });
    return { exitCode: result.exitCode, stdout, stderr };
  } finally {
    assert.deepEqual(await readFuseFile(fs, "/chart.docx"), input);
    await fs.destroy();
  }
}

test("ZipFileName matches recorded ExifTool 13.59 for stored/deflated DOCX with populated/empty properties", async () => {
  // These existing fixtures are byte-identical to cases 0-0-11, 0-1-11,
  // 8-0-11 and 8-1-11; all four native results have this exact output.
  for (const hex of Object.values(recording.files)) {
    assert.deepEqual(await invoke(new Uint8Array(Buffer.from(hex, "hex")), ["-j", "-ZipFileName", "chart.docx"]), {
      exitCode: 0, stderr: "", stdout: '[{\n  "SourceFile": "chart.docx",\n  "ZipFileName": "[Content_Types].xml"\n}]\n',
    });
  }
});

test("SDK ZipFileName selection retains numeric-looking names as strings and the ZIP group", async () => {
  const input = zip([{ name: "123", text: "" }, { name: "word/document.xml", text: "" }]);
  const { args } = createExiftoolArguments({ files: ["chart.docx"], tags: ["ZipFileName"], format: "json", numeric: true, groupFamily: 1 }, { signal });
  assert.deepEqual(await invoke(input, args), {
    exitCode: 0, stderr: "", stdout: '[{\n  "SourceFile": "chart.docx",\n  "ZIP:ZipFileName": "123"\n}]\n',
  });
});

test("ZipFileName follows local member order and ignores truncated names", () => {
  const input = zip([{ name: "first.xml", text: "" }, { name: "other.xml", text: "" }]);
  const view = new DataView(input.buffer, input.byteOffset, input.byteLength);
  const directory = view.getUint32(input.length - 6, true), recordLength = 46 + "first.xml".length;
  const first = input.slice(directory, directory + recordLength);
  input.copyWithin(directory, directory + recordLength, directory + recordLength * 2);
  input.set(first, directory + recordLength);
  assert.equal(inspectContainerOrWebp(input, "DOCX", new Resources({ signal }))!.tags.find(tag => tag.name === "ZipFileName")?.value, "first.xml");
  for (const length of [4, 29, 38]) {
    assert.equal(inspectContainerOrWebp(input.slice(0, length), "DOCX", new Resources({ signal }))!.tags.find(tag => tag.name === "ZipFileName"), undefined);
  }
});

test("ZIP member names do not inflate document bodies and retain resource admission", async () => {
  for (const stored of [true, false]) {
    const input = zip([{ name: "[Content_Types].xml", text: "x".repeat(100_000), stored },
      { name: "word/document.xml", text: "y".repeat(100_000), stored }]);
    const resources = new Resources({ signal, maxDecodedBytes: 128, maxRetainedBytes: 4096, maxWork: 4096 });
    const tags = inspectContainerOrWebp(input, "DOCX", resources)!.tags;
    assert.equal(tags.find(tag => tag.name === "ZipFileName")?.value, "[Content_Types].xml");
    for (const [kind, limit] of [["work", "maxWork"], ["retained", "maxRetainedBytes"], ["decoded", "maxDecodedBytes"]] as const) {
      assert.throws(() => inspectContainerOrWebp(input, "DOCX", new Resources({ signal, [limit]: resources.usage[kind] - 1 })), /budget exceeded/);
    }
  }
  const input = zip([{ name: "first.xml", text: "" }]), args = ["-j", "-ZipFileName", "chart.docx"];
  for (const limit of ["maxWork", "maxRetainedBytes", "maxOutputBytes"] as const) {
    await assert.rejects(invoke(input, args, { [limit]: 1 }), /exceeded/);
  }
});
