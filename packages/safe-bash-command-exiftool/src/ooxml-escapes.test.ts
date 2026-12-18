import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/fs/memory";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createExiftoolCommand, type ExiftoolCommandOptions } from "./command.js";
import { inspectContainerOrWebp } from "./containers.js";
import { Resources, ResourceLimitError } from "./resources.js";
import { zip } from "../tests/zip.js";

// Stored ZIP, built in memory independently of the metadata reader.
function office(text: string, name = "docProps/core.xml"): Uint8Array {
  const filename = Buffer.from(name), data = Buffer.from(text);
  const local = Buffer.alloc(30), central = Buffer.alloc(46), end = Buffer.alloc(22);
  local.writeUInt32LE(0x04034b50);
  local.writeUInt16LE(20, 4);
  local.writeUInt32LE(data.length, 18);
  local.writeUInt32LE(data.length, 22);
  local.writeUInt16LE(filename.length, 26);
  central.writeUInt32LE(0x02014b50);
  central.writeUInt16LE(20, 4);
  central.set(local.subarray(4, 28), 6);
  end.writeUInt32LE(0x06054b50);
  end.writeUInt16LE(1, 8);
  end.writeUInt16LE(1, 10);
  end.writeUInt32LE(central.length + filename.length, 12);
  end.writeUInt32LE(local.length + filename.length + data.length, 16);
  return new Uint8Array(Buffer.concat([local, filename, data, central, filename, end]));
}

const signal = new AbortController().signal;

// ExifTool 13.59 OOXML.pm FoundTag: decode each _xHHHH_ once, after XML entities.
test("Office scalar escapes decode once and preserve XML entities and malformed escapes", () => {
  const bytes = office("<properties><title>_x0041_</title><description>_x000A_A_x000a__x005F_x0041_ &amp; &lt; &#95;x0042_ _xD83D__xDE00_ _x12G4_ _x004_ _X0041_</description></properties>");
  const tags = inspectContainerOrWebp(bytes, "DOCX", new Resources({ signal }))!.tags;
  assert.equal(tags.find(tag => tag.name === "Title")?.value, "A");
  const description = tags.find(tag => tag.name === "Description")!;
  assert.equal(description.value, "\nA\n_x0041_ & < B 😀 _x12G4_ _x004_ _X0041_");
  assert.equal(new TextDecoder().decode(description.raw), description.value);
});

test("Office vector items decode before joining without re-decoding escaped underscores", () => {
  const bytes = office("<Properties><TitlesOfParts><vector><lpstr>_x0041_</lpstr><lpstr>_x005f_x0042_</lpstr></vector></TitlesOfParts></Properties>", "docProps/app.xml");
  const tag = inspectContainerOrWebp(bytes, "XLSX", new Resources({ signal }))!.tags.find(tag => tag.name === "TitlesOfParts")!;
  assert.deepEqual(tag.listValues, ["A", "_x0042_"]);
  assert.equal(tag.value, "A, _x0042_");
});

test("ODF and EPUB metadata keep literal OOXML-like text", () => {
  for (const name of ["meta.xml", "book.opf"]) {
    const bytes = zip([{ name, text: "<properties><title>_x0041_ &amp; B</title></properties>", stored: true },
      ...(name === "book.opf" ? [{ name: "META-INF/container.xml", stored: true,
        text: '<container xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><rootfiles><rootfile full-path="book.opf"/></rootfiles></container>' }] : []),
    ]);
    assert.equal(inspectContainerOrWebp(bytes, "ZIP", new Resources({ signal }))!.tags.find(tag => tag.name === "Title")?.value, "_x0041_ & B");
  }
});

const rendered = office("<properties><title>_x0041__x000A__x005F_x0042_ &amp; _x0001_</title></properties>");
async function invoke(args: string[], options?: ExiftoolCommandOptions, commandSignal = signal) {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/a.docx", rendered);
  let stdout = "", stderr = "";
  const result = await createExiftoolCommand(options).execute({ command: "exiftool", args: [...args, "a.docx"], fs, cwd: "/", env: {}, signal: commandSignal,
    stdin: (async function* () {})(),
    stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
  });
  assert.equal(result.exitCode, 0, stderr);
  assert.equal(stderr, "");
  assert.deepEqual(await readFuseFile(fs, "/a.docx"), rendered);
  return stdout;
}

test("decoded Office text uses existing JSON and text rendering", async () => {
  assert.equal(await invoke(["-j", "-Title"]), '[{\n  "SourceFile": "a.docx",\n  "Title": "A\\n_x0042_ & \\u0001"\n}]\n');
  assert.equal(await invoke(["-s3", "-Title"]), "A._x0042_ & .\n");
});

test("Office escape decoding preserves finite budgets and cancellation", async () => {
  assert.match(await invoke(["-j", "-Title"], { limits: {
    maxWork: 65536, maxDecodedBytes: 4096, maxRetainedBytes: 65536, maxOutputBytes: 4096,
  } }), /\\u0001/);
  for (const limits of [{ maxWork: 1 }, { maxDecodedBytes: 1 }, { maxRetainedBytes: 1 }, { maxOutputBytes: 1 }]) {
    await assert.rejects(invoke(["-j", "-Title"], { limits }), /exceeded/);
  }
  const reason = new Error("cancel Office escapes");
  await assert.rejects(invoke(["-j", "-Title"], undefined, AbortSignal.abort(reason)), error => error === reason);
});

test("Office escape decoding propagates cancellation at character admission", t => {
  const text = "_x0041__x000A__x005F_x0042_";
  const bytes = office(`<properties><title>${text}</title></properties>`);
  const controller = new AbortController(), reason = new Error("cancel escape decoding");
  const resources = new Resources({ signal: controller.signal });
  const admit = resources.admit.bind(resources);
  t.mock.method(resources, "admit", (kind: keyof Resources["usage"], amount: number) => {
    if (kind === "work" && amount === text.length * 6) controller.abort(reason);
    admit(kind, amount);
  });
  assert.throws(() => inspectContainerOrWebp(bytes, "DOCX", resources), error => error === reason);
});

test("Office escape allocations and scans are charged before admission", () => {
  const resources = new Resources({ signal });
  inspectContainerOrWebp(rendered, "DOCX", resources);
  for (const [kind, limit] of [["decoded", "maxDecodedBytes"], ["retained", "maxRetainedBytes"], ["work", "maxWork"]] as const) {
    const bounded = new Resources({ signal, [limit]: resources.usage[kind] - 1 });
    assert.throws(() => inspectContainerOrWebp(rendered, "DOCX", bounded), ResourceLimitError);
    assert.ok(bounded.usage[kind] < resources.usage[kind]);
  }
});
