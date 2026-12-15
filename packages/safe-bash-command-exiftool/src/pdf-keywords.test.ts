import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { appendIncrementalRevision, cosString, decodePdfString, dictGet, dictSet, parseCosDocument, serializeCosNodeBytes } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/fs/memory";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createExiftoolArguments, createExiftoolCommand, evalSyncExiftool } from "./index.js";
import cases from "./pdf-keywords-cases.json" with { type: "json" };

// Recorded with ExifTool 12.76, reading PDF:Keywords with NoPDFList to inspect
// the stored Info string. The fixture has one page, Unicode keywords and custom Info.
const input: Uint8Array = new Uint8Array(await readFile(new URL("./fixtures/pdf-keywords.pdf", import.meta.url)));

function checkEdited(output: Uint8Array, keywords: string | null, title = "Baseline", original = input) {
  const before = parseCosDocument(original);
  const after = parseCosDocument(output, { recovery: "strict" });
  const info = after.resolveDict(after.infoRef)!;
  for (const [name, expected] of [["Keywords", keywords], ["Title", title]] as const) {
    const actual = dictGet(info, name);
    assert.equal(actual?.kind === "string" ? decodePdfString(actual) : null, expected, name);
  }
  for (const { key, value } of before.resolveDict(before.infoRef)!.entries) {
    if (key.decoded === "Keywords" || key.decoded === "Title") continue;
    assert.deepEqual(serializeCosNodeBytes(dictGet(info, key.decoded)!), serializeCosNodeBytes(value), key.decoded);
  }
  // Incremental edits must preserve the page geometry, content and all old objects.
  assert.deepEqual(output.subarray(0, original.length), original);
  assert.deepEqual(serializeCosNodeBytes(after.rootRef), serializeCosNodeBytes(before.rootRef));
  for (const [number, object] of before.objects) {
    assert.deepEqual(serializeCosNodeBytes(after.objects.get(number)!.value), serializeCosNodeBytes(object.value));
  }
}

for (const { args, keywords, title, stored } of cases) {
  test(`PDF Keywords list edits: ${stored ?? "fixture"}: ${args.join(" ")}`, () => {
    let original = input;
    if (stored !== null) {
      const document = parseCosDocument(input);
      const info = document.resolveDict(document.infoRef)!;
      dictSet(info, "Keywords", cosString(Buffer.concat([Buffer.from([0xfe, 0xff]), Buffer.from(stored, "utf16le").swap16()])));
      document.infoRef = document.allocateObject(info);
      original = appendIncrementalRevision(input, document, [document.objects.get(document.infoRef.objectNumber)!]);
    }
    let output = original;
    const result = evalSyncExiftool(undefined, ["-overwrite_original", ...args, "input.pdf"],
      path => path.endsWith("input.pdf") ? original : undefined,
      (path, bytes) => { assert.equal(path, "input.pdf"); output = bytes; return true; });
    assert.ok(result, "edit must succeed");
    checkEdited(output, keywords, title, original);
  });
}

for (const route of ["cli", "sdk"]) {
  test(`PDF Keywords public ${route} edits remove members and accumulate assignments`, async () => {
    const fs = createMemoryFuseFileSystem();
    await writeFuseFile(fs, "/input.pdf", input);
    const typed = createExiftoolArguments({ files: ["input.pdf"], overwrite: "replace", assignments: [
      { name: "Keywords", operation: "remove", value: "東京" },
      { name: "Keywords", operation: "set", value: "gamma" },
      { name: "Keywords", operation: "set", value: "Δοκιμή" },
    ] }, { signal: new AbortController().signal });
    let stderr = "";
    const result = await createExiftoolCommand().execute({ command: "exiftool",
      args: route === "sdk" ? typed.args : ["-overwrite_original", "-Keywords-=東京", "-Keywords=gamma", "-Keywords=Δοκιμή", "input.pdf"],
      ...(route === "sdk" ? { argumentValues: typed } : {}),
      fs, cwd: "/", env: {}, signal: new AbortController().signal,
      stdin: (async function* () {})(), stdout: { async write() {} },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
    });
    assert.equal(result.exitCode, 0, stderr);
    checkEdited(await readFuseFile(fs, "/input.pdf"), "alpha, beta, gamma, Δοκιμή");
    await assert.rejects(readFuseFile(fs, "/input.pdf_original"));
  });
}
