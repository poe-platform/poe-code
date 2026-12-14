import { expect, it, onTestFinished } from "vitest";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { readImageMetadata } from "@poe-code/image-ast/portable";
import { createCommandArguments } from "safe-bash-contracts/command";
import { createImagemagickCommands, runIdentifyCliSync } from "./index.js";

it.each([undefined, 72, 144])("uses PDF input density in every identify ping mode: %s", async density => {
  const document = PdfDocument.create();
  document.addPage([8, 4]);
  document.addPage([10, 6]);
  const bytes = document.save(), fs = createMemoryFuseFileSystem();
  onTestFinished(() => fs.destroy());
  await writeFuseFile(fs, "/pages.pdf", bytes);
  const commands = createImagemagickCommands();
  const identify = commands.find(command => command.name === "identify")!;
  const magick = commands.find(command => command.name === "magick")!;
  const options = density === undefined ? [] : ["-density", String(density)];
  const expected = density === 144 ? "20x12" : "10x6";
  const context = { fs, cwd: "/", env: {}, signal: new AbortController().signal,
    stdin: (async function* () {})() };
  for (const ping of [[], ["-ping"], ["+ping"]]) {
    let stdout = "", stderr = "";
    const args = createCommandArguments([...ping, ...options, "-format", "%wx%h", "/pages.pdf[1]"]);
    expect(runIdentifyCliSync(args.args, new Map([["/pages.pdf", bytes]]))).toEqual({ exitCode: 0, stdout: expected, stderr: "" });
    const result = await identify.execute({ ...context, command: "identify", args: args.args, argumentValues: args,
      stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } } });
    expect({ ...result, stdout, stderr }).toEqual({ exitCode: 0, stdout: expected, stderr: "" });
  }
  let stderr = "";
  const args = createCommandArguments([...options, "/pages.pdf[1]", "/page.png"]);
  expect(await magick.execute({ ...context, command: "magick", args: args.args, argumentValues: args,
    stdout: { async write() {} }, stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } } })).toEqual({ exitCode: 0 });
  expect(stderr).toBe("");
  const rendered = readImageMetadata(await readFuseFile(fs, "/page.png"));
  expect(`${rendered.width}x${rendered.height}`).toBe(expected);
  for (const ping of [[], ["-ping"], ["+ping"]]) {
    let stdout = "";
    const args = createCommandArguments([...ping, ...options, "-format", "%wx%h", "/page.png"]);
    expect(await identify.execute({ ...context, command: "identify", args: args.args, argumentValues: args,
      stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } } })).toEqual({ exitCode: 0 });
    expect(stdout).toBe(expected);
  }
  expect(stderr).toBe("");
});
