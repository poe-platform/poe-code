import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/fs/memory";
import { createExiftoolCommand, evalSyncExiftool, type ExiftoolCommandOptions } from "./command.js";
import { createExiftoolArguments } from "./sdk.js";
import { editJpeg, inspectJpeg } from "./jpeg.js";
import reference from "./fixtures/list-deletable-groups.json" with { type: "json" };

async function invoke(args: readonly string[], options?: ExiftoolCommandOptions, signal = new AbortController().signal, write?: (bytes: Uint8Array) => Promise<void>) {
  const fs = new Proxy(createMemoryFuseFileSystem(), { get() { assert.fail("Listing deletable groups must not access files"); } });
  let stdout = "", stderr = "";
  const result = await createExiftoolCommand(options).execute({ command: "exiftool", args, fs, cwd: "/", env: {}, signal,
    stdin: { [Symbol.asyncIterator]() { assert.fail("Listing deletable groups must not consume stdin"); } },
    stdout: { async write(bytes) { await write?.(bytes); stdout += new TextDecoder().decode(bytes); } },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
  });
  return { ...result, stdout, stderr };
}

test("listd reports the supported subset of the recorded deletable groups without operands", async () => {
  assert.deepEqual(reference.files, {});
  const result = await invoke(reference.args, { limits: { maxInputBytes: 0, maxFiles: 0 } });
  assert.equal(result.exitCode, reference.exitCode, result.stderr);
  assert.equal(result.stderr, reference.stderr);
  assert.equal(result.stdout.split("\n")[0], reference.stdout.split("\n")[0]);
  const names = result.stdout.slice(result.stdout.indexOf("\n") + 1).trim().split(/\s+/);
  const admitted = ["EXIF", "ExifIFD", "GPS", "ICC_Profile", "IFD0", "IFD1", "InteropIFD", "IPTC", "MakerNotes", "PDF", "Photoshop", "PNG", "XMP"];
  assert.deepEqual(names, admitted);
  assert.deepEqual(reference.stdout.trim().split(/\s+/).filter(name => admitted.includes(name)), admitted);
  assert.equal(evalSyncExiftool(undefined, reference.args, () => assert.fail("Unexpected synchronous read")), result.stdout);
  assert.deepEqual(await invoke(["-LISTD", "missing.jpg", "-"]), result);
});

test("listd preserves exact output limits and admission before writing", async () => {
  const result = await invoke(reference.args);
  const size = Buffer.byteLength(result.stdout);
  assert.deepEqual(await invoke(reference.args, { limits: { maxOutputBytes: size } }), result);
  await assert.rejects(invoke(reference.args, { limits: { maxOutputBytes: size - 1 } }), /output budget exceeded/);
  for (const limits of [{ maxWork: 0 }, { maxDecodedBytes: 0 }, { maxRetainedBytes: 0 }, { maxOutputBytes: 0 }]) {
    await assert.rejects(invoke(reference.args, { limits }, undefined, async () => assert.fail("Output before admission")), /budget exceeded/);
  }
  for (const limits of [{ maxWork: 200 }, { maxRetainedBytes: 400 }]) {
    await assert.rejects(invoke(reference.args, { limits }), /budget exceeded/);
  }
  assert.equal((await invoke(reference.args, { limits: { maxArguments: 0 } })).exitCode, 1);
});

test("listed JPEG groups disappear on deletion while Adobe and JFIF remain", async () => {
  const options = { signal: new AbortController().signal };
  const observed = new Set<string>();
  const listing = (await invoke(reference.args)).stdout;
  for (const file of ["GPS", "IPTC", "XMP", "Nikon"]) {
    const input = await readFile(new URL("./fixtures/jpeg-metadata/" + file + ".jpg", import.meta.url));
    const before = inspectJpeg(input, options).tags;
    const output = editJpeg(input, [{ name: "all", operation: "set", value: "" }], options);
    const after = inspectJpeg(output, options).tags;
    for (const tag of before) {
      if (["File", "JPEG", "Composite", "Adobe", "JFIF"].includes(tag.group)) continue;
      const group = tag.group.startsWith("XMP-") ? "XMP" : tag.group === "Nikon" ? "MakerNotes" : tag.group;
      observed.add(group);
      assert.ok(listing.includes(group), group);
      assert.ok(!after.some(candidate => candidate.group === tag.group), tag.group);
    }
    for (const group of ["Adobe", "JFIF"]) {
      assert.ok(!listing.includes(group));
      assert.deepEqual(after.filter(tag => tag.group === group).map(tag => [tag.name, tag.value, tag.raw]),
        before.filter(tag => tag.group === group).map(tag => [tag.name, tag.value, tag.raw]));
    }
  }
  assert.deepEqual([...observed].sort(), ["ExifIFD", "GPS", "ICC_Profile", "IFD0", "IFD1", "IPTC", "InteropIFD", "MakerNotes", "Photoshop", "XMP"].sort());
});

test("listd agrees with the SDK and rejects writes before file access", async () => {
  const { args } = createExiftoolArguments({ files: [], listGroups: "deletable" }, { signal: new AbortController().signal });
  assert.deepEqual(args, ["-listd", "--"]);
  assert.deepEqual(await invoke(args), await invoke(reference.args));
  for (const args of [["-listd", "-all="], ["-listd", "-o", "out.jpg"], ["-listd", "-w", "txt"], ["-listd", "-W", "%f.txt"]]) {
    assert.equal((await invoke(args)).exitCode, 1);
  }
});

test("listd honors cancellation and output backpressure", async () => {
  const reason = new Error("cancel listing");
  await assert.rejects(invoke(reference.args, undefined, AbortSignal.abort(reason)), error => error === reason);
  const controller = new AbortController();
  let release!: () => void, entered!: () => void;
  const blocked = new Promise<void>(resolve => { release = resolve; });
  const firstWrite = new Promise<void>(resolve => { entered = resolve; });
  let writes = 0;
  const pending = invoke(reference.args, undefined, controller.signal, async () => {
    if (++writes === 1) { entered(); await blocked; }
    if (writes === 2) controller.abort(reason);
  });
  await Promise.race([firstWrite, pending]);
  assert.equal(writes, 1);
  release();
  await assert.rejects(pending, error => error === reason);
  assert.equal(writes, 2);
});
