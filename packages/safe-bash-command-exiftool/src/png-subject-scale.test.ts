import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/fs/memory";
import { writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { fixture } from "../tests/fixtures.js";
import { createExiftoolCommand, evalSyncExiftool } from "./command.js";
import { createExiftoolArguments } from "./sdk.js";
import { editPng, inspectPng, pngChunk } from "./png.js";
import { Resources } from "./resources.js";

const signal = new AbortController().signal;
const names = ["SubjectUnits", "SubjectPixelWidth", "SubjectPixelHeight"];

function withScale(data = new Uint8Array([1, 48, 46, 53, 0, 49, 46, 53])): Uint8Array {
  const base = fixture();
  return new Uint8Array(Buffer.concat([base.subarray(0, 33), pngChunk("sCAL", data), base.subarray(33)]));
}

test("PNG sCAL exposes exact selected values and JSON in normal and numeric modes", async () => {
  // ExifTool 13.59 PNG.pm SubjectScale: unit byte followed by two var_strings.
  const fs = createMemoryFuseFileSystem();
  try {
    for (const [unit, label] of [[1, "meters"], [2, "radians"]] as const) {
      await writeFuseFile(fs, "/a.png", withScale(new Uint8Array([unit, 48, 46, 53, 0, 49, 46, 53])));
      for (const numeric of [false, true]) {
        const expected = { SubjectUnits: numeric ? unit : label, SubjectPixelWidth: 0.5, SubjectPixelHeight: 1.5 };
        for (const [format, selected] of [["-s3", [names[0]!]], ["-s3", [names[1]!]], ["-s3", [names[2]!]], ["-j", names]] as const) {
          let stdout = "", stderr = "";
          const result = await createExiftoolCommand().execute({ command: "exiftool",
            args: [format, ...(numeric ? ["-n"] : []), ...selected.map(name => "-" + name), "/a.png"],
            fs, cwd: "/", env: {}, signal, stdin: (async function* () {})(),
            stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
            stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
          });
          assert.equal(result.exitCode, 0, stderr);
          assert.equal(stderr, "");
          if (format === "-j") assert.deepEqual(JSON.parse(stdout), [{ SourceFile: "/a.png", ...expected }]);
          else assert.equal(stdout, String(expected[selected[0] as keyof typeof expected]) + "\n");
        }
      }
    }
  } finally { await fs.destroy(); }
});

test("SDK selects subject scale and preserves stored decimal and exponent strings", () => {
  const input = withScale(new TextEncoder().encode("\x020.50\x001.5e-3"));
  const carrier = createExiftoolArguments({ files: ["a.png"], tags: names, numeric: true, style: "values" }, { signal });
  assert.equal(evalSyncExiftool(undefined, carrier.args, () => input), "2\n0.50\n1.5e-3\n");
  assert.equal(evalSyncExiftool(undefined, ["-s3", "-SubjectUnits#", "a.png"], () => input), "2\n");
});

test("absent sCAL fabricates no values, even when pHYs is present", () => {
  const base = fixture();
  const density = pngChunk("pHYs", new Uint8Array([0, 0, 3, 232, 0, 0, 7, 208, 1]));
  for (const input of [base, new Uint8Array(Buffer.concat([base.subarray(0, 33), density, base.subarray(33)]))]) {
    assert.equal(inspectPng(input, { signal }).tags.some(tag => names.includes(tag.name)), false);
    assert.equal(evalSyncExiftool(undefined, ["-s3", ...names.map(name => "-" + name), "a.png"], () => input), "");
    assert.deepEqual(JSON.parse(evalSyncExiftool(undefined, ["-j", ...names.map(name => "-" + name), "a.png"], () => input)!), [{ SourceFile: "a.png" }]);
  }
});

test("subject scale owns its field bytes and stays read-only during text edits", () => {
  const input = withScale();
  const tags = inspectPng(input, { signal }).tags.filter(tag => tag.chunkType === "sCAL");
  assert.deepEqual(tags.map(tag => [tag.name, tag.value, tag.printValue, tag.offset, tag.group]), [
    ["SubjectUnits", "1", "meters", 41, "PNG-sCAL"],
    ["SubjectPixelWidth", "0.5", undefined, 42, "PNG-sCAL"],
    ["SubjectPixelHeight", "1.5", undefined, 46, "PNG-sCAL"],
  ]);
  const edited = editPng(input, [{ name: "Title", operation: "set", value: "new" }], { signal });
  assert.deepEqual(edited.subarray(33, 53), input.subarray(33, 53));
  for (const name of names) assert.throws(() => editPng(input, [{ name, operation: "set", value: "2" }], { signal }), /Tag write not yet supported/);
  input.fill(0);
  assert.deepEqual(tags.map(tag => tag.raw), [new Uint8Array([1]), new TextEncoder().encode("0.5"), new TextEncoder().encode("1.5")]);
});

test("subject scale respects chunk bounds, metadata budgets and cancellation", () => {
  for (const data of [new Uint8Array(), new Uint8Array([1]), new Uint8Array([1, 48, 46, 53]), new Uint8Array([1, 0, 49]), new Uint8Array([1, 49, 0])]) {
    assert.throws(() => inspectPng(withScale(data), { signal }), /Invalid PNG sCAL/);
  }
  const input = withScale();
  const corrupt = input.slice(); corrupt[41] = corrupt[41]! ^ 1;
  assert.throws(() => inspectPng(corrupt, { signal }), /CRC/);
  const truncated = input.slice(); new DataView(truncated.buffer).setUint32(33, input.length);
  assert.throws(() => inspectPng(truncated, { signal }), /truncated/);
  // Long variable-width fields must be admitted before decoding their strings.
  const large = withScale(new TextEncoder().encode("\x01" + "1".repeat(2048) + "\x001.5"));
  for (const bytes of [input, large]) {
    const resources = new Resources({ signal });
    inspectPng(bytes, resources);
    for (const [limit, usage] of [["maxWork", "work"], ["maxDecodedBytes", "decoded"], ["maxRetainedBytes", "retained"]] as const) {
      assert.throws(() => inspectPng(bytes, { signal, [limit]: resources.usage[usage] - 1 }), /budget exceeded/);
    }
  }
  const reason = new Error("cancel subject scale");
  assert.throws(() => inspectPng(input, { signal: AbortSignal.abort(reason) }), error => error === reason);
});
