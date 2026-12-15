import assert from "node:assert/strict";
import { it } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, readFuseDirectory, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, runSofficeCli, runSofficeFileCli } from "./index.js";
import { parseHtmlBlocks } from "./html.js";

const cases = [
  ["plain", "Before Target After", ""],
  ["group", String.raw`Before {\i Target} After`, "Target"],
  ["off", String.raw`Before \i Target\i0  After`, "Target"],
  ["nested", String.raw`Before {\i Outer {\i0 Plain} Target} After`, "OuterTarget"],
  ["plain reset", String.raw`Before \i Target\plain  After`, "Target"],
  ["escaped and paged", "a".repeat(4094) + String.raw`{\i <&\u233?Target>} After`, "<&éTarget>"],
  ["bold and italic", String.raw`Before {\b\i Both {\i0 Bold} BothAgain} After`, "BothBothAgain"]
];

for (const [name, body, italic] of cases) it(`retains scoped RTF HTML italic (${name})`, async () => {
  const input = new TextEncoder().encode(String.raw`{\rtf1\ansi\deff0{\fonttbl{\f0 Times New Roman;}}\f0\fs24 ${body}}`);
  const args = ["--headless", "--convert-to", "html", "/input.rtf"];
  const files = new Map([["/input.rtf", input]]);
  assert.equal((await runSofficeCli(args, files)).exitCode, 0);
  // The command uses the same retained renderer; cover its wiring with the nested reset.
  for (const route of name === "nested" ? ["file", "command"] : ["file"]) {
    const fs = createMemoryFuseFileSystem();
    await writeFuseFile(fs, "/input.rtf", input);
    const sinks = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {assert.fail(new TextDecoder().decode(bytes));}}};
    const result = route === "file" ? await runSofficeFileCli(args, {filesystem: fs, ...sinks}) : await createSofficeCommand().execute({
      command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), ...sinks
    });
    assert.equal(result.exitCode, 0);
    const output = await readFuseFile(fs, "/input.html");
    const blocks = parseHtmlBlocks(new TextDecoder().decode(output));
    assert.equal(blocks.flatMap(block => (block.styles ?? []).filter(style => style.italic).map(style => block.text!.slice(style.start, style.end))).join("").split(" ").join(""), italic, route);
    assert.deepEqual(output, files.get("/input.html"), route);
    assert.deepEqual(await readFuseFile(fs, "/input.rtf"), input);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.html", "input.rtf"]);
  }
});
