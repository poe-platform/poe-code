import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/fs/memory";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createExiftoolArguments, createExiftoolCommand, evalSyncExiftool } from "./index.js";

const signal = new AbortController().signal;
const input = new Uint8Array(await readFile(new URL("./fixtures/jpeg-metadata/Nikon.jpg", import.meta.url)));

// ExifTool 13.59 recordings for this unchanged Nikon fixture.
for (const [args, expected] of [
  [["-j", "-Quality"], [{ SourceFile: "input.jpg", Quality: "Fine" }]],
  [["-s", "-a", "-G1", "-Quality"], "[Nikon]         Quality                         : Fine\n"],
  [["-s", "-a", "-G1", "-n", "-Quality"], "[Nikon]         Quality                         : FINE\n"],
  [["-j", "-n", "-Quality"], [{ SourceFile: "input.jpg", Quality: "FINE  " }]],
  [["-j", "-Quality#"], [{ SourceFile: "input.jpg", Quality: "FINE  " }]],
] as const) {
  test(`Nikon Quality ${args.join(" ")} preserves display and raw forms`, async () => {
    const fs = createMemoryFuseFileSystem();
    try {
      await writeFuseFile(fs, "/input.jpg", input);
      let stdout = "", stderr = "";
      const result = await createExiftoolCommand().execute({ command: "exiftool", args: [...args, "input.jpg"],
        fs, cwd: "/", env: {}, signal, stdin: (async function* () {})(),
        stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
      });
      assert.equal(result.exitCode, 0, stderr);
      assert.equal(stderr, "");
      assert.deepEqual(typeof expected === "string" ? stdout : JSON.parse(stdout), expected);
      assert.deepEqual(await readFuseFile(fs, "/input.jpg"), input);
      await assert.rejects(readFuseFile(fs, "/input.jpg_original"));
    } finally { await fs.destroy(); }
  });
}

test("Nikon Quality typed selectors share the sync display conversion", () => {
  for (const numeric of [false, true]) {
    const carrier = createExiftoolArguments({ files: ["input.jpg"], tags: ["Quality"], format: "json", numeric }, { signal });
    assert.deepEqual(JSON.parse(evalSyncExiftool(undefined, carrier.args, () => input)!),
      [{ SourceFile: "input.jpg", Quality: numeric ? "FINE  " : "Fine" }]);
  }
});

test("Nikon Quality formats words while retaining RAW and non-words", () => {
  const offset = Buffer.from(input).indexOf("FINE  ");
  assert.ok(offset > 0);
  // Nikon.pm FormatString: words with vowels change case; RAW is an exception.
  for (const [stored, display] of [["BASIC ", "Basic"], ["NORMAL", "Normal"], ["RAW   ", "RAW"],
    ["JPEG  ", "Jpeg"], ["2FINE ", "2FINE"], ["FINE\t ", "Fine"]]) {
    const bytes = input.slice();
    bytes.set(new TextEncoder().encode(stored), offset);
    assert.deepEqual(JSON.parse(evalSyncExiftool(undefined, ["-j", "-Quality", "input.jpg"], () => bytes)!),
      [{ SourceFile: "input.jpg", Quality: display }]);
  }
});

test("other cameras retain their own Quality display", async () => {
  const bytes = new Uint8Array(await readFile(new URL("./fixtures/jpeg-metadata/FujiFilm.jpg", import.meta.url)));
  assert.deepEqual(JSON.parse(evalSyncExiftool(undefined, ["-j", "-Quality", "input.jpg"], () => bytes)!),
    [{ SourceFile: "input.jpg", Quality: "NORMAL " }]);
});

test("Nikon Quality skips pixel data and admits output before writing", async t => {
  const fs = createMemoryFuseFileSystem();
  try {
    const original = Buffer.from(input);
    const scanStart = original.indexOf(Buffer.from([255, 218]));
    assert.ok(scanStart > 0);
    const scanEnd = scanStart + 2 + original.readUInt16BE(scanStart + 2);
    const bytes = Buffer.concat([original.subarray(0, scanEnd), Buffer.alloc(1024 * 1024, 1), Buffer.from([255, 217])]);
    await writeFuseFile(fs, "/input.jpg", bytes);
    const read = t.mock.method(fs, "read");
    for (const maxOutputBytes of [4096, 1]) {
      let stdout = "";
      const result = createExiftoolCommand({ limits: { maxOutputBytes } }).execute({ command: "exiftool",
        args: ["-j", "-Quality", "input.jpg"], fs, cwd: "/", env: {}, signal, stdin: (async function* () {})(),
        stdout: { async write(chunk) { stdout += new TextDecoder().decode(chunk); } }, stderr: { async write() {} },
      });
      if (maxOutputBytes === 1) {
        await assert.rejects(async () => await result, /output.*exceeded/i);
        assert.equal(stdout, "");
      } else {
        assert.equal((await result).exitCode, 0);
        assert.deepEqual(JSON.parse(stdout), [{ SourceFile: "input.jpg", Quality: "Fine" }]);
      }
    }
    assert.ok(read.mock.calls.length > 0);
    for (const call of read.mock.calls) {
      const offset = Number(call.arguments[2]), size = call.arguments[3];
      assert.ok(offset + size <= scanEnd || offset >= bytes.length - 2, `unexpected pixel read at ${offset}`);
    }
  } finally { await fs.destroy(); }
});
