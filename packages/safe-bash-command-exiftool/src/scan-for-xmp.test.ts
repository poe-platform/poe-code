import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/fs/memory";
import { readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createExiftoolCommand, evalSyncExiftool, type ExiftoolCommandOptions } from "./command.js";
import { createExiftoolArguments } from "./sdk.js";
import { Resources } from "./resources.js";
import { scanXmp } from "./xmp.js";

const recorded = JSON.parse(await readFile(new URL("./fixtures/scan-for-xmp.json", import.meta.url), "utf8"));
const signal = new AbortController().signal;

async function invoke(args: readonly string[], input: Uint8Array, options?: ExiftoolCommandOptions) {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/image.jpg", input);
  let stdout = "", stderr = "";
  try {
    const result = await createExiftoolCommand(options).execute({ command: "exiftool", args, fs, cwd: "/", env: {}, signal,
      stdin: (async function* () {})(),
      stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
    });
    return { ...result, stdout, stderr };
  } catch (error) {
    assert.equal(stdout, "");
    assert.equal(stderr, "");
    throw error;
  } finally {
    assert.deepEqual(await readFuseFile(fs, "/image.jpg"), input);
    assert.equal((await readFuseDirectory(fs, "/")).length, 1);
  }
}

test("appended XMP scanning matches recorded ExifTool output and leaves files unchanged", async () => {
  for (const row of recorded.cases) {
    const input = new Uint8Array(Buffer.from(row.inputHex, "hex"));
    assert.deepEqual(await invoke(row.args, input), row.expected, row.name);
    assert.equal(evalSyncExiftool(undefined, row.args, () => input), row.expected.stdout, row.name);
  }
});

test("SDK exposes the same optional XMP scan", async () => {
  const input = new Uint8Array(Buffer.from(recorded.cases[1].inputHex, "hex"));
  for (const scanForXMP of [false, true]) {
    const { args } = createExiftoolArguments({ files: ["image.jpg"], tags: ["Subject"], style: "values", scanForXMP }, { signal });
    assert.deepEqual(await invoke(args, input), { exitCode: 0, stdout: scanForXMP ? "Sky, Sea\n" : "", stderr: "" });
  }
});

test("XMP scan respects work, retained memory and output limits before publication", async () => {
  const row = recorded.cases[1];
  const input = new Uint8Array(Buffer.from(row.inputHex, "hex"));
  for (const limits of [{ maxWork: 1 }, { maxRetainedBytes: 1 }, { maxDecodedBytes: 1 }, { maxOutputBytes: 1 }]) {
    await assert.rejects(invoke(row.args, input, { limits }), /budget exceeded|output bytes exceeded/);
  }
});

const packet = '<?xpacket begin="\uFEFF" id="W5M0MpCehiHzreSzNTczkc9d"?>'
  + '<x:xmpmeta xmlns:x="adobe:ns:meta/"><r:RDF xmlns:r="http://www.w3.org/1999/02/22-rdf-syntax-ns#">'
  + '<r:Description xmlns:d="http://purl.org/dc/elements/1.1/"><d:subject><r:Bag><r:li>海 &amp; Sky</r:li></r:Bag></d:subject></r:Description>'
  + '</r:RDF></x:xmpmeta><?xpacket end="w"?>';

test("scan finds packet delimiters across blocks without decoding surrounding binary bytes", () => {
  const encoded = new TextEncoder().encode(packet);
  for (const offset of [4090, 8190 - encoded.length]) {
    const input = new Uint8Array(16384).fill(255);
    input.set(encoded, offset);
    const resources = new Resources({ signal, maxDecodedBytes: encoded.length * 2 + 1024 });
    assert.equal(scanXmp(input, [], resources).find(tag => tag.name === "Subject")?.value, "海 & Sky");
  }
});

test("missing, incomplete and malformed packets stay bounded and permit a later valid packet", () => {
  const resources = new Resources({ signal, maxWork: 16384, maxRetainedBytes: 0, maxDecodedBytes: 0 });
  assert.deepEqual(scanXmp(new Uint8Array(16384), [], resources), []);
  assert.equal(resources.usage.work, 16384);
  assert.throws(() => scanXmp(new Uint8Array(16385), [], new Resources({ signal, maxWork: 16384 })), /work budget exceeded/);
  const incomplete = new TextEncoder().encode(packet.slice(0, -2));
  assert.deepEqual(scanXmp(incomplete, [], new Resources({ signal, maxRetainedBytes: 0, maxDecodedBytes: 0 })), []);
  const malformed = '<?xpacket begin=""?><unclosed><?xpacket end="w"?>';
  assert.deepEqual(scanXmp(new TextEncoder().encode(malformed), [], new Resources({ signal })), []);
  const recovered = scanXmp(new TextEncoder().encode(malformed + packet), [], new Resources({ signal }));
  assert.equal(recovered.find(tag => tag.name === "Subject")?.value, "海 & Sky");
});

test("scan preserves ordinarily extracted XMP without duplicating it", () => {
  const input = new TextEncoder().encode(packet);
  const tags = scanXmp(input, [], new Resources({ signal }));
  assert.equal(scanXmp(input, tags, new Resources({ signal, maxWork: tags.length, maxRetainedBytes: 0 })), tags);
});

test("packet parsing enforces exact work, memory and decoded admission boundaries", () => {
  const input = new TextEncoder().encode(packet);
  const measured = new Resources({ signal });
  scanXmp(input, [], measured);
  for (const [kind, limit] of [["work", "maxWork"], ["retained", "maxRetainedBytes"], ["decoded", "maxDecodedBytes"]] as const) {
    assert.throws(() => scanXmp(input, [], new Resources({ signal, [limit]: measured.usage[kind] - 1 })), /budget exceeded/);
    assert.doesNotThrow(() => scanXmp(input, [], new Resources({ signal, [limit]: measured.usage[kind] })));
  }
});

test("incremental scanning observes cancellation before examining the next block", () => {
  const controller = new AbortController(), reason = new Error("stop XMP scan");
  const resources = new Resources({ signal: controller.signal });
  const admit = resources.admit.bind(resources);
  resources.admit = (kind, amount) => {
    if (resources.usage.work === 4096) controller.abort(reason);
    admit(kind, amount);
  };
  assert.throws(() => scanXmp(new Uint8Array(16384), [], resources), error => error === reason);
  assert.equal(resources.usage.work, 4096);
  assert.equal(resources.usage.retained, 0);
});
