import assert from "node:assert/strict";
import { test } from "node:test";
import { deflateSync } from "node:zlib";
import { CommandRegistry } from "safe-bash-contracts/command";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/fs/memory";
import { readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createExiftoolCommand, createExiftoolCommands, evalSyncExiftool, exiftoolCommands } from "./command.js";
import { pngChunk } from "./png.js";
import { createExiftoolArguments } from "./sdk.js";
import recordings from "./fixtures/tiff-page-json.json" with { type: "json" };

const commands = new CommandRegistry();
exiftoolCommands().setup({ commands,
  use() { throw new Error("Unexpected middleware"); },
  registerFileSystem() { throw new Error("Unexpected filesystem registration"); },
});
const routes = [createExiftoolCommand(), createExiftoolCommands()[0]!, commands.get("exiftool")!];
const signal = new AbortController().signal;

test("TIFF pages embedded in one PNG chunk retain their extraction order", () => {
  const header = new Uint8Array(13);
  const view = new DataView(header.buffer);
  view.setUint32(0, 1); view.setUint32(4, 1); header[8] = 8;
  const input = Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), pngChunk("IHDR", header),
    pngChunk("eXIf", Buffer.from(recordings.fixtures[0]!.input, "base64")),
    pngChunk("IDAT", deflateSync(new Uint8Array([0, 0]))), pngChunk("IEND", new Uint8Array()),
  ]);
  for (const [name, expected] of Object.entries(recordings.fixtures[0]!.tags)) {
    assert.equal(evalSyncExiftool(undefined, ["-s3", "-" + name, "in.png"], () => input), expected.preferred + "\n");
    for (const tags of [[name], Object.keys(expected.pages), Object.keys(expected.pages).reverse()]) {
      assert.deepEqual(JSON.parse(evalSyncExiftool(undefined, ["-j", ...tags.map(tag => "-" + tag), "in.png"], () => input)!),
        [{ SourceFile: "in.png", [name]: expected.preferred }]);
    }
  }
});

for (const fixture of recordings.fixtures) for (const [name, expected] of Object.entries(fixture.tags)) {
  test(`TIFF JSON page preference ${fixture.name}: ${name}`, async () => {
    const fs = createMemoryFuseFileSystem();
    const input = new Uint8Array(Buffer.from(fixture.input, "base64"));
    await writeFuseFile(fs, "/in.tif", input);
    try {
      const pages = Object.keys(expected.pages);
      for (const tags of [pages, [...pages].reverse(), [name], ...pages.map(page => [page])]) {
        for (const duplicates of [false, true]) for (const groupFamily of [undefined, 1] as const) {
          const args = ["-config", "", "-j", ...(duplicates ? ["-a"] : []),
            ...(groupFamily ? ["-G1"] : []), ...tags.map(tag => "-" + tag), "in.tif"];
          const sdk = createExiftoolArguments({ files: ["in.tif"], tags, format: "json", duplicates, ...(groupFamily ? { groupFamily } : {}) }, { signal });
          const selectedPages = Object.fromEntries(Object.entries(expected.pages).filter(([page]) => tags.includes(name) || tags.includes(page)));
          const value = tags.length === 1 && tags[0] !== name ? Object.values(selectedPages)[0] : expected.preferred;
          const wanted = [{ SourceFile: "in.tif", ...(groupFamily ? selectedPages : { [name]: value }) }];
          for (const [index, command] of [...routes, routes[0]!].entries()) {
            let stdout = "", stderr = "", retained = 0;
            const result = await command.execute({
              command: "exiftool", args: index === routes.length ? sdk.args : args,
              fs, cwd: "/", env: {}, signal, stdin: (async function* () {})(),
              stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
              stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
              memoryBudget: { reserve(bytes) { retained += bytes; return () => { retained -= bytes; }; } },
            });
            assert.deepEqual({ ...result, stderr, retained }, { exitCode: 0, stderr: "", retained: 0 });
            assert.deepEqual(JSON.parse(stdout), wanted, `route ${index}: ${args.join(" ")}`);
          }
        }
      }
    } finally {
      assert.deepEqual(await readFuseFile(fs, "/in.tif"), input);
      assert.equal((await readFuseDirectory(fs, "/")).length, 1);
      await fs.destroy();
    }
  });
}
