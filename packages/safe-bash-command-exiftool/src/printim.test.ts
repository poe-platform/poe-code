import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/fs/memory";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createExiftoolArguments, createExiftoolCommand, evalSyncExiftool, inspectJpeg } from "./index.js";
import { Resources } from "./resources.js";

// Recorded JPEG inputs and binary output from ExifTool 13.59.
const cases: { name: string; jpeg: string; stdout: string; stderr: string; code: number }[] = JSON.parse(
  await readFile(new URL("./fixtures/printim.json", import.meta.url), "utf8"),
);
const signal = new AbortController().signal;
for (const fixture of cases) {
  test(`PrintIM ${fixture.name} preserves the recorded block and image`, async () => {
    const input = new Uint8Array(Buffer.from(fixture.jpeg, "hex"));
    const fs = createMemoryFuseFileSystem();
    await writeFuseFile(fs, "/print.jpg", input);
    const chunks: Uint8Array[] = [];
    let stderr = "";
    const result = await createExiftoolCommand().execute({ command: "exiftool", args: ["-b", "-PrintIM", "print.jpg"],
      fs, cwd: "/", env: {}, signal, stdin: (async function* () {})(),
      stdout: { async write(bytes) { chunks.push(bytes.slice()); } },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
    });
    assert.equal(result.exitCode, fixture.code, stderr);
    assert.equal(stderr, fixture.stderr);
    assert.equal(Buffer.concat(chunks).toString("hex"), fixture.stdout);
    assert.deepEqual(await readFuseFile(fs, "/print.jpg"), input);
    assert.deepEqual(JSON.parse(evalSyncExiftool(undefined, ["-j", "-Artist", "-ImageWidth", "-ImageHeight", "print.jpg"], () => input)!),
      [{ SourceFile: "print.jpg", Artist: "River", ImageWidth: 8, ImageHeight: 8 }]);
  });
}

test("PrintIM SDK extraction retains output limits", async () => {
  const fixture = cases[0]!;
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/print.jpg", Buffer.from(fixture.jpeg, "hex"));
  const args = createExiftoolArguments({ files: ["print.jpg"], format: "binary", tags: ["PrintIM"] }, { signal });
  for (const maxOutputBytes of [22, 21]) {
    const chunks: Uint8Array[] = [];
    const execution = createExiftoolCommand({ limits: { maxOutputBytes } }).execute({ command: "exiftool",
      args: args.args, argumentValues: args, fs, cwd: "/", env: {}, signal, stdin: (async function* () {})(),
      stdout: { async write(bytes) { chunks.push(bytes.slice()); } }, stderr: { async write() {} },
    });
    if (maxOutputBytes === 21) {
      await assert.rejects(async () => await execution, /output budget exceeded/);
      assert.equal(chunks.length, 0);
    } else {
      assert.equal((await execution).exitCode, 0);
      assert.equal(Buffer.concat(chunks).toString("hex"), fixture.stdout);
    }
  }
});

test("PrintIM retains resource accounting and cancellation", () => {
  const input = new Uint8Array(Buffer.from(cases[0]!.jpeg, "hex"));
  const resources = new Resources({ signal });
  const tags = inspectJpeg(input, resources).tags;
  assert.equal(tags.find(tag => tag.name === "PrintIM")?.raw?.length, 22);
  for (const [kind, limit] of [["retained", "maxRetainedBytes"], ["decoded", "maxDecodedBytes"], ["work", "maxWork"]] as const) {
    assert.throws(() => inspectJpeg(input, { signal, [limit]: resources.usage[kind] - 1 }), /budget exceeded/);
    assert.equal(inspectJpeg(input, { signal, [limit]: resources.usage[kind] }).tags.length, tags.length);
  }
  const reason = new Error("cancel PrintIM read");
  assert.throws(() => inspectJpeg(input, { signal: AbortSignal.abort(reason) }), error => error === reason);
});
