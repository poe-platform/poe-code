import assert from "node:assert/strict";
import test from "node:test";
import { crc32 } from "node:zlib";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/fs/memory";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createExiftoolCommand, type ExiftoolCommandOptions } from "./command.js";
import { inspectContainerOrWebp } from "./containers.js";
import { Resources } from "./resources.js";
import { createExiftoolArguments } from "./sdk.js";

const signal = new AbortController().signal;
const names = ["ScaleCrop", "LinksUpToDate", "SharedDoc", "HyperlinksChanged"];

// Stored ZIP with valid CRCs, constructed in memory. ExifTool 13.59 OOXML.pm
// applies Yes/No PrintConv to these four extended properties, not arbitrary text.
function document(value: string, member = "docProps/app.xml"): Uint8Array {
  const name = Buffer.from(member);
  const data = Buffer.from('<Properties xmlns="http://schemas.openxmlformats.org/officeDocument/2006/extended-properties">'
    + names.map(name => `<${name}>${value}</${name}>`).join("") + '<title>Plain &amp; title</title></Properties>');
  const local = Buffer.alloc(30), central = Buffer.alloc(46), end = Buffer.alloc(22);
  local.writeUInt32LE(0x04034b50);
  local.writeUInt16LE(20, 4);
  local.writeUInt32LE(crc32(data), 14);
  local.writeUInt32LE(data.length, 18);
  local.writeUInt32LE(data.length, 22);
  local.writeUInt16LE(name.length, 26);
  central.writeUInt32LE(0x02014b50);
  central.writeUInt16LE(20, 4);
  central.set(local.subarray(4, 28), 6);
  end.writeUInt32LE(0x06054b50);
  end.writeUInt16LE(1, 8);
  end.writeUInt16LE(1, 10);
  end.writeUInt32LE(central.length + name.length, 12);
  end.writeUInt32LE(local.length + name.length + data.length, 16);
  return new Uint8Array(Buffer.concat([local, name, data, central, name, end]));
}

async function invoke(input: Uint8Array, args: string[], options?: ExiftoolCommandOptions, executionSignal = signal) {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/a.docx", input);
  let stdout = "", stderr = "";
  const result = await createExiftoolCommand(options).execute({ command: "exiftool", args, fs, cwd: "/", env: {}, signal: executionSignal,
    stdin: (async function* () {})(),
    stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
  });
  assert.equal(result.exitCode, 0, stderr);
  assert.equal(stderr, "");
  assert.deepEqual(await readFuseFile(fs, "/a.docx"), input);
  return stdout;
}

for (const [raw, display] of [["true", "Yes"], ["false", "No"]] as const) {
  test(`Office ${raw} displays as ${display}, preserving raw selectors and Title`, async () => {
    const input = document(raw);
    const tags = names.map(name => "-" + name);
    assert.equal(await invoke(input, ["-s3", ...tags, "-Title", "a.docx"]), (display + "\n").repeat(4) + "Plain & title\n");
    assert.equal(await invoke(input, ["-n", "-s3", ...tags, "-Title", "a.docx"]), (raw + "\n").repeat(4) + "Plain & title\n");
    assert.equal(await invoke(input, ["-s3", ...tags.map(tag => tag + "#"), "-Title", "a.docx"]), (raw + "\n").repeat(4) + "Plain & title\n");
    // A raw selector affects only that tag, even beside converted properties.
    assert.equal(await invoke(input, ["-s3", "-ScaleCrop#", "-SharedDoc", "a.docx"]), `${raw}\n${display}\n`);
    for (const numeric of [false, true]) {
      const args = createExiftoolArguments({ files: ["a.docx"], tags: [...names, "Title"], numeric, format: "json" }, { signal });
      assert.deepEqual(JSON.parse(await invoke(input, [...args.args])), [{ SourceFile: "a.docx",
        ...Object.fromEntries(names.map(name => [name, numeric ? raw === "true" : display])), Title: "Plain & title" }]);
    }
  });
}

test("Office conversion retains stored bytes and does not convert other XML containers", () => {
  for (const member of ["docProps/app.xml", "meta.xml", "book.opf"]) {
    const tags = inspectContainerOrWebp(document("true", member), "DOCX", new Resources({ signal }))!.tags;
    for (const name of names) {
      const tag = tags.find(tag => tag.name === name)!;
      assert.equal(tag.value, "true");
      assert.equal(new TextDecoder().decode(tag.raw), "true");
      assert.equal(tag.printValue, member === "docProps/app.xml" ? "Yes" : undefined);
    }
    assert.equal(tags.find(tag => tag.name === "Title")?.printValue, undefined);
  }
});

test("Office boolean extraction and escaped rendering preserve finite budgets and cancellation", async () => {
  const input = document("true");
  const args = ["-j", "-E", ...names.map(name => "-" + name), "-Title", "a.docx"];
  assert.match(await invoke(input, args, { limits: {
    maxWork: 65536, maxDecodedBytes: 8192, maxRetainedBytes: 131072, maxOutputBytes: 8192,
  } }), /Yes/);
  for (const limits of [{ maxWork: 1 }, { maxDecodedBytes: 1 }, { maxRetainedBytes: 1 }, { maxOutputBytes: 1 }]) {
    await assert.rejects(invoke(input, args, { limits }), /exceeded/);
  }
  const resources = new Resources({ signal });
  inspectContainerOrWebp(input, "DOCX", resources);
  for (const [kind, limit] of [["work", "maxWork"], ["decoded", "maxDecodedBytes"], ["retained", "maxRetainedBytes"]] as const) {
    assert.throws(() => inspectContainerOrWebp(input, "DOCX", new Resources({ signal, [limit]: resources.usage[kind] - 1 })), /exceeded/);
  }
  const reason = new Error("cancel Office booleans");
  await assert.rejects(invoke(input, args, undefined, AbortSignal.abort(reason)), error => error === reason);
});
