import assert from "node:assert/strict";
import { test } from "node:test";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/fs/memory";
import { createCommandArguments, type CommandArguments, type CommandContext } from "safe-bash-contracts/command";
import { createExiftoolCommand, evalSyncExiftool } from "./command.js";
import { createExiftoolArguments } from "./sdk.js";
import { inspectPng } from "./png.js";
import { parseArguments } from "./arguments.js";
import { renderPresentation, xmlHeader } from "./presentation.js";
import { Resources, exiftoolLimits, type ResourceLimits } from "./resources.js";
import { fixture } from "../tests/fixtures.js";

const signal = new AbortController().signal;
const title = "A &<>\"'  ";
const escaped = "A &amp;&lt;&gt;&quot;&apos;  ";
const tag = inspectPng(fixture(title), { signal }).tags.find(tag => tag.name === "Title")!;

async function invoke(carrier: CommandArguments, limits: Partial<ResourceLimits> = {}) {
  const fs = createMemoryFuseFileSystem();
  const bytes = fixture(title);
  await writeFuseFile(fs, "/image.png", bytes);
  let stdout = "", stderr = "";
  const context: CommandContext = {
    command: "exiftool", args: carrier.args, argumentValues: carrier, signal, fs, cwd: "/", env: {},
    stdin: (async function* () { yield bytes; })(),
    stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
  };
  const result = await createExiftoolCommand({ limits }).execute(context);
  assert.deepEqual(await readFuseFile(fs, "/image.png"), bytes);
  return { ...result, stdout, stderr };
}

test("XML preserves stored spaces and escapes syntax through file, stdin and SDK routes", async () => {
  for (const carrier of [
    createCommandArguments(["-X", "-Title", "image.png"]),
    createCommandArguments(["-X", "-Title", "-"]),
    createExiftoolArguments({ files: ["image.png"], tags: ["Title"], format: "xml" }, { signal }),
  ]) {
    const result = await invoke(carrier);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stderr, "");
    assert.ok(result.stdout.includes("<PNG:Title>" + escaped + "</PNG:Title>"), result.stdout);
  }
  const args = ["-X", "-Title", "image.png"];
  assert.equal(evalSyncExiftool(undefined, args, () => fixture(title)), (await invoke(createCommandArguments(args))).stdout);
  assert.deepEqual(await invoke(createCommandArguments(["-s3", "-Title", "image.png"])),
    { exitCode: 0, stdout: title.trimEnd() + "\n", stderr: "" });
});

test("XML whitespace follows XML 1.0 Char production, independently of plain text", () => {
  // XML 1.0 section 2.2 allows TAB, LF, CR and DEL; other C0 controls are illegal.
  const value = "\t\n\r\x7f &  ";
  const resources = new Resources({ signal });
  const result = renderPresentation("image.png", [{ ...tag, value }], parseArguments(["-X", "image.png"], exiftoolLimits), resources);
  assert.ok(typeof result === "string");
  assert.ok(result.includes("<PNG:Title>\t\n\r\x7f &amp;  </PNG:Title>"));
  const cleaned = renderPresentation("a&'  ", [{ ...tag, value: "\0\x08\x0b\x0c\x1f\ud800\ufffe😀" }],
    parseArguments(["-X", "image.png"], exiftoolLimits), new Resources({ signal }));
  assert.ok(typeof cleaned === "string");
  assert.ok(cleaned.includes("rdf:about='a&amp;&apos;  '"));
  assert.ok(cleaned.includes("<PNG:Title>.....\uFFFD\uFFFD😀</PNG:Title>"));
});

test("XML charges escaped output cumulatively before joining descriptions", () => {
  const invocation = parseArguments(["-X", "image.png"], exiftoolLimits);
  const tags = [{ ...tag, value: title }];
  const baseline = new Resources({ signal });
  const rendered = renderPresentation("image.png", tags, invocation, baseline);
  assert.ok(typeof rendered === "string");
  const output = rendered.length * 3;
  assert.equal(baseline.usage.output, output);
  const resources = new Resources({ signal, maxOutputBytes: output * 2 - 1 });
  assert.equal(renderPresentation("image.png", tags, invocation, resources), rendered);
  assert.throws(() => renderPresentation("image.png", tags, invocation, resources), /output budget exceeded/);
  assert.throws(() => renderPresentation("image.png", tags, invocation,
    new Resources({ signal, maxRetainedBytes: baseline.usage.retained - 1 })), /retained budget exceeded/);
});

test("XML command includes envelope and all files in the escaped output limit", async () => {
  const carrier = createCommandArguments(["-X", "-Title", "image.png", "image.png"]);
  const expected = await invoke(carrier);
  const limit = expected.stdout.length * 3;
  assert.ok(expected.stdout.startsWith(xmlHeader));
  assert.deepEqual(await invoke(carrier, { maxOutputBytes: limit }), expected);
  await assert.rejects(invoke(carrier, { maxOutputBytes: limit - 1 }), /output budget exceeded/);
});
