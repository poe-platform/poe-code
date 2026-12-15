import assert from "node:assert/strict";
import { it } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, readFuseDirectory, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, runSofficeCli, runSofficeFileCli } from "./index.js";
import { parseHtmlBlocks } from "./html.js";

for (const [name, body, bold] of [
  ["plain", "Before Target After", ""],
  ["group", String.raw`Before {\b Target} After`, "Target"],
  ["off", String.raw`Before \b Target\b0  After`, "Target"],
  ["nested", String.raw`Before {\b Outer {\b0 Plain} Target} After`, "OuterTarget"],
  ["plain reset", String.raw`Before \b Target\plain  After`, "Target"],
  ["escaped and paged", "a".repeat(4094) + String.raw`{\b <&\u233?Target>} After`, "<&éTarget>"]
]) it(`retains RTF HTML bold ${name} through byte, file and command exports`, async () => {
  const input = new TextEncoder().encode(String.raw`{\rtf1\ansi\deff0{\fonttbl{\f0 Times New Roman;}}\f0\fs24 ${body}}`);
  const args = ["--headless", "--convert-to", "html", "/input.rtf"];
  const files = new Map([["/input.rtf", input]]);
  assert.equal((await runSofficeCli(args, files)).exitCode, 0);
  for (const route of ["file", "command"] as const) {
    const fs = createMemoryFuseFileSystem();
    await writeFuseFile(fs, "/input.rtf", input);
    const sinks = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {assert.fail(new TextDecoder().decode(bytes));}}};
    const result = route === "file" ? await runSofficeFileCli(args, {filesystem: fs, ...sinks}) : await createSofficeCommand().execute({
      command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), ...sinks
    });
    assert.equal(result.exitCode, 0);
    const output = await readFuseFile(fs, "/input.html");
    const blocks = parseHtmlBlocks(new TextDecoder().decode(output));
    assert.equal(blocks.flatMap(block => (block.styles ?? []).filter(style => style.bold).map(style => block.text!.slice(style.start, style.end))).join("").split(" ").join(""), bold, route);
    assert.deepEqual(output, files.get("/input.html"), route);
    assert.deepEqual(await readFuseFile(fs, "/input.rtf"), input);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.html", "input.rtf"]);
  }
});
