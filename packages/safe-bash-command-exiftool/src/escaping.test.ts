import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/fs/memory";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createExiftoolCommand, evalSyncExiftool } from "./command.js";
import { createExiftoolArguments } from "./sdk.js";
import { parseArguments } from "./arguments.js";
import { escapeValue, unescapeValue } from "./escaping.js";
import { editPng } from "./png.js";
import { Resources, exiftoolLimits } from "./resources.js";
import { fixture } from "../tests/fixtures.js";

const signal = new AbortController().signal;
async function invoke(args: readonly string[], bytes: Uint8Array) {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/a.png", bytes);
  let stdout = "", stderr = "";
  const result = await createExiftoolCommand().execute({ command: "exiftool", args: [...args, "a.png"], fs, cwd: "/", env: {}, signal,
    stdin: (async function* () {})(), stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
  });
  assert.equal(stderr, "");
  assert.equal(result.exitCode, 0);
  return { stdout, bytes: await readFuseFile(fs, "/a.png") };
}

// ExifTool 13.59 CLI escaping contract, HTML.pm's HTML 4 entities, and
// exiftool's escC table. Fixtures are metadata-only, constructed in memory.
for (const [flags, value, expected] of [
  [["-E"], "A&B<C>'\"", "A&amp;B&lt;C&gt;&#39;&quot;"],
  [["-ex"], "A&B<C>'\"", "A&amp;B&lt;C&gt;&#39;&quot;"],
  [["-E"], "\u0080", "&#x80;"],
  [["-ex"], "\u0080", "\u0080"],
  [["-ec"], "A&B<C>", "A&B<C>"],
  [["-ec"], "a\n\t\r\\\u0001\u007f  ", "a\\n\\t\\r\\\\\\x01\\x7f  "],
  [["-E", "-ec"], "A&\n", "A&amp;\\n"],
] as const) {
  test(flags.join(" ") + " escapes " + JSON.stringify(value), async () => {
    const bytes = editPng(fixture(), [{ name: "Title", operation: "set", value }], new Resources({ signal }));
    const result = await invoke([...flags, "-s3", "-Title"], bytes);
    assert.equal(result.stdout, expected + "\n");
    assert.deepEqual(result.bytes, bytes);
    assert.equal(evalSyncExiftool(undefined, [...flags, "-s3", "-Title", "a.png"], () => bytes), expected + "\n");
  });
}

test("escape aliases and SDK match CLI admission without treating -e as -E", () => {
  for (const [short, long] of [["-E", "-escapeHTML"], ["-ex", "-escapeXML"], ["-ec", "-escapeC"]]) {
    assert.deepEqual(parseArguments([long!.toUpperCase(), "a.png"], exiftoolLimits), parseArguments([short!, "a.png"], exiftoolLimits));
  }
  assert.throws(() => parseArguments(["-e", "a.png"], exiftoolLimits), /not yet supported/);
});

test("CSV ignores explicit escaping; JSON and XML escape exactly once", async () => {
  const bytes = fixture("A&B<C>\n\\");
  for (const flag of ["-E", "-ex", "-ec"]) {
    assert.equal((await invoke([flag, "-csv", "-Title"], bytes)).stdout, 'SourceFile,Title\na.png,"A&B<C>\n\\"\n');
  }
  assert.equal(JSON.parse((await invoke(["-ec", "-j", "-Title"], bytes)).stdout)[0].Title, "A&B<C>\n\\");
  assert.equal(JSON.parse((await invoke(["-E", "-j", "-Title"], bytes)).stdout)[0].Title, "A&amp;B&lt;C&gt;\n\\");
  assert.match((await invoke(["-ex", "-X", "-Title"], bytes)).stdout, /<PNG:Title>A&amp;B&lt;C&gt;\n\\<\/PNG:Title>/);
});

test("SDK exposes escaping and escaped assignments are decoded before writing", async () => {
  for (const [escape, encoded, expected] of [["html", "A&amp;&eacute;&#x80;", "A&é\u0080"], ["xml", "A&amp;&#233;", "A&é"], ["c", "a\\n\\\\\\x01", "a\n\\\u0001"]] as const) {
    const carrier = createExiftoolArguments({ files: ["a.png"], escape, assignments: [{ name: "Title", operation: "set", value: encoded }], overwrite: "replace" }, { signal });
    const result = await invoke(carrier.args.slice(0, -2), fixture());
    const read = await invoke(["-j", "-Title"], result.bytes);
    assert.equal(JSON.parse(read.stdout)[0].Title, expected);
  }
});

for (const kind of ["html", "xml", "c"] as const) {
  test(kind + " escaping reserves expanded bytes and propagates cancellation", () => {
    const resources = new Resources({ signal });
    escapeValue("&\n", kind, resources);
    for (const [key, usage] of [["maxWork", "work"], ["maxDecodedBytes", "decoded"], ["maxRetainedBytes", "retained"], ["maxOutputBytes", "output"]] as const) {
      assert.throws(() => escapeValue("&\n", kind, new Resources({ signal, [key]: resources.usage[usage] - 1 })), /budget exceeded/);
      assert.doesNotThrow(() => escapeValue("&\n", kind, new Resources({ signal, [key]: resources.usage[usage] })));
    }
    const controller = new AbortController(), reason = new Error("cancel escaping");
    const cancelled = new Resources({ signal: controller.signal });
    controller.abort(reason);
    assert.throws(() => escapeValue("&", kind, cancelled), error => error === reason);
    assert.throws(() => unescapeValue("&amp;", kind, cancelled), error => error === reason);
  });
}

test("HTML names, numeric fallback and malformed write escapes", () => {
  const resources = new Resources({ signal });
  assert.equal(escapeValue("é©😀\u0080", "html", resources), "&eacute;&copy;&#x1f600;&#x80;");
  assert.equal(unescapeValue("&unknown;&amp;amp;&&#x1f600;&#99999999;", "html", resources), "&unknown;&amp;&😀&#99999999;");
  assert.equal(unescapeValue("&eacute;&apos;&#233;", "xml", resources), "&eacute;'é");
  assert.equal(unescapeValue("\\q\\xzz\\", "c", resources), "qxzz\\");
});
