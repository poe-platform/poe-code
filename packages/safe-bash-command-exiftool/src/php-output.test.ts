import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/fs/memory";
import { readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createExiftoolCommand, evalSyncExiftool, type ExiftoolCommandOptions } from "./command.js";
import { createExiftoolArguments } from "./sdk.js";
import { parseArguments } from "./arguments.js";
import { renderPresentation } from "./presentation.js";
import { Resources, exiftoolLimits } from "./resources.js";
import { encodePhpScalar } from "./scalar.js";
import recorded from "./fixtures/php-output.json" with { type: "json" };

const files = new Map(Object.entries(recorded.files).map(([name, hex]) => [name, Buffer.from(hex, "hex")]));
const signal = new AbortController().signal;

async function invoke(args: readonly string[], options?: ExiftoolCommandOptions, names = [...files.keys()], executionSignal = signal) {
  const fs = createMemoryFuseFileSystem();
  let stdout = "", stderr = "", bytesRead = 0;
  try {
    for (const [index, bytes] of [...files.values()].entries()) await writeFuseFile(fs, "/" + names[index], bytes);
    const read = fs.read.bind(fs);
    fs.read = async (...args) => { const bytes = await read(...args); bytesRead += bytes.length; return bytes; };
    let exitCode: number | undefined, error: unknown;
    try {
      ({ exitCode } = await createExiftoolCommand(options).execute({ command: "exiftool", args, fs, cwd: "/", env: {},
        signal: executionSignal, stdin: (async function* () {})(),
        stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
      }));
    } catch (reason) { error = reason; }
    const consumed = bytesRead;
    for (const [index, bytes] of [...files.values()].entries()) assert.deepEqual(Buffer.from(await readFuseFile(fs, "/" + names[index])), bytes);
    assert.equal((await readFuseDirectory(fs, "/")).length, files.size);
    return { exitCode, stdout, stderr, error, bytesRead: consumed };
  } finally { await fs.destroy(); }
}

for (const { name, args, exitCode, stdout, stderr } of recorded.cases) {
  test(`PHP JPEG output matches recorded ${recorded.reference}: ${name}`, async () => {
    const result = await invoke(args);
    assert.equal(result.error, undefined);
    assert.deepEqual({ exitCode: result.exitCode, stdout: result.stdout, stderr: result.stderr }, { exitCode, stdout, stderr });
    assert.equal(result.bytesRead, files.get("image.jpg")!.length);
    assert.equal(evalSyncExiftool(undefined, args, file => files.get(file)), stdout);
  });
}

test("PHP SDK output uses the same selected JPEG values", async () => {
  const { args } = createExiftoolArguments({ files: ["image.jpg"], tags: ["ISO", "Artist"], format: "php" }, { signal });
  assert.equal((await invoke(args)).stdout, recorded.cases[0]!.stdout);
});

test("PHP output admits exact UTF-8 bytes including array delimiters", async () => {
  const names = ["café水.jpg", "other.jpg"];
  const args = ["-php", "-ISO", "-Artist", names[0]!];
  const expected = recorded.cases[0]!.stdout.replace("image.jpg", names[0]!);
  const exact = await invoke(args, { limits: { maxOutputBytes: Buffer.byteLength(expected) } }, names);
  assert.equal(exact.error, undefined);
  assert.equal(exact.stdout, expected);
  const bounded = await invoke(args, { limits: { maxOutputBytes: Buffer.byteLength(expected) - 1 } }, names);
  assert.match(String(bounded.error), /output.*exceeded/);
  assert.equal(bounded.stdout, "");
});

test("PHP reads retain cumulative input, work, memory and cancellation limits", async () => {
  const args = ["-php", "-q", "-ISO", "image.jpg", "other.jpg"];
  const total = [...files.values()].reduce((sum, bytes) => sum + bytes.length, 0);
  const exact = await invoke(args, { limits: { maxInputBytes: total } });
  assert.equal(exact.error, undefined);
  assert.equal(exact.bytesRead, total);
  assert.equal(exact.stdout, 'Array(Array(\n  "SourceFile" => "image.jpg",\n  "ISO" => 100\n),\nArray(\n  "SourceFile" => "other.jpg",\n  "ISO" => 200\n));\n');
  const bounded = await invoke(args, { limits: { maxInputBytes: total - 1 } });
  assert.match(String(bounded.error), /input.*exceeded/);
  assert.equal(bounded.bytesRead, files.get("image.jpg")!.length);
  for (const limit of ["maxWork", "maxRetainedBytes", "maxDecodedBytes"] as const) {
    const result = await invoke(args, { limits: { [limit]: 1 } });
    assert.match(String(result.error), /budget exceeded/);
    assert.equal(result.bytesRead, 0);
  }
  const reason = new Error("cancel PHP extraction");
  assert.equal((await invoke(args, undefined, undefined, AbortSignal.abort(reason))).error, reason);
});

test("PHP summaries and missing-file diagnostics consume the shared output budget", async () => {
  const args = ["-php", "-ISO", "image.jpg", "other.jpg"];
  const quiet = await invoke(["-q", ...args]);
  const summary = "    2 image files read\n";
  const exact = await invoke(args, { limits: { maxOutputBytes: Buffer.byteLength(quiet.stdout + summary) } });
  assert.equal(exact.error, undefined);
  assert.equal(exact.stdout, quiet.stdout);
  assert.equal(exact.stderr, summary);
  assert.equal(evalSyncExiftool(undefined, args, file => files.get(file)), undefined);
  const bounded = await invoke(args, { limits: { maxOutputBytes: Buffer.byteLength(quiet.stdout + summary) - 1 } });
  assert.match(String(bounded.error), /output.*exceeded/);
  assert.equal(bounded.stdout, quiet.stdout);
  assert.equal(bounded.stderr, "");
  const missing = await invoke(["-php", "-ISO", "missing.jpg"]);
  assert.equal(missing.exitCode, 1);
  assert.ok(missing.stderr.includes("missing.jpg"));
  const diagnostic = await invoke(["-php", "-ISO", "missing.jpg"], { limits: { maxOutputBytes: Buffer.byteLength(missing.stderr) - 1 } });
  assert.match(String(diagnostic.error), /output.*exceeded/);
  assert.equal(diagnostic.stderr, "");
});

// ExifTool 13.59 EscapeJSON's PHP branch uses hexadecimal controls, quoted
// booleans and escaped interpolation, while preserving numeric spelling.
test("PHP scalar escaping preserves numeric types and quotes interpolation", () => {
  for (const [input, expected] of [
    ["100", "100"], ["1.25e+2", "1.25e+2"], ["001", '"001"'], ["true", '"true"'],
    ['a"\\$x\n\t\r\u0001\u007f\0b\0', '"a\\"\\\\\\$x\\n\\t\\r\\x01\\x7F\\x00b"'],
    ["水😀", '"水😀"'],
  ]) assert.equal(encodePhpScalar(input!), expected);
  assert.equal(encodePhpScalar("100", true), '"100"');
});

test("PHP arrays preserve list items, groups, missing tags and bounded staging", () => {
  const invocation = parseArguments(["-php", "-G1", "-f", "-Subject", "-MissingTag", "image.jpg"], exiftoolLimits);
  const tag = { name: "Subject", group: "XMP-dc", rawName: "subject", chunkType: "XMP", instance: 0, index: 0, offset: 0,
    raw: new Uint8Array(), value: "1, $two", listValues: ["1", "$two"] };
  const baseline = new Resources({ signal });
  assert.equal(renderPresentation("image.jpg", [tag], invocation, baseline),
    'Array(\n  "SourceFile" => "image.jpg",\n  "XMP-dc:Subject" => Array("1","\\$two"),\n  "MissingTag" => "-"\n)');
  for (const [kind, limit] of [["work", "maxWork"], ["decoded", "maxDecodedBytes"], ["retained", "maxRetainedBytes"]] as const) {
    assert.throws(() => renderPresentation("image.jpg", [tag], invocation, new Resources({ signal, [limit]: baseline.usage[kind] - 1 })), /budget exceeded/);
  }
  for (const extra of [["-j"], ["-csv"], ["-b"], ["-h"], ["-X"], ["-T"], ["-args"], ["-p", "$ISO"], ["-Artist=new"], ["-o", "new.jpg"]]) {
    assert.throws(() => parseArguments(["-php", ...extra, "image.jpg"], exiftoolLimits), /Conflicting|require extraction/);
  }
});
