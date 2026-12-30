import assert from "node:assert/strict";
import { test } from "node:test";
import { CommandRegistry } from "safe-bash-contracts/command";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/fs/memory";
import { readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createExiftoolCommand, createExiftoolCommands, exiftoolCommands } from "./command.js";
import { createExiftoolArguments } from "./sdk.js";
import recordings from "./fixtures/tiff-page-json.json" with { type: "json" };

const commands = new CommandRegistry();
exiftoolCommands().setup({ commands,
  use() { throw new Error("Unexpected middleware"); },
  registerFileSystem() { throw new Error("Unexpected filesystem registration"); },
});
const routes = [createExiftoolCommand(), createExiftoolCommands()[0]!, commands.get("exiftool")!];
const signal = new AbortController().signal;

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
