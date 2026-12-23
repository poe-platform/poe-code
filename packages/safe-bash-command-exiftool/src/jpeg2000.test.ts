import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/fs/memory";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createExiftoolCommand, type ExiftoolCommandOptions } from "./command.js";
import { createExiftoolArguments } from "./sdk.js";
import { inspectJpeg2000, inspectJpeg2000Codestream } from "./jpeg2000.js";
import { Resources } from "./resources.js";

const signal = new AbortController().signal;
// OpenJPEG 2.5.3 fixture; dimensions independently verified with Pillow 11.3.0.
const fixture = new Uint8Array(Buffer.from("0000000c6a5020200d0a870a00000014667479706a703220000000006a7032200000002d6a70326800000016696864720000000c000000100003070700000000000f636f6c72010000000000100000019a6a703263ff4fff51002f0000000000100000000c0000000000000000000000100000000c00000000000000000003070101070101070101ff52000c00000001000304040001ff5c000d4040484850484850484850ff640025000143726561746564206279204f70656e4a5045472076657273696f6e20322e352e33ff90000a0000000001190001ff93df803004b6da349057df80380789cc9451ff7fdf8030076d84b5c077cfc0167e0070fb40c004b616400e042d130002e3c7da0b03e40500f84208f03340c805cc057fc7da0b1f681c1f50180b4ae9615f063df1057cefcfc0263ed0b87da0e014d0d811bc42c17ebf0c5d1ade89a84e0064a5bf12c574bc679c53c7da1103e40b00f843102f77fcbb5a983f0b6673dc0b11f1dfc7da0f1f684c1f50301362f32d8a9eaf0b667acb8edd7917f711fa0014837fcfc02a3ed0987da080239fcd3a20aa3831171f09c6c93f57e17398df23a190efc7da1103e40d00f843216dbf32cc2fd65707168b7b197f22f73fc7da111f68541f5020242768e84f8673a907168b7b5d9968f95c6f22f7531fffd9", "hex"));

async function invoke(bytes: Uint8Array, file: string, args: readonly string[], options?: ExiftoolCommandOptions, executionSignal = signal) {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/" + file, bytes);
  let stdout = "", stderr = "";
  const cleanups: (() => void | Promise<void>)[] = [];
  try {
    const result = await createExiftoolCommand(options).execute({
      command: "exiftool", args: [...args, file], fs, cwd: "/", env: {}, signal: executionSignal,
      stdin: (async function* () {})(),
      stdout: { async write(chunk) { stdout += new TextDecoder().decode(chunk); } },
      stderr: { async write(chunk) { stderr += new TextDecoder().decode(chunk); } },
      registerCleanup(cleanup) { cleanups.push(cleanup); },
    });
    assert.equal(Buffer.compare(await readFuseFile(fs, "/" + file), bytes), 0);
    return { ...result, stdout, stderr };
  } finally { for (const cleanup of cleanups) await cleanup(); }
}

for (const file of ["audit-basic.jpeg2000", "audit-basic.jp2"]) {
  test(`${file}: filtered dimensions preserve selector order and JSON numbers`, async () => {
    assert.deepEqual(await invoke(fixture, file, ["-s", "-ImageWidth", "-ImageHeight"]), {
      exitCode: 0, stdout: "ImageWidth                      : 16\nImageHeight                     : 12\n", stderr: "",
    });
    assert.deepEqual(await invoke(fixture, file, ["-s3", "-ImageHeight", "-ImageWidth"]), {
      exitCode: 0, stdout: "12\n16\n", stderr: "",
    });
    const args = createExiftoolArguments({ files: [file], tags: ["ImageHeight", "ImageWidth"], format: "json" }, { signal }).args;
    const result = await invoke(fixture, file, args.slice(0, -1));
    assert.equal(result.exitCode, 0, result.stderr);
    assert.deepEqual(JSON.parse(result.stdout), [{ SourceFile: file, ImageHeight: 12, ImageWidth: 16 }]);
  });
}

function box(type: string, payload: Uint8Array, extended = false): Uint8Array {
  const bytes = new Uint8Array((extended ? 16 : 8) + payload.length);
  const view = new DataView(bytes.buffer);
  view.setUint32(0, extended ? 1 : bytes.length);
  bytes.set(new TextEncoder().encode(type), 4);
  if (extended) view.setUint32(12, bytes.length);
  bytes.set(payload, extended ? 16 : 8);
  return bytes;
}

test("JP2 scans bounded boxes and reads unsigned big-endian dimensions without a codestream", async () => {
  const payload = fixture.slice(48, 62);
  new DataView(payload.buffer).setUint32(0, 0x01020304);
  new DataView(payload.buffer).setUint32(4, 0x80000001);
  const signature = fixture.subarray(0, 12);
  for (const extended of [false, true]) {
    const header = box("jp2h", Buffer.concat([box("free", new Uint8Array(3)), box("ihdr", payload, extended)]), extended);
    const bytes = Buffer.concat([signature, box("free", new Uint8Array(5), extended), header]);
    const result = await invoke(bytes, "image.bin", ["-j", "-ImageWidth", "-ImageHeight", "-FileType", "-MIMEType"]);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.deepEqual(JSON.parse(result.stdout), [{ SourceFile: "image.bin", ImageWidth: 2147483649, ImageHeight: 16909060, FileType: "JP2", MIMEType: "image/jp2" }]);
  }
  const header = box("jp2h", box("ihdr", payload));
  new DataView(header.buffer).setUint32(0, 0);
  new DataView(header.buffer).setUint32(8, 0);
  assert.equal((await invoke(Buffer.concat([signature, header]), "image.jp2", ["-s3", "-ImageWidth"])).stdout, "2147483649\n");
});

test("JP2 rejects invalid signatures, malformed lengths and missing or truncated image headers", async () => {
  const signature = fixture.subarray(0, 12);
  const damaged: Uint8Array[] = [
    fixture.subarray(0, 11),
    Buffer.concat([signature, new Uint8Array(7)]),
    Buffer.concat([signature, box("jp2h", new Uint8Array())]),
    Buffer.concat([signature, box("ihdr", fixture.subarray(48, 62))]),
    Buffer.concat([signature, box("jp2h", box("ihdr", new Uint8Array(13)))]),
    Buffer.concat([signature, box("jp2h", box("ihdr", new Uint8Array(14)))]),
    Buffer.concat([signature, box("free", new Uint8Array(), true).subarray(0, 12)]),
  ];
  for (const [offset, value] of [[8, 0], [32, 7], [32, 0xffffffff], [40, 46], [48, 0], [52, 0]] as const) {
    const bytes = fixture.slice();
    new DataView(bytes.buffer).setUint32(offset, value);
    damaged.push(bytes);
  }
  const huge = box("free", new Uint8Array(), true);
  new DataView(huge.buffer).setUint32(8, 0x200000);
  damaged.push(Buffer.concat([signature, huge]));
  const nested = fixture.slice();
  new DataView(nested.buffer).setUint32(40, 0); // Extending to EOF must not escape jp2h.
  damaged.push(nested);
  for (const bytes of damaged) {
    const result = await invoke(bytes, "invalid.jp2", ["-j"]);
    assert.equal(result.exitCode, 1);
    assert.deepEqual(JSON.parse(result.stdout), []);
    assert.match(result.stderr, /JPEG 2000/);
  }
});

test("JP2 extraction preserves resource limits, cancellation and read-only behavior", async () => {
  const args = ["-s3", "-ImageWidth", "-ImageHeight"];
  assert.equal((await invoke(fixture, "image.jp2", args, { limits: { maxInputBytes: fixture.length } })).stdout, "16\n12\n");
  for (const limits of [{ maxInputBytes: fixture.length - 1 }, { maxWork: 1 }, { maxDecodedBytes: 1 }, { maxRetainedBytes: 1 }, { maxOutputBytes: 1 }]) {
    await assert.rejects(invoke(fixture, "image.jp2", args, { limits }), /exceeded/);
  }
  await assert.rejects(invoke(fixture, "image.jp2", args, undefined, AbortSignal.abort(new Error("cancelled"))), /cancelled/);
  for (const assignment of ["-ImageWidth=20", "-Title=Changed", "-all="]) {
    const result = await invoke(fixture, "image.jp2", [assignment]);
    assert.equal(result.exitCode, 1);
    assert.match(result.stderr, /writer not yet supported/);
  }
});

test("JP2 parsing cost is independent of the codestream and honors parser budgets", () => {
  const usages = [fixture, fixture.subarray(0, 77)].map(bytes => {
    const resources = new Resources({ signal });
    inspectJpeg2000(bytes, resources, true);
    return resources.usage;
  });
  assert.deepEqual(usages[0], usages[1]);
  for (const [kind, limit] of [["work", "maxWork"], ["decoded", "maxDecodedBytes"], ["retained", "maxRetainedBytes"]] as const) {
    assert.throws(() => inspectJpeg2000(fixture, new Resources({ signal, [limit]: usages[0]![kind] - 1 }), true), /budget exceeded/);
  }
  assert.equal(inspectJpeg2000(fixture, new Resources({ signal }), false).some(tag => tag.name === "ImageSize"), false);
});

// SOC followed by a one-component SIZ marker; no compressed pixels are needed.
function codestream(width = 64, height = 64, x = 0, y = 0): Uint8Array {
  const bytes = new Uint8Array(45);
  bytes.set([0xff, 0x4f, 0xff, 0x51, 0, 41]);
  const view = new DataView(bytes.buffer);
  for (const [offset, value] of [[8, width + x], [12, height + y], [16, x], [20, y], [24, width + x], [28, height + y]] as const) {
    view.setUint32(offset, value);
  }
  view.setUint16(40, 1);
  bytes.set([7, 1, 1], 42);
  return bytes;
}

test("raw JPEG 2000 reads selected dimensions and J2C identity by signature", async () => {
  for (const file of ["chart.j2k", "chart.j2c", "chart.jpc", "chart.bin"]) {
    const bytes = codestream();
    assert.deepEqual(await invoke(bytes, file, ["-j", "-ImageWidth", "-ImageHeight"]), {
      exitCode: 0, stdout: `[{\n  "SourceFile": "${file}",\n  "ImageWidth": 64,\n  "ImageHeight": 64\n}]\n`, stderr: "",
    });
    assert.deepEqual(await invoke(bytes, file, ["-s", "-ImageWidth", "-ImageHeight"]), {
      exitCode: 0, stdout: "ImageWidth                      : 64\nImageHeight                     : 64\n", stderr: "",
    });
    assert.deepEqual(await invoke(bytes, file, ["-j", "-FileType", "-FileTypeExtension", "-MIMEType"]), {
      exitCode: 0, stdout: `[{\n  "SourceFile": "${file}",\n  "FileType": "J2C",\n  "FileTypeExtension": "j2c",\n  "MIMEType": "image/x-j2c"\n}]\n`, stderr: "",
    });
  }
});

test("raw JPEG 2000 subtracts unsigned SIZ origins and preserves SDK selector order", async () => {
  const bytes = codestream(0x80000001, 0x01020304, 17, 23);
  const args = createExiftoolArguments({ files: ["offset.j2k"], tags: ["ImageHeight", "ImageWidth"], format: "json" }, { signal }).args;
  const result = await invoke(bytes, "offset.j2k", args.slice(0, -1));
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(JSON.parse(result.stdout), [{ SourceFile: "offset.j2k", ImageHeight: 16909060, ImageWidth: 2147483649 }]);
  assert.equal((await invoke(bytes, "offset.j2k", ["-s3", "-ImageSize"])).stdout, "2147483649x16909060\n");
});

test("raw JPEG 2000 rejects truncated SIZ, invalid lengths and invalid dimensions", async () => {
  const damaged = Array.from({ length: 45 }, (_, length) => codestream().subarray(0, length));
  for (const [offset, value] of [[0, 0], [2, 0xff52], [4, 0], [4, 40], [4, 44], [40, 0], [40, 2], [40, 65535]] as const) {
    const bytes = codestream();
    new DataView(bytes.buffer).setUint16(offset, value);
    damaged.push(bytes);
  }
  damaged.push(codestream(0, 64), codestream(64, 0), codestream(-1, 64, 1), codestream(64, -1, 0, 1));
  for (const bytes of damaged) {
    const result = await invoke(bytes, "invalid.j2k", ["-j", "-ImageWidth"]);
    assert.equal(result.exitCode, 1);
    assert.equal(result.stdout, "[]\n");
    assert.match(result.stderr, bytes.length ? /JPEG 2000/ : /File is empty/);
  }
});

test("raw JPEG 2000 preserves resource admission, cancellation and read-only behavior", async () => {
  const bytes = codestream(), args = ["-s3", "-ImageWidth", "-ImageHeight"];
  const result = await invoke(bytes, "chart.j2k", args);
  assert.equal(result.stdout, "64\n64\n");
  assert.deepEqual(await invoke(bytes, "chart.j2k", args, { limits: { maxInputBytes: bytes.length, maxOutputBytes: 6 } }), result);
  for (const limits of [{ maxInputBytes: bytes.length - 1 }, { maxWork: 1 }, { maxDecodedBytes: 1 }, { maxRetainedBytes: 1 }, { maxOutputBytes: 5 }]) {
    await assert.rejects(invoke(bytes, "chart.j2k", args, { limits }), /exceeded/);
  }
  await assert.rejects(invoke(bytes, "chart.j2k", args, undefined, AbortSignal.abort(new Error("cancelled"))), /cancelled/);
  for (const assignment of ["-ImageWidth=20", "-Title=Changed", "-all="]) {
    const result = await invoke(bytes, "chart.j2k", [assignment]);
    assert.equal(result.exitCode, 1);
    assert.match(result.stderr, /writer not yet supported/);
  }
});

test("raw JPEG 2000 parser admits storage and work independently of compressed pixels", () => {
  const header = codestream();
  const bytes = new Uint8Array(100_000);
  bytes.set(header);
  const usages = [header, bytes].map(input => {
    const resources = new Resources({ signal });
    inspectJpeg2000Codestream(input, resources, true);
    return resources.usage;
  });
  assert.deepEqual(usages[0], usages[1]);
  for (const [kind, limit] of [["work", "maxWork"], ["decoded", "maxDecodedBytes"], ["retained", "maxRetainedBytes"]] as const) {
    const amount = usages[0]![kind];
    assert.equal(inspectJpeg2000Codestream(header, new Resources({ signal, [limit]: amount }), true).length, 5);
    assert.throws(() => inspectJpeg2000Codestream(header, new Resources({ signal, [limit]: amount - 1 }), true), /budget exceeded/);
  }
  const controller = new AbortController();
  const resources = new Resources({ signal: controller.signal });
  controller.abort(new Error("cancel parser"));
  assert.throws(() => inspectJpeg2000Codestream(header, resources, true), /cancel parser/);
  assert.equal(inspectJpeg2000Codestream(header, new Resources({ signal }), false).some(tag => tag.name === "ImageSize"), false);
  const embedded = new Uint8Array(header.length + 7);
  embedded.set(header, 7);
  assert.deepEqual(inspectJpeg2000Codestream(embedded.subarray(7), new Resources({ signal }), false),
    inspectJpeg2000Codestream(header, new Resources({ signal }), false));
});
