import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/fs/memory";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createCommandArguments } from "safe-bash-contracts/command";
import { parseArguments } from "./arguments.js";
import { createExiftoolCommand, evalSyncExiftool, type ExiftoolCommandOptions } from "./command.js";
import { renderPresentation } from "./presentation.js";
import { Resources, exiftoolLimits } from "./resources.js";
import { createExiftoolArguments } from "./sdk.js";
import { fixture } from "../tests/fixtures.js";

const signal = new AbortController().signal;
async function invoke(args: readonly string[], bytes = fixture("Hello"), options?: ExiftoolCommandOptions, executionSignal = signal) {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/a.png", bytes);
  const carrier = createCommandArguments([...args, "a.png"]);
  let stdout = "", stderr = "";
  const cleanups: (() => void | Promise<void>)[] = [];
  try {
    const result = await createExiftoolCommand(options).execute({
      command: "exiftool", args: carrier.args, argumentValues: carrier, fs, signal: executionSignal, cwd: "/", env: {},
      stdin: (async function* () {})(),
      stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
      registerCleanup(cleanup) { cleanups.push(cleanup); },
    });
    assert.deepEqual(await readFuseFile(fs, "/a.png"), bytes);
    return { ...result, stdout, stderr };
  } finally { for (const cleanup of cleanups) await cleanup(); }
}

// ExifTool 13.59 -t/-tab: descriptions or tag names on separate lines;
// -S switches to a single values row. Only -T implies missing placeholders.
for (const [args, stdout] of [
  [["-s", "-t", "-Title"], "Title\tHello\n"],
  [["-t", "-ImageWidth", "-Title"], "Image Width\t1\nTitle\tHello\n"],
  [["-tab", "-s", "-ImageWidth", "-Title"], "ImageWidth\t1\nTitle\tHello\n"],
  [["-t", "-S", "-ImageWidth", "-Title"], "1\tHello\n"],
  [["-t", "-s3", "-ImageWidth", "-Title"], "1\tHello\n"],
  [["-T", "-ImageWidth", "-Title", "-MissingTag"], "1\tHello\t-\n"],
  [["-t", "-S", "-Title", "-MissingTag"], "Hello\n"],
  [["-t", "-s", "-MissingTag"], ""],
  [["-t", "-S", "-MissingTag"], ""],
  [["-t", "-f", "-MissingTag"], "Missing Tag\t-\n"],
  [["-t", "-s", "-f", "-Title", "-MissingTag"], "Title\tHello\nMissingTag\t-\n"],
  [["-t", "-S", "-f", "-Title", "-MissingTag"], "Hello\t-\n"],
  [["-t", "-s", "-f", "-Title", "-Title"], "Title\tHello\nTitle\tHello\n"],
  [["-t", "-s", "-Title", "-x", "Title"], ""],
  [["-t", "-G1", "-s", "-Title"], "PNG\tTitle\tHello\n"],
] as const) {
  test("tab output: " + args.join(" "), async () => {
    assert.deepEqual(await invoke(args), { exitCode: 0, stdout, stderr: "" });
  });
}

test("tab controls use ordinary text cleaning or explicit C escapes", async () => {
  const bytes = fixture("a\tb\nc\\d  ");
  assert.equal((await invoke(["-t", "-s", "-Title"], bytes)).stdout, "Title\ta.b.c\\d\n");
  assert.equal((await invoke(["-t", "-s", "-ec", "-Title"], bytes)).stdout, "Title\ta\\tb\\nc\\\\d  \n");
  assert.equal((await invoke(["-t", "-S", "-ec", "-Title"], bytes)).stdout, "a\\tb\\nc\\\\d  \n");
});

test("tab aliases, SDK and synchronous evaluation agree", async () => {
  assert.deepEqual(parseArguments(["-tab", "a.png"], exiftoolLimits), parseArguments(["-t", "a.png"], exiftoolLimits));
  const sdk = createExiftoolArguments({ files: ["a.png"], format: "tab", style: "short", tags: ["Title"] }, { signal });
  assert.deepEqual(sdk.args, ["-t", "-s", "-Title", "--", "a.png"]);
  assert.equal((await invoke(sdk.args.slice(0, -2))).stdout, "Title\tHello\n");
  assert.equal(evalSyncExiftool(fixture("Hello"), ["-t", "-s", "-Title", "-"]), "Title\tHello\n");
  assert.equal((await invoke(["-t", "-s", "-a", "-Title"], fixture("one", "two"))).stdout, "Title\tone\nTitle\ttwo\n");
  for (const extra of [["-j"], ["-csv"], ["-b"], ["-X"], ["-args"], ["-h"], ["-p", "$Title"], ["-Title=new"], ["-o", "b.png"]]) {
    assert.throws(() => parseArguments(["-t", ...extra, "a.png"], exiftoolLimits), /Conflicting|require extraction/);
  }
});

test("tab rendering admits scans, storage and encoded expansion cumulatively", () => {
  const invocation = parseArguments(["-t", "-ec", "-Title", "a.png"], exiftoolLimits);
  const tags = [{ name: "Title", group: "PNG", rawName: "Title", chunkType: "tEXt", instance: 0, index: 0, offset: 0, raw: new Uint8Array(), value: "水😀\t\n" }];
  const successful = new Resources({ signal });
  assert.equal(renderPresentation("a.png", tags, invocation, successful), "Title\t水😀\\t\\n\n");
  for (const [kind, limit] of [["work", "maxWork"], ["decoded", "maxDecodedBytes"], ["retained", "maxRetainedBytes"], ["output", "maxOutputBytes"]] as const) {
    assert.ok(successful.usage[kind] > 0);
    assert.doesNotThrow(() => renderPresentation("a.png", tags, invocation, new Resources({ signal, [limit]: successful.usage[kind] })));
    const bounded = new Resources({ signal, [limit]: successful.usage[kind] });
    bounded.admit(kind, 1);
    assert.throws(() => renderPresentation("a.png", tags, invocation, bounded), /budget exceeded/);
  }
  const controller = new AbortController(), reason = new Error("cancel tab rendering");
  const cancelled = new Resources({ signal: controller.signal });
  controller.abort(reason);
  assert.throws(() => renderPresentation("a.png", tags, invocation, cancelled), error => error === reason);
});

test("tab extraction preserves command bounds and cancellation reasons", async () => {
  for (const limit of ["maxWork", "maxDecodedBytes", "maxRetainedBytes", "maxOutputBytes"] as const) {
    await assert.rejects(invoke(["-t", "-s", "-Title"], undefined, { limits: { [limit]: 1 } }), /budget exceeded/);
  }
  const reason = new Error("cancel tab extraction");
  await assert.rejects(invoke(["-t", "-Title"], undefined, undefined, AbortSignal.abort(reason)), error => error === reason);
});
