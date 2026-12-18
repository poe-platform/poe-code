import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/fs/memory";
import { readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createExiftoolCommand, editJpeg, evalSyncExiftool, inspectJpeg } from "./index.js";
import { Resources } from "./resources.js";
import { jpegFrameScan } from "../tests/fixtures.js";

// Recorded ExifTool 13.59 outputs; no native reference process is needed.
const cases: { tag: string; value: string; jpeg: string; binary: string; text: string; json: string }[] = JSON.parse(
  await readFile(new URL("../../safe-bash-rust/tests/fixtures/exiftool-jpeg-whitespace.json", import.meta.url), "utf8"),
);
const signal = new AbortController().signal;
// Software uses the same upstream tag policy as Make.
const softwareCases = cases.filter(fixture => fixture.tag === "Make").map(fixture => ({
  ...fixture, tag: "Software", jpeg: Buffer.from(editJpeg(new Uint8Array([255, 216, ...jpegFrameScan]),
    [{ name: "Software", operation: "set", value: fixture.value }], { signal })).toString("base64"),
}));
for (const fixture of [...cases, ...softwareCases]) {
  test(`${fixture.tag} ${JSON.stringify(fixture.value)} matches recorded extraction`, async () => {
    const input = new Uint8Array(Buffer.from(fixture.jpeg, "base64"));
    const fs = createMemoryFuseFileSystem();
    await writeFuseFile(fs, "/a.jpg", input);
    const label = fixture.tag === "Model" ? "Camera Model Name" : fixture.tag === "ImageDescription" ? "Image Description" : fixture.tag;
    const formats = [
      { args: ["-b"], expected: fixture.binary },
      { args: ["-j"], expected: fixture.json },
      { args: ["-s3"], expected: fixture.text },
      { args: ["-n", "-s3"], expected: fixture.text },
      { args: [], expected: label.padEnd(32) + ": " + fixture.text },
      { args: ["-n"], expected: label.padEnd(32) + ": " + fixture.text },
    ];
    for (const format of formats) {
      const args = [...format.args, "-" + fixture.tag, "a.jpg"];
      let stdout = "", stderr = "";
      const result = await createExiftoolCommand().execute({ command: "exiftool", args, fs, cwd: "/", env: {}, signal,
        stdin: (async function* () {})(),
        stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
      });
      assert.equal(result.exitCode, 0, stderr);
      assert.equal(stderr, "");
      if (format.args.includes("-j")) assert.deepEqual(JSON.parse(stdout), [{ SourceFile: "a.jpg", [fixture.tag]: format.expected }]);
      else assert.equal(stdout, format.expected, args.join(" "));
      // Binary output deliberately falls back to the asynchronous command.
      assert.equal(evalSyncExiftool(undefined, args, () => input), format.args.includes("-b") ? undefined : stdout);
    }
    assert.deepEqual(await readFuseFile(fs, "/a.jpg"), input);
    assert.equal((await readFuseDirectory(fs, "/")).length, 1);
  });
}

// Exif.pm applies the same RawConv policy to Software. Include all six ASCII
// whitespace bytes, inline values, all-whitespace values and non-ASCII controls.
for (const name of ["Make", "Model", "Artist", "Software"]) {
  test(`${name} normalizes only trailing ASCII whitespace and preserves writes`, () => {
    for (const [stored, expected] of [
      [" \tCam era \t\n\r\v\f", " \tCam era"], [" A ", " A"], [" \t\n", ""],
      ["Camera\u00a0", "Camera\u00a0"], ["Camera\u2003", "Camera\u2003"],
    ] as const) {
      const input = editJpeg(new Uint8Array([255, 216, ...jpegFrameScan]), [
        { name, operation: "set", value: stored },
        { name: "ImageDescription", operation: "set", value: "Description \t\n" },
        { name: "Copyright", operation: "set", value: "Copyright \t\n" },
      ], { signal });
      assert.ok(Buffer.from(input).includes(Buffer.from(stored + "\0")), "writer preserves stored bytes");
      const tags = inspectJpeg(input, { signal }).tags;
      assert.equal(tags.find(tag => tag.name === name)?.value, expected);
      assert.equal(tags.find(tag => tag.name === "ImageDescription")?.value, "Description \t\n");
      assert.equal(tags.find(tag => tag.name === "Copyright")?.value, "Copyright \t\n");
      assert.equal(JSON.parse(evalSyncExiftool(undefined, ["-j", "-" + name, "a.jpg"], () => input)!)[0][name], expected);
      const edited = editJpeg(input, [{ name: "Comment", operation: "set", value: "new" }], { signal });
      assert.ok(Buffer.from(edited).includes(Buffer.from(stored + "\0")), "unrelated edits preserve stored bytes");
    }
  });
}

test("duplicate whitespace values retain cumulative budgets and cancellation", () => {
  const fixture = cases.find(item => item.tag === "Model" && item.value === "Camera\t")!;
  const input = new Uint8Array(Buffer.from(fixture.jpeg, "base64"));
  const exif = Buffer.from(input).indexOf("Exif\0\0");
  const size = input[exif - 2]! * 256 + input[exif - 1]!;
  const segment = input.subarray(exif - 4, exif - 2 + size);
  const duplicate = new Uint8Array([255, 216, ...segment, ...segment, ...input.subarray(2)]);
  const resources = new Resources({ signal });
  const tags = inspectJpeg(duplicate, resources).tags;
  const models = tags.filter(tag => tag.name === "Model");
  assert.deepEqual(models.map(tag => tag.value), ["Camera", "Camera", "Camera"]);
  for (const [kind, limit] of [["retained", "maxRetainedBytes"], ["decoded", "maxDecodedBytes"], ["work", "maxWork"]] as const) {
    assert.throws(() => inspectJpeg(duplicate, { signal, [limit]: resources.usage[kind] - 1 }), /budget exceeded/);
    assert.equal(inspectJpeg(duplicate, { signal, [limit]: resources.usage[kind] }).tags.length, tags.length);
  }
  const reason = new Error("cancel whitespace read");
  assert.throws(() => inspectJpeg(duplicate, { signal: AbortSignal.abort(reason) }), error => error === reason);
});
