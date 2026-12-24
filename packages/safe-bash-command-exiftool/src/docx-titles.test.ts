import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/fs/memory";
import { readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createCommandArguments, type CommandArguments } from "safe-bash-contracts/command";
import { createExiftoolCommand } from "./command.js";
import { createExiftoolArguments } from "./sdk.js";
import { inspectContainerOrWebp } from "./containers.js";
import { Resources, ResourceLimitError, type ResourceLimits } from "./resources.js";
import { zip } from "../tests/zip.js";
import fixtures from "../tests/docx-titles.json" with { type: "json" };

const signal = new AbortController().signal;
async function invoke(bytes: Uint8Array, argv: CommandArguments, limits: Partial<ResourceLimits> = {}, executionSignal = signal) {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/chart.docx", bytes);
  const stdout: Uint8Array[] = [], stderr: Uint8Array[] = [];
  try {
    const result = await createExiftoolCommand({ limits }).execute({
      command: "exiftool", args: argv.args, argumentValues: argv, fs, cwd: "/", env: {}, signal: executionSignal,
      stdin: (async function* () {})(),
      stdout: { async write(chunk) { stdout.push(new Uint8Array(chunk)); } },
      stderr: { async write(chunk) { stderr.push(new Uint8Array(chunk)); } },
    });
    return { exitCode: result.exitCode, stdout: Buffer.concat(stdout).toString(), stderr: Buffer.concat(stderr).toString() };
  } finally {
    assert.deepEqual(await readFuseFile(fs, "/chart.docx"), new Uint8Array(bytes));
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)), ["chart.docx"]);
  }
}

// Original Python ZIP archives and recorded ExifTool 13.59 / Archive::Zip 1.68 output.
for (const fixture of fixtures) {
  const bytes = Buffer.from(fixture.docx, "base64");
  test(`DOCX ${fixture.name} titles match native CLI JSON, text and list selection`, async () => {
    for (const { args, ...expected } of fixture.outputs) {
      const actual = await invoke(bytes, createCommandArguments(args));
      if (fixture.name === "multiple" && args.includes("-j")) {
        assert.equal(actual.exitCode, expected.exitCode);
        assert.equal(actual.stderr, expected.stderr);
        assert.deepEqual(JSON.parse(actual.stdout), JSON.parse(expected.stdout));
      } else assert.deepEqual(actual, expected);
    }
  });

  test(`DOCX ${fixture.name} titles retain SDK JSON parity and budgets`, async () => {
    const argv = createExiftoolArguments({ files: ["chart.docx"], tags: ["TitlesOfParts"], format: "json" }, { signal });
    const actual = await invoke(bytes, argv);
    assert.deepEqual(JSON.parse(actual.stdout), JSON.parse(fixture.outputs[0]!.stdout));
    assert.equal(actual.exitCode, 0);
    assert.equal(actual.stderr, "");
    await assert.rejects(invoke(bytes, argv, { maxOutputBytes: Buffer.byteLength(actual.stdout) - 1 }), /output.*exceeded/i);
    const baseline = new Resources({ signal });
    inspectContainerOrWebp(bytes, "DOCX", baseline);
    for (const [kind, limit] of [["work", "maxWork"], ["retained", "maxRetainedBytes"], ["decoded", "maxDecodedBytes"]] as const) {
      const resources = new Resources({ signal, [limit]: baseline.usage[kind] - 1 });
      assert.throws(() => inspectContainerOrWebp(bytes, "DOCX", resources), ResourceLimitError);
      resources.close();
    }
    baseline.close();
    const reason = new Error("cancel DOCX titles");
    await assert.rejects(invoke(bytes, argv, {}, AbortSignal.abort(reason)), error => error === reason);
  });
}

test("DOCX singleton titles follow JSON scalar serialization", async () => {
  for (const [title, scalar] of [["123", 123], ["true", true]] as const) {
    const bytes = zip([{ name: "docProps/app.xml", text: `<Properties><TitlesOfParts><vector><lpstr>${title}</lpstr></vector></TitlesOfParts></Properties>` }]);
    const actual = await invoke(bytes, createCommandArguments(["-j", "-TitlesOfParts", "chart.docx"]));
    assert.deepEqual(JSON.parse(actual.stdout), [{ SourceFile: "chart.docx", TitlesOfParts: scalar }]);
  }
});
