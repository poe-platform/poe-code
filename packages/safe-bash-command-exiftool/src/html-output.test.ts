import assert from "node:assert/strict";
import { test } from "node:test";
import { readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/fs/memory";
import { createCommandArguments } from "safe-bash-contracts/command";
import { parseArguments } from "./arguments.js";
import { createExiftoolCommand, evalSyncExiftool, type ExiftoolCommandOptions } from "./command.js";
import { renderPresentation } from "./presentation.js";
import { Resources, exiftoolLimits } from "./resources.js";
import { createExiftoolArguments } from "./sdk.js";
import { fixture } from "../tests/fixtures.js";

const signal = new AbortController().signal;
async function invoke(args: readonly string[], fs: ReturnType<typeof createMemoryFuseFileSystem>, options?: ExiftoolCommandOptions, executionSignal = signal) {
  const carrier = createCommandArguments(args);
  const stdout: Uint8Array[] = [], stderr: Uint8Array[] = [];
  const cleanups: (() => void | Promise<void>)[] = [];
  try {
    const result = await createExiftoolCommand(options).execute({
      command: "exiftool", args: carrier.args, argumentValues: carrier, fs, signal: executionSignal, cwd: "/", env: {},
      stdin: (async function* () {})(),
      stdout: { async write(bytes) { stdout.push(new Uint8Array(bytes)); } },
      stderr: { async write(bytes) { stderr.push(new Uint8Array(bytes)); } },
      registerCleanup(cleanup) { cleanups.push(cleanup); },
    });
    return { ...result, stdout: Buffer.concat(stdout).toString(), stderr: Buffer.concat(stderr).toString() };
  } finally { for (const cleanup of cleanups) await cleanup(); }
}

// ExifTool 13.59 (2200871d9cef): HTML output is a bare table, with -E value escaping.
for (const [value, encoded] of [["Hello", "Hello"], ["A&B<C>", "A&amp;B&lt;C&gt;"]]) {
  test("HTML table output: " + value, async () => {
    const fs = createMemoryFuseFileSystem();
    const input = fixture(value!);
    await writeFuseFile(fs, "/a.png", input);
    for (const flags of [["-h"], ["-h", "-E"]]) assert.deepEqual(await invoke([...flags, "-Title", "a.png"], fs), {
      exitCode: 0, stdout: "<table>\n<tr><td>Title</td><td>" + encoded + "</td></tr>\n</table>\n", stderr: "",
    });
    assert.deepEqual(await readFuseFile(fs, "/a.png"), input);
    assert.equal((await readFuseDirectory(fs, "/")).length, 1);
  });
}

test("HTML alias, SDK and synchronous extraction share the table renderer", async () => {
  const fs = createMemoryFuseFileSystem(), input = fixture("Hello");
  await writeFuseFile(fs, "/a.png", input);
  const expected = "<table>\n<tr><td>Title</td><td>Hello</td></tr>\n</table>\n";
  assert.deepEqual(await invoke(["-htmlFormat", "-Title", "a.png"], fs), { exitCode: 0, stdout: expected, stderr: "" });
  const sdk = createExiftoolArguments({ files: ["a.png"], format: "html", tags: ["Title"] }, { signal });
  assert.equal((await invoke(sdk.args, fs)).stdout, expected);
  assert.equal(evalSyncExiftool(input, ["-h", "-Title", "-"]), expected);
  assert.deepEqual(await invoke(["-s3", "-Title", "a.png"], fs), { exitCode: 0, stdout: "Hello\n", stderr: "" });
});

test("HTML keeps admitted descriptions, short styles, groups, duplicates and missing tags", async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/a.png", fixture("first", "second"));
  for (const [flags, row] of [
    [[], "<td>Image Width</td><td>1</td>"],
    [["-s"], "<td>ImageWidth</td><td>1</td>"],
    [["-S"], "<td>1</td>"],
    [["-s3"], "<td>1</td>"],
    [["-D"], "<td>-</td><td>Image Width</td><td>1</td>"],
    [["-G1"], "<td>PNG</td><td>Image Width</td><td>1</td>"],
  ] as const) {
    assert.equal((await invoke(["-h", ...flags, "-ImageWidth", "a.png"], fs)).stdout, "<table>\n<tr>" + row + "</tr>\n</table>\n");
  }
  assert.equal((await invoke(["-h", "-a", "-Title", "a.png"], fs)).stdout,
    "<table>\n<tr><td>Title</td><td>first</td></tr>\n<tr><td>Title</td><td>second</td></tr>\n</table>\n");
  assert.equal((await invoke(["-h", "-f", "-MissingTag", "a.png"], fs)).stdout,
    "<table>\n<tr><td>Missing Tag</td><td>-</td></tr>\n</table>\n");
  assert.equal((await invoke(["-h", "-Title", "-x", "Title", "a.png"], fs)).stdout, "<table>\n</table>\n");
  for (const extra of [["-j"], ["-csv"], ["-b"], ["-X"], ["-T"], ["-args"], ["-p", "$Title"], ["-Title=new"]]) {
    assert.throws(() => parseArguments(["-h", ...extra, "a.png"], exiftoolLimits), /Conflicting|require extraction/);
  }
});

test("HTML escaping charges cumulative scan and expanded storage/output limits", () => {
  const invocation = parseArguments(["-h", "-Title", "a.png"], exiftoolLimits);
  const tags = [{ name: "Title", group: "PNG", rawName: "Title", chunkType: "tEXt", instance: 0, index: 0, offset: 0, raw: new Uint8Array(), value: "&&<<>>é水" }];
  const successful = new Resources({ signal });
  assert.equal(renderPresentation("a.png", tags, invocation, successful),
    "<table>\n<tr><td>Title</td><td>&amp;&amp;&lt;&lt;&gt;&gt;&eacute;&#x6c34;</td></tr>\n</table>\n");
  for (const [kind, limit] of [["work", "maxWork"], ["decoded", "maxDecodedBytes"], ["retained", "maxRetainedBytes"], ["output", "maxOutputBytes"]] as const) {
    assert.ok(successful.usage[kind] > 0);
    const bounded = new Resources({ signal, [limit]: successful.usage[kind] });
    bounded.admit(kind, 1);
    assert.throws(() => renderPresentation("a.png", tags, invocation, bounded), /budget exceeded/);
  }
  const controller = new AbortController(), cancelled = new Resources({ signal: controller.signal });
  const reason = new Error("cancel HTML rendering");
  controller.abort(reason);
  assert.throws(() => renderPresentation("a.png", tags, invocation, cancelled), error => error === reason);
});

test("HTML extraction refuses finite bounds and preserves cancellation", async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/a.png", fixture("A&B<C>"));
  for (const limit of ["maxWork", "maxDecodedBytes", "maxRetainedBytes", "maxOutputBytes"] as const) {
    await assert.rejects(invoke(["-h", "-Title", "a.png"], fs, { limits: { [limit]: 1 } }), /budget exceeded/);
  }
  const reason = new Error("cancel HTML extraction");
  await assert.rejects(invoke(["-h", "-Title", "a.png"], fs, undefined, AbortSignal.abort(reason)), error => error === reason);
});
