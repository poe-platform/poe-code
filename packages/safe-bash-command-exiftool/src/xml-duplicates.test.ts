import assert from "node:assert/strict";
import { test } from "node:test";
import { SaxesParser } from "saxes";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/fs/memory";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createCommandArguments, type CommandArguments } from "safe-bash-contracts/command";
import { createExiftoolCommand } from "./command.js";
import { createExiftoolArguments } from "./sdk.js";
import reference from "../tests/xml-duplicates.json" with { type: "json" };

// Recorded ExifTool 13.59 output from a two-page TIFF with valid image strips.
const input = new Uint8Array(Buffer.from(reference.input, "base64"));
const tags = ["Artist", "Software", "ImageDescription"];
const signal = new AbortController().signal;

function scalars(xml: string) {
  const values: { local: string; uri: string; value: string }[] = [];
  const parser = new SaxesParser({ xmlns: true });
  let current: (typeof values)[number] | undefined;
  parser.on("opentag", tag => {
    if (tags.includes(tag.local)) {
      current = { local: tag.local, uri: tag.uri, value: "" };
      values.push(current);
    }
  });
  parser.on("text", text => { if (current) current.value += text; });
  parser.on("closetag", () => { current = undefined; });
  parser.write(xml).close();
  return values;
}

async function invoke(carrier: CommandArguments, bytes = input, maxOutputBytes?: number) {
  const fs = createMemoryFuseFileSystem();
  let stdout = "", stderr = "";
  try {
    await writeFuseFile(fs, "/in.tif", bytes);
    const result = await createExiftoolCommand({ limits: maxOutputBytes === undefined ? {} : { maxOutputBytes } }).execute({
      command: "exiftool", args: carrier.args, argumentValues: carrier, fs, cwd: "/", env: {}, signal,
      stdin: (async function* () {})(),
      stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
    });
    assert.equal(result.exitCode, 0, stderr);
    assert.equal(stderr, "");
    return stdout;
  } finally {
    assert.deepEqual(await readFuseFile(fs, "/in.tif"), bytes);
    await fs.destroy();
  }
}

for (const xml of ["-X", "-xmlFormat"]) {
  for (const [flags, duplicates] of [
    [[xml], true], [[xml, "-a"], true], [["-a", xml], true],
    [["--duplicates", xml], true], [[xml, "--duplicates"], false],
    [[xml, "--duplicates", "-a"], true], [[xml, "-a", "--duplicates"], false],
    [["-api", "Duplicates=0", xml], true], [[xml, "-api", "Duplicates=0"], false],
  ] as const) {
    test(`XML duplicate selection follows argument order: ${flags.join(" ")}`, async () => {
      const carrier = createCommandArguments(["-config", "", ...flags, ...tags.map(tag => "-" + tag), "in.tif"]);
      assert.deepEqual(scalars(await invoke(carrier)), scalars(duplicates ? reference.duplicates : reference.reduced));
    });
  }
}

test("SDK XML defaults preserve page-qualified duplicate scalars", async () => {
  const carrier = createExiftoolArguments({ files: ["in.tif"], tags, format: "xml" }, { signal });
  assert.deepEqual(scalars(await invoke(carrier)), scalars(reference.duplicates));
});

test("XML duplicates preserve escaping and output limits", async () => {
  const bytes = new Uint8Array(Buffer.from(Buffer.from(input).toString("latin1").replaceAll("Alice", "A & B"), "latin1"));
  const carrier = createCommandArguments(["-X", ...tags.map(tag => "-" + tag), "in.tif"]);
  const output = await invoke(carrier, bytes);
  assert.deepEqual(scalars(output), scalars(reference.duplicates).map(tag => ({ ...tag, value: tag.value === "Alice" ? "A & B" : tag.value })));
  assert.match(output, /A &amp; B/);
  const limit = output.length * 3;
  assert.equal(await invoke(carrier, bytes, limit), output);
  await assert.rejects(invoke(carrier, bytes, limit - 1), /output budget exceeded/);
});

test("plain text and JSON extraction keep their duplicate defaults", async () => {
  assert.equal(await invoke(createCommandArguments(["-s3", "-Artist", "in.tif"])), "Bobby\n");
  assert.deepEqual(JSON.parse(await invoke(createCommandArguments(["-j", "-Artist", "in.tif"]))), [{ SourceFile: "in.tif", Artist: "Bobby" }]);
});
