import assert from "node:assert/strict";
import { it } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { parseSofficeArguments } from "./arguments.js";
import { createSofficeCommands, runSofficeCli, runSofficeCliSync, runSofficeFileCli } from "./index.js";

// LibreOffice's command-line help assigns behavior to all three options:
// infilter forces an importer (including its options), language selects the UI
// language, and pidfile writes the LibreOffice process ID. This in-process
// converter implements none of them and must not report successful application.
const options = [
  ["infilter", "Text (encoded):MS_1252"],
  ["language", "de-DE"],
  ["pidfile", "/process.pid"]
] as const;

for (const [name, value] of options) {
  it(`rejects every spelling of unsupported ${name} before conversion`, () => {
    for (const dash of ["-", "--"]) for (const equals of [false, true]) {
      const args = equals ? [`${dash}${name}=${value}`] : [`${dash}${name}`, value];
      assert.deepEqual(parseSofficeArguments(["--convert-to", "txt", "/source.csv", ...args], "/"), {
        exitCode: 1, stdout: "", stderr: `Error: --${name} is not supported\n`
      });
    }
  });
}

for (const run of [runSofficeCliSync, runSofficeCli]) {
  it(`${run.name} preserves source and destination when rejecting unsupported options`, async () => {
    for (const [name, value] of options) for (const mode of [["--convert-to", "txt"], ["--cat"]]) {
      const files = new Map([["/source.csv", new TextEncoder().encode("a,b")], ["/source.txt", Uint8Array.of(1, 2, 3)]]);
      const before = structuredClone(files);
      const result = await run([...mode, "/source.csv", `--${name}=${value}`], files);
      assert.deepEqual(result, { exitCode: 1, stdout: "", stderr: `Error: --${name} is not supported\n` });
      assert.deepEqual(files, before);
    }
  });
}

for (const route of ["file", "soffice", "libreoffice"]) {
  it(`${route} rejects unsupported options without acquiring filesystem capabilities`, async () => {
    for (const [name, value] of options) {
      const accesses: PropertyKey[] = [];
      const fs = new Proxy(createMemoryFuseFileSystem(), { get(_target, key) { accesses.push(key); assert.fail("unsupported options must not access files"); } });
      const args = ["--convert-to", "txt", "/source.csv", `--${name}=${value}`];
      let stderr = "";
      const io = {
        stdout: { async write() { assert.fail("unexpected output"); } },
        stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } }
      };
      const result = route === "file" ? await runSofficeFileCli(args, { filesystem: fs, ...io })
        : await createSofficeCommands().find(command => command.name === route)!.execute({
          command: route, cwd: "/", env: {}, fs, ...createCommandArguments(args),
          signal: new AbortController().signal, stdin: toByteSource(""), ...io
        });
      assert.equal(result.exitCode, 1);
      assert.equal(stderr, `Error: --${name} is not supported\n`);
      assert.deepEqual(accesses, []);
    }
  });
}
