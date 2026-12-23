import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/fs/memory";
import { readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createExiftoolCommand } from "./command.js";
import { inspectContainerOrWebp } from "./containers.js";
import { Resources, type ResourceLimits } from "./resources.js";
import { createExiftoolArguments } from "./sdk.js";
import recording from "../tests/office-dates.json" with { type: "json" };

const signal = new AbortController().signal;
async function run(file: string, args: readonly string[], limits: Partial<ResourceLimits> = {}) {
  const input = Buffer.from(recording.files[file as keyof typeof recording.files], "hex");
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/chart.docx", input);
  let stdout = "", stderr = "";
  try {
    const result = await createExiftoolCommand({ limits }).execute({ command: "exiftool", args,
      fs, cwd: "/", env: {}, signal, stdin: (async function* () {})(),
      stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
    });
    return { ...result, stdout, stderr };
  } finally {
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/chart.docx")), input);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)), ["chart.docx"]);
    await fs.destroy();
  }
}

// Recorded ExifTool 13.59 results: stored and deflated DOCX, populated and empty
// core properties, UTC dates and LastPrinted with a +01:30 timezone offset.
for (const row of recording.cases) test("Office dates match recorded " + row.name, async () => {
  assert.deepEqual(await run(row.file, row.args), { exitCode: row.exitCode, stdout: row.stdout, stderr: row.stderr });
});

test("Office dates normalize SDK numeric and raw selectors while retaining XML bytes", async () => {
  const row = recording.cases.find(row => row.name === "8-1-2")!;
  const expected = JSON.parse(row.stdout);
  for (const numeric of [false, true]) {
    const argv = createExiftoolArguments({ files: ["chart.docx"], format: "json", numeric,
      tags: ["CreateDate", "ModifyDate"] }, { signal });
    assert.deepEqual(JSON.parse((await run(row.file, argv.args)).stdout), expected);
  }
  assert.deepEqual(JSON.parse((await run(row.file, ["-j", "-CreateDate#", "-ModifyDate#", "chart.docx"])).stdout), expected);
  const tags = inspectContainerOrWebp(Buffer.from(recording.files[row.file as keyof typeof recording.files], "hex"), "DOCX", new Resources({ signal }))!.tags;
  const created = tags.find(tag => tag.name === "CreateDate")!;
  assert.equal(created.value, "2024:06:10 04:05:06Z");
  assert.equal(new TextDecoder().decode(created.raw), "2024-06-10T04:05:06Z");
});

test("Office date extraction preserves work, memory and output admission", async () => {
  for (const name of ["0-1-2", "8-1-2"]) {
    const row = recording.cases.find(row => row.name === name)!;
    const input = Buffer.from(recording.files[row.file as keyof typeof recording.files], "hex");
    const resources = new Resources({ signal });
    inspectContainerOrWebp(input, "DOCX", resources);
    for (const [kind, limit] of [["decoded", "maxDecodedBytes"], ["retained", "maxRetainedBytes"], ["work", "maxWork"]] as const) {
      assert.throws(() => inspectContainerOrWebp(input, "DOCX", new Resources({ signal, [limit]: resources.usage[kind] - 1 })), /budget/);
      await assert.rejects(run(row.file, row.args, { [limit]: 1 }), /budget/);
    }
    assert.equal((await run(row.file, row.args, { maxOutputBytes: 8192 })).stdout, row.stdout);
    await assert.rejects(run(row.file, row.args, { maxOutputBytes: 1 }), /output.*exceeded/);
  }
});
