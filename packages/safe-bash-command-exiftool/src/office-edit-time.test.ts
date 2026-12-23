import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/fs/memory";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { zip } from "../tests/zip.js";
import reference from "../tests/office-edit-time.json" with { type: "json" };
import { createExiftoolCommand, type ExiftoolCommandOptions } from "./command.js";
import { inspectContainerOrWebp } from "./containers.js";
import { Resources } from "./resources.js";
import { createExiftoolArguments } from "./sdk.js";

const signal = new AbortController().signal;

function document(value: string, stored = true, member = "docProps/app.xml") {
  return zip([{ name: member, stored, text:
    '<Properties xmlns="http://schemas.openxmlformats.org/officeDocument/2006/extended-properties">'
    + `<TotalTime>${value}</TotalTime></Properties>` }]);
}

async function invoke(input: Uint8Array, args: readonly string[], options?: ExiftoolCommandOptions, executionSignal = signal) {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/chart.docx", input);
  let stdout = "", stderr = "";
  try {
    const result = await createExiftoolCommand(options).execute({ command: "exiftool", args, fs, cwd: "/", env: {}, signal: executionSignal,
      stdin: (async function* () {})(),
      stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
    });
    return { exitCode: result.exitCode, stdout, stderr };
  } finally {
    assert.deepEqual(await readFuseFile(fs, "/chart.docx"), input);
  }
}

test("DOCX edit time matches recorded ExifTool 13.59 output, including numeric and absent properties", async () => {
  for (const { input, args, ...expected } of reference) {
    assert.deepEqual(await invoke(new Uint8Array(Buffer.from(input, "base64")), args, { limits: {} }), expected);
  }
});

// ExifTool 13.59 ConvertTimeSpan(value, 60): zero stays numeric; minutes
// truncate, while hours and days display one decimal place.
for (const stored of [true, false]) {
  test(`${stored ? "stored" : "deflated"} DOCX edit time uses the minutes multiplier and preserves raw selectors`, async () => {
    for (const [value, display] of [["0", 0], ["1", "1 minute"], ["15", "15 minutes"],
      ["59.5", "59 minutes"], ["60", "1.0 hours"], ["90", "1.5 hours"],
      ["1440", "1.0 days"], ["2160", "1.5 days"], ["0.5", "30 seconds"], ["unknown", "unknown"]] as const) {
      const input = document(value, stored);
      assert.deepEqual(await invoke(input, ["-j", "-TotalEditTime", "chart.docx"]), {
        exitCode: 0, stderr: "", stdout: `[{\n  "SourceFile": "chart.docx",\n  "TotalEditTime": ${JSON.stringify(display)}\n}]\n`,
      });
    }
    for (const args of [["-n", "-TotalEditTime"], ["-TotalEditTime#"]]) {
      assert.deepEqual(await invoke(document("15", stored), ["-j", ...args, "chart.docx"]), {
        exitCode: 0, stderr: "", stdout: '[{\n  "SourceFile": "chart.docx",\n  "TotalEditTime": 15\n}]\n',
      });
    }
  });
}

test("edit-time display is available through the SDK and plain output", async () => {
  for (const numeric of [false, true]) {
    const { args } = createExiftoolArguments({ files: ["chart.docx"], tags: ["TotalEditTime"], numeric, style: "values" }, { signal });
    assert.deepEqual(await invoke(document("15"), args), { exitCode: 0, stderr: "", stdout: numeric ? "15\n" : "15 minutes\n" });
  }
  const tags = inspectContainerOrWebp(document("15", true, "meta.xml"), "ODT", new Resources({ signal }))!.tags;
  assert.equal(tags.find(tag => tag.name === "TotalEditTime")?.printValue, undefined);
});

test("edit-time conversion preserves extraction, output, and cancellation budgets", async () => {
  const input = document("15", false), args = ["-j", "-TotalEditTime", "chart.docx"];
  const baseline = new Resources({ signal });
  inspectContainerOrWebp(input, "DOCX", baseline);
  for (const [kind, limit] of [["work", "maxWork"], ["decoded", "maxDecodedBytes"], ["retained", "maxRetainedBytes"]] as const) {
    assert.throws(() => inspectContainerOrWebp(input, "DOCX", new Resources({ signal, [limit]: baseline.usage[kind] - 1 })), /exceeded/);
    await assert.rejects(invoke(input, args, { limits: { [limit]: 1 } }), /exceeded/);
  }
  const output = await invoke(input, args);
  assert.equal((await invoke(input, args, { limits: { maxWork: 1048576, maxDecodedBytes: 8192, maxRetainedBytes: 1048576, maxOutputBytes: 8192 } })).stdout, output.stdout);
  await assert.rejects(invoke(input, args, { limits: { maxOutputBytes: output.stdout.length - 1 } }), /exceeded/);
  const reason = new Error("cancel edit-time extraction");
  await assert.rejects(invoke(input, args, undefined, AbortSignal.abort(reason)), error => error === reason);
});
