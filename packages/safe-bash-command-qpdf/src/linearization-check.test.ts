import { mkdirFusePath, readFuseDirectory, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { constants, deflateSync, inflateSync } from "node:zlib";
import { PdfDocument } from "@poe-code/pdf-ast";
import { it } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createQpdfCommand, runQpdfCli, runQpdfCliSync } from "./index.js";

const valid = readFileSync(new URL("./fixtures/linearized.pdf", import.meta.url));
const malformed = readFileSync(new URL("./fixtures/linearized-malformed.pdf", import.meta.url));
// Native qpdf 12.4.2 accepts linearized.pdf; the malformed fixture is
// safe-bash output that native qpdf rejects with offset and object-count warnings.
function replace(from: string, to: string): Buffer {
  assert.equal(from.length, to.length);
  const bytes = Buffer.from(valid), offset = bytes.indexOf(from); assert.ok(offset >= 0);
  bytes.write(to, offset); return bytes;
}
function corruptHint(offset: number, value: number, input = valid, object = 11): Buffer {
  const bytes = Buffer.from(input), doc = PdfDocument.load(bytes);
  const stream = doc.cos.objects.get(object)!.value; assert.equal(stream.kind, "stream");
  if (stream.kind !== "stream") throw new Error("Missing hint stream");
  const decoded = inflateSync(stream.rawBytes); decoded.writeUInt32BE(value, offset);
  const encoded = deflateSync(decoded, { strategy: constants.Z_FILTERED }); assert.ok(encoded.length <= stream.rawBytes.length);
  const start = bytes.indexOf(stream.rawBytes); assert.ok(start >= 0);
  bytes.fill(0, start, start + stream.rawBytes.length); bytes.set(encoded, start);
  return bytes;
}
// Apache PDFBox attachment.pdf at 289a0b2c5bb15f5657ec8caa12da34532bf72cb9:
// pdfbox/src/test/resources/input/compression/attachment.pdf (Apache-2.0).
// SHA256 8f22a77cba7532516a486fea9e5e73cb834461d8a9bb1a4dc98185a825ddbe4a.
// The control was rewritten with native qpdf 11.9.0 --linearize --deterministic-id.
const attachment = readFileSync(new URL("./fixtures/linearized-attachment.pdf", import.meta.url));
const repairedAttachment = readFileSync(new URL("./fixtures/linearized-attachment-repaired.pdf", import.meta.url));
const cases = [
  ["attachment shared hints", attachment, true], ["repaired attachment", repairedAttachment, false],
  // Packed identifiers on page 1: change 1,2,4 to 3,2,4 or 1,1,4.
  ["wrong later-page shared object", corruptHint(42, 0x00350000, attachment, 60), true],
  ["missing later-page shared object", corruptHint(42, 0x00130000, attachment, 60), true],
  ["valid native output", valid, false], ["malformed hints", malformed, true],
  ["xref offset", replace("/T 1885", "/T 1884"), true],
  ["first page end", replace("/E 1046", "/E 1000"), true],
  ["file length", replace("/L 2183", "/L 2182"), false],
  ["page count", replace("/N 3", "/N 2"), true],
  ["first page object", replace("/O 12", "/O 13"), true],
  ["missing hint stream", replace("/H [ 564", "/H [ 565"), true],
  ["hint object count", corruptHint(0, 0), true],
  ["hint page offset", corruptHint(4, 0), true],
  ["shared object count", corruptHint(48, 0), true],
  ["shared group length", corruptHint(58, 0), true],
] as const;
for (const retained of [false, true]) for (const flag of ["--check", "--check-linearization", "--show-linearization"]) for (const [name, input, warning] of cases) {
  if (flag === "--show-linearization" && name !== "valid native output" && name !== "malformed hints") continue;
  it(`${flag} validates ${name} (retained=${retained})`, async () => {
    for (const warningExit0 of [false, true]) for (const noWarn of [false, true]) {
      const args = [...(noWarn ? ["--no-warn"] : []), flag, "in.pdf", ...(warningExit0 ? ["--warning-exit-0"] : [])];
      const results = [];
      if (retained) {
        const fs = createMemoryFuseFileSystem(); await mkdirFusePath(fs, "/scratch"); await writeFuseFile(fs, "/in.pdf", input);
        const stdout: Uint8Array[] = [], stderr: Uint8Array[] = [];
        const guarded = new Proxy(fs, { get(target, key) {
          if (key === "readFile" || key === "writeFile") return () => { throw new Error("Whole-file I/O forbidden"); };
          const value = Reflect.get(target, key); return typeof value === "function" ? value.bind(target) : value;
        } });
        const result = await createQpdfCommand().execute({ command: "qpdf", args, cwd: "/", env: { TMPDIR: "/scratch" }, fs: guarded, signal: new AbortController().signal,
          stdin: (async function* () {})(), stdout: { async write(bytes) { stdout.push(bytes.slice()); } }, stderr: { async write(bytes) { stderr.push(bytes.slice()); } } });
        results.push({ ...result, stdout: Buffer.concat(stdout).toString(), stderr: Buffer.concat(stderr).toString() });
        assert.deepEqual(await readFuseDirectory(fs, "/scratch"), []);
      } else results.push(await runQpdfCli(args, new Map([["in.pdf", input]])), runQpdfCliSync(args, new Map([["in.pdf", input]])));
      for (const result of results) {
        assert.equal(result.exitCode, warning && !warningExit0 ? 3 : 0, result.stderr);
        if (warning) { if (noWarn) assert.equal(result.stderr, ""); else assert.ok(result.stderr.startsWith("WARNING:")); assert.doesNotMatch(result.stdout, /no linearization errors|No syntax or stream encoding errors/); }
        else assert.equal(result.stderr, "");
        if (name === "file length") assert.ok(result.stdout.includes("is not linearized"));
        if (name === "malformed hints" && !noWarn) assert.equal(result.stderr, [
          "space before first xref item (/T) mismatch (computed = 1505; file = 1495",
          "end of first page section (/E) mismatch: /E = 420; computed = 772..774",
          "first page object offset mismatch",
          "object count mismatch for page 0: hint table = 0; computed = 3",
          "object count mismatch for page 1: hint table = 0; computed = 3",
          "object count mismatch for page 2: hint table = 0; computed = 3",
        ].map(message => `WARNING: in.pdf: ${message}\n`).join("") + "qpdf: operation succeeded with warnings\n");
        if (name === "wrong later-page shared object" && !noWarn) {
          assert.match(result.stderr, /page 1: shared object 41: in hint table but not computed list/);
          assert.match(result.stderr, /page 1: shared object 39: in computed list but not hint table/);
        }
        if (name === "missing later-page shared object" && !noWarn) assert.match(result.stderr, /page 1: shared object 40: in computed list but not hint table/);
        if (name === "attachment shared hints" && !noWarn) assert.equal(result.stderr, [
          "linearized file contains an uncompressed object after a compressed one in a cross-reference stream",
          "page 0 has shared identifier entries",
          "page 0: shared object 38: in hint table but not computed list",
        ].map(message => `WARNING: in.pdf: ${message}\n`).join("") + "qpdf: operation succeeded with warnings\n");
        if (flag === "--show-linearization") {
          assert.ok(result.stdout.startsWith("in.pdf: linearization data:\n"));
          assert.match(result.stdout, /Page Offsets Hint Table/);
          assert.match(result.stdout, /Shared Objects Hint Table/);
          assert.doesNotMatch(result.stdout, /no linearization errors/);
        }
      }
    }
  });
}
