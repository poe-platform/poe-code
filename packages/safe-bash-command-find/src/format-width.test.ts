import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createCommandArguments, shellValueFromBytes, toByteSource, type CommandContext } from "safe-bash-contracts";
import { compileFindFormat, FindFormatBudget } from "./find-format.js";
import { createFindCommand } from "./index.js";

// GNU findutils 4.9.0 Formatting Flags: string precision limits bytes;
// depth is numeric, while size is formatted as a string.
for (const [format, expected] of [
  ["%-10.3p", "/al       "],
  ["%10.3p", "       /al"],
  ["%2p|%0p|%.0p|%.p", "/alpha|/alpha||"],
  ["%010p|%+10p|%#10p|% 10p", "    /alpha|    /alpha|    /alpha|    /alpha"],
  ["%8.2f|%-4.1h|%3.0P|%8.3H|%3y", "      al|/   |   |     /al|  f"],
  ["%05d|%.0d|%.3d|%+5d|% 5d|%-05d|%05.3d", "00000||000|   +0|    0|0    |  000"],
  ["%05s|%.1s|%p%%\\n", "   12|1|/alpha%\n"],
] as const) {
  test(`find printf width and precision: ${format}`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    await writeFuseFile(fs, "/alpha", new Uint8Array(12));
    let stdout = "", stderr = "";
    const result = await createFindCommand().execute({
      command: "find", args: ["/alpha", "-printf", format], cwd: "/", env: {}, fs,
      stdin: toByteSource(""), signal: new AbortController().signal,
      stdout: { async write(bytes) { stdout += Buffer.from(bytes).toString(); } },
      stderr: { async write(bytes) { stderr += Buffer.from(bytes).toString(); } },
    });
    assert.equal(result.exitCode, 0, stderr);
    assert.equal(stdout, expected);
    assert.equal(stderr, "");
  });
}

for (const format of ["%2147483648p", "%.2147483648p", "%999999999999999999p", "%1.2.3p", "%*p", "%10", "%.-1p"]) {
  test(`find rejects invalid field bounds before traversal: ${format}`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    const lookup = t.mock.method(fs, "lookup");
    let stdout = "";
    const result = await createFindCommand().execute({
      command: "find", args: ["/alpha", "-printf", format], cwd: "/", env: {}, fs,
      stdin: toByteSource(""), signal: new AbortController().signal,
      stdout: { async write(bytes) { stdout += Buffer.from(bytes).toString(); } },
      stderr: { async write() {} },
    });
    assert.equal(result.exitCode, 2);
    assert.equal(stdout, "");
    assert.equal(lookup.mock.callCount(), 0);
  });
}

test("find padded name fields keep regular-file leaves metadata-free", async t => {
  const fs = createMemoryFuseFileSystem();
  t.after(() => fs.destroy());
  await writeFuseFile(fs, "/alpha", new Uint8Array());
  const lookup = t.mock.method(fs, "lookup");
  let stdout = "";
  const result = await createFindCommand().execute({
    command: "find", args: ["/", "-mindepth", "1", "-printf", "%8.3f|%-4.2P"], cwd: "/", env: {}, fs,
    stdin: toByteSource(""), signal: new AbortController().signal,
    stdout: { async write(bytes) { stdout += Buffer.from(bytes).toString(); } },
    stderr: { async write() {} },
  });
  assert.equal(result.exitCode, 0);
  assert.equal(stdout, "     alp|al  ");
  assert.ok(lookup.mock.calls.every(call => Buffer.from(call.arguments[1]).toString() !== "alpha"));
});

for (const display of ["/é😀", Uint8Array.of(47, 255, 254)]) {
  test(`printf precision preserves partial UTF-8 and raw bytes: ${typeof display}`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    const writes: Uint8Array[] = [];
    using budget = new FindFormatBudget({
      command: "find", args: [], cwd: "/", env: {}, fs,
      stdin: toByteSource(""), signal: new AbortController().signal,
      stdout: { async write(bytes) { writes.push(bytes); } }, stderr: { async write() {} },
    });
    const format = shellValueFromBytes(Buffer.concat([Buffer.from([255]), Buffer.from("%4.2p|%-4.1f|%3.2147483647h")]));
    const render = await compileFindFormat(format, budget);
    assert.equal(render.needsStat, false);
    await render({ display, root: "/", relative: "", depth: 0 });
    const bytes = Buffer.from(display);
    assert.deepEqual(Buffer.concat(writes), Buffer.concat([
      Buffer.from([255, 32, 32]), bytes.subarray(0, 2), Buffer.from("|"),
      bytes.subarray(1, 2), Buffer.from("   |  /"),
    ]));
  });
}

for (const outcome of ["success", "sink failure", "cancel", "work limit"] as const) {
  test(`printf bounded padding releases storage after ${outcome}`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    const controller = new AbortController();
    const reason = new Error(outcome);
    let live = 0, peak = 0, written = 0;
    const context: CommandContext = {
      command: "find", args: [], cwd: "/", env: {}, fs,
      stdin: toByteSource(""), signal: controller.signal,
      memoryBudget: { reserve(bytes) {
        live += bytes;
        peak = Math.max(peak, live);
        assert.ok(live < 16384, "padding must not allocate the requested width");
        return () => { live -= bytes; };
      } },
      checkBudget() { if (outcome === "work limit" && written) throw reason; },
      stdout: { async write(bytes) {
        assert.ok(bytes.length <= 4096);
        written += bytes.length;
        if (outcome === "sink failure") throw reason;
        if (outcome === "cancel") controller.abort(reason);
      } }, stderr: { async write() {} },
    };
    const run = async () => {
      using budget = new FindFormatBudget(context);
      const render = await compileFindFormat(outcome === "success" ? "%32768.0p" : "%2147483647p", budget);
      await render({ display: "/alpha", root: "/alpha", relative: "", depth: 0 });
    };
    if (outcome === "success") { await run(); assert.equal(written, 32768); }
    else { await assert.rejects(run, error => error === reason); assert.equal(written, 4096); }
    assert.ok(peak > 0);
    assert.equal(live, 0);
  });
}

test("find accepts a raw format argument with padding", async t => {
  const fs = createMemoryFuseFileSystem();
  t.after(() => fs.destroy());
  const values = createCommandArguments(["/", "-maxdepth", "0", "-printf", shellValueFromBytes(Uint8Array.of(255, 37, 51, 112))]);
  const writes: Uint8Array[] = [];
  const result = await createFindCommand().execute({
    command: "find", args: values.args, argumentValues: values, cwd: "/", env: {}, fs,
    stdin: toByteSource(""), signal: new AbortController().signal,
    stdout: { async write(bytes) { writes.push(bytes); } }, stderr: { async write() {} },
  });
  assert.equal(result.exitCode, 0);
  assert.deepEqual(Buffer.concat(writes), Buffer.from([255, 32, 32, 47]));
});
