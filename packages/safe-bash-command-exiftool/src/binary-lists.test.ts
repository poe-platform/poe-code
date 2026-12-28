import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/fs/memory";
import { readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createCommandArguments } from "safe-bash-contracts/command";
import { createExiftoolCommand, evalSyncExiftool, type ExiftoolCommandOptions } from "./command.js";
import { createExiftoolArguments } from "./sdk.js";
import { fixture, jpegFrameScan } from "../tests/fixtures.js";
import { pngChunk } from "./png.js";

const signal = new AbortController().signal;
const xml = '<x:xmpmeta xmlns:x="adobe:ns:meta/"><rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#" xmlns:dc="http://purl.org/dc/elements/1.1/"><rdf:Description><dc:subject><rdf:Bag><rdf:li>alpha,beta</rdf:li><rdf:li>A &amp; B</rdf:li><rdf:li>Ω</rdf:li></rdf:Bag></dc:subject><dc:creator><rdf:Seq><rdf:li>Alice</rdf:li><rdf:li>Bob</rdf:li></rdf:Seq></dc:creator></rdf:Description></rdf:RDF></x:xmpmeta>';
const xmp = new TextEncoder().encode(xml);
const app1 = new TextEncoder().encode("http://ns.adobe.com/xap/1.0/\0" + xml);
const jpeg = new Uint8Array([255, 216, 255, 225, (app1.length + 2) >> 8, (app1.length + 2) & 255, ...app1, ...jpegFrameScan]);
const base = fixture("scalar, title");
const png = new Uint8Array([...base.subarray(0, 33), ...pngChunk("iTXt", new TextEncoder().encode("XML:com.adobe.xmp\0\0\0\0\0" + xml)), ...base.subarray(33)]);

async function invoke(file: string, bytes: Uint8Array, argv: ReturnType<typeof createCommandArguments>, options?: ExiftoolCommandOptions, executionSignal = signal) {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/" + file, bytes);
  const stdout: Uint8Array[] = [], stderr: Uint8Array[] = [];
  try {
    const result = await createExiftoolCommand(options).execute({
      command: "exiftool", args: argv.args, argumentValues: argv, fs, cwd: "/", env: {}, signal: executionSignal,
      stdin: (async function* () {})(),
      stdout: { async write(chunk) { stdout.push(new Uint8Array(chunk)); } },
      stderr: { async write(chunk) { stderr.push(new Uint8Array(chunk)); } },
    });
    assert.equal(result.exitCode, 0, Buffer.concat(stderr).toString());
    assert.equal(Buffer.concat(stderr).length, 0);
    return Buffer.concat(stdout);
  } finally {
    assert.deepEqual(await readFuseFile(fs, "/" + file), bytes);
    assert.equal((await readFuseDirectory(fs, "/")).length, 1);
  }
}

// ExifTool 13.59: binary lists use newlines without a final terminator;
// -sep overrides this separator, but API ListJoin only affects PrintConv.
for (const [file, bytes] of [["data.xmp", xmp], ["data.jpg", jpeg], ["data.png", png]] as const) {
  for (const [tag, members] of [["Subject", ["alpha,beta", "A & B", "Ω"]], ["Creator", ["Alice", "Bob"]]] as const) {
    for (const route of ["CLI", "SDK"] as const) {
      test(`${route} binary ${file} ${tag} preserves list members and separator controls`, async () => {
        for (const [flags, options, expected] of [
          [[], {}, members.join("\n")],
          [["-api", "ListJoin= / "], { api: ["ListJoin= / "] }, members.join("\n")],
          [["-sep", " / "], { separator: " / " }, members.join(" / ")],
          [["-sep", ""], { separator: "" }, members.join("")],
          [["-listItem", "0"], { listItem: 0 }, members[0]],
          [["-listItem", "-1"], { listItem: -1 }, members.at(-1)!],
        ] as const) {
          const argv = route === "CLI" ? createCommandArguments(["-b", "-" + tag, ...flags, file])
            : createExiftoolArguments({ files: [file], tags: [tag], format: "binary", ...options }, { signal });
          assert.deepEqual(await invoke(file, bytes, argv), Buffer.from(expected), flags.join(" "));
        }
      });
    }
  }
}

test("binary scalar and embedded XMP payloads remain byte-exact", async () => {
  for (const [file, bytes, tag, expected] of [
    ["data.png", png, "Title", Buffer.from("scalar, title")],
    ["data.jpg", jpeg, "XMP", Buffer.from(xmp)],
  ] as const) {
    assert.deepEqual(await invoke(file, bytes, createCommandArguments(["-b", "-" + tag, file])), expected);
  }
});

test("binary list output preserves budgets, cancellation and synchronous refusal", async () => {
  const argv = createCommandArguments(["-b", "-Subject", "data.xmp"]);
  for (const limits of [{ maxWork: 1 }, { maxDecodedBytes: 1 }, { maxRetainedBytes: 1 }, { maxOutputBytes: 1 }]) {
    await assert.rejects(invoke("data.xmp", xmp, argv, { limits }), /exceeded/);
  }
  await assert.rejects(invoke("data.xmp", xmp, argv, undefined, AbortSignal.abort(new Error("stop binary list"))), /stop binary list/);
  assert.equal(evalSyncExiftool(undefined, argv.args, () => xmp), undefined);
});
