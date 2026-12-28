import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { SaxesParser } from "saxes";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/fs/memory";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createCommandArguments, type CommandArguments } from "safe-bash-contracts/command";
import { createExiftoolCommand, evalSyncExiftool } from "./command.js";
import { createExiftoolArguments } from "./sdk.js";
import type { ExiftoolCommandsOptions } from "./command.js";

const reference: { files: Record<string, string>; cases: { args: string[]; stdout: string }[] } = JSON.parse(
  await readFile(new URL("../tests/xml-namespaces.json", import.meta.url), "utf8"),
);
const signal = new AbortController().signal;

function elements(xml: string) {
  const parser = new SaxesParser({ xmlns: true });
  const elements: { local: string; uri: string; prefix: string; value: string }[] = [];
  parser.on("opentag", tag => elements.push({ local: tag.local, uri: tag.uri, prefix: tag.prefix, value: "" }));
  parser.on("text", text => { if (elements.length) elements.at(-1)!.value += text; });
  parser.write(xml).close();
  return elements;
}

async function invoke(carrier: CommandArguments, options: ExiftoolCommandsOptions = {}, commandSignal = signal) {
  const fs = createMemoryFuseFileSystem();
  let stdout = "", stderr = "";
  try {
    for (const [name, hex] of Object.entries(reference.files)) await writeFuseFile(fs, "/" + name, Buffer.from(hex, "hex"));
    const result = await createExiftoolCommand(options).execute({
      command: "exiftool", args: carrier.args, argumentValues: carrier, signal: commandSignal, fs, cwd: "/", env: {},
      stdin: (async function* () {})(),
      stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
    });
    assert.equal(result.exitCode, 0, stderr);
    assert.equal(stderr, "");
    return stdout;
  } finally {
    for (const [name, hex] of Object.entries(reference.files)) assert.equal(Buffer.from(await readFuseFile(fs, "/" + name)).toString("hex"), hex);
    await fs.destroy();
  }
}

for (const recorded of reference.cases) {
  for (const mode of ["CLI", "SDK", "sync"] as const) {
    // Standalone XMP files use the asynchronous command path.
    if (mode === "sync" && recorded.args.at(-1) === "data.xmp") continue;
    test(`${mode} XML expanded names and scalar values match ExifTool: ${recorded.args.join(" ")}`, async () => {
      const actual = mode === "sync"
        ? evalSyncExiftool(undefined, recorded.args, name => Buffer.from(reference.files[name.replace(/^\//, "")]!, "hex"))
        : await invoke(mode === "CLI" ? createCommandArguments(recorded.args)
          : createExiftoolArguments({ files: [recorded.args.at(-1)!], tags: [recorded.args[1]!.slice(1)], format: "xml" }, { signal }));
      assert.equal(typeof actual, "string");
      assert.deepEqual(elements(actual!), elements(recorded.stdout));
    });
  }
}

test("XML family namespaces retain output limits and cancellation", async () => {
  const carrier = createCommandArguments(["-X", "-Artist", "-ISO", "-Title", "image.jpg"]);
  const stdout = await invoke(carrier);
  const maxOutputBytes = stdout.length * 3;
  assert.equal(await invoke(carrier, { limits: { maxOutputBytes } }), stdout);
  await assert.rejects(invoke(carrier, { limits: { maxOutputBytes: maxOutputBytes - 1 } }), /output budget exceeded/);
  const reason = new Error("cancel XML namespace rendering");
  await assert.rejects(invoke(carrier, {}, AbortSignal.abort(reason)), error => error === reason);
});
