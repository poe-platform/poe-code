import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/fs/memory";
import { readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createCommandArguments } from "safe-bash-contracts/command";
import { createExiftoolCommand } from "./command.js";
import { inspectContainerOrWebp } from "./containers.js";
import { Resources, ResourceLimitError, type ResourceLimits } from "./resources.js";
import fixtures from "../tests/docx-title-groups.json" with { type: "json" };

// Python zipfile archives and recorded ExifTool 13.59 / Archive::Zip 1.68 output.
async function invoke(fixture: typeof fixtures[number], limits: Partial<ResourceLimits> = {}) {
  const fs = createMemoryFuseFileSystem();
  const bytes = Buffer.from(fixture.docx, "base64");
  await writeFuseFile(fs, "/chart.docx", bytes);
  const argv = createCommandArguments(["-G1", "-s", "-Title", "-Company", "chart.docx"]);
  const stdout: Uint8Array[] = [], stderr: Uint8Array[] = [];
  const result = await createExiftoolCommand({ limits }).execute({
    command: "exiftool", args: argv.args, argumentValues: argv, fs, cwd: "/", env: {},
    signal: new AbortController().signal, stdin: (async function* () {})(),
    stdout: { async write(chunk) { stdout.push(new Uint8Array(chunk)); } },
    stderr: { async write(chunk) { stderr.push(new Uint8Array(chunk)); } },
  });
  assert.deepEqual(await readFuseFile(fs, "/chart.docx"), new Uint8Array(bytes));
  assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)), ["chart.docx"]);
  return { exitCode: result.exitCode, stdout: Buffer.concat(stdout).toString(), stderr: Buffer.concat(stderr).toString() };
}

for (const fixture of fixtures) {
  test(`DOCX family 1 text matches native output (${fixture.name})`, async () => {
    assert.deepEqual(await invoke(fixture), {
      exitCode: fixture.exitCode, stdout: fixture.stdout, stderr: fixture.stderr,
    });
  });

  if (!fixture.stdout) continue;
  test(`DOCX title grouping preserves resource admission (${fixture.name})`, async () => {
    const bytes = Buffer.from(fixture.docx, "base64");
    const original = Buffer.from(bytes);
    const signal = new AbortController().signal;
    const baseline = new Resources({ signal });
    inspectContainerOrWebp(bytes, "DOCX", baseline);
    for (const [kind, limit] of [["work", "maxWork"], ["retained", "maxRetainedBytes"], ["decoded", "maxDecodedBytes"]] as const) {
      const resources = new Resources({ signal, [limit]: baseline.usage[kind] - 1 });
      assert.throws(() => inspectContainerOrWebp(bytes, "DOCX", resources), ResourceLimitError);
      resources.close();
    }
    baseline.close();
    assert.deepEqual(bytes, original);
    await assert.rejects(invoke(fixture, { maxOutputBytes: Buffer.byteLength(fixture.stdout) - 1 }), /output budget exceeded/);
  });
}
