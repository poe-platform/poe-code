import { expect, test } from "vitest";
import { readFuseFile, writeFuseFile, createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { PdfDocument } from "@poe-code/pdf-ast";
import { dotCommands } from "safe-bash-command-dot";

test("Graphviz family registers all commands and works in shell pipelines", async () => {
  const shellSource: string = "../src/shell/shell.js";
  const pluginSource: string = "../src/commands/graphviz/index.js";
  const { Shell } = await import(shellSource);
  const { graphvizCommands, parseDot } = await import(pluginSource);
  expect(parseDot("digraph { a }").directed).toBe(true);
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/graph.dot", new TextEncoder().encode("digraph { a -> b }"));
  const shell = new Shell({ fs: fs, cwd: "/" }).use(graphvizCommands());
  try {
    expect(await shell.exec("dot -Tsvg graph.dot | svgo - -o graph.svg --multipass")).toMatchObject(
      { exitCode: 0, stdout: "", stderr: "" }
    );
    expect(new TextDecoder().decode(await readFuseFile(fs, "/graph.svg"))).toContain("<svg");
    expect(await shell.exec("neato -Twebp graph.dot -o graph.webp")).toMatchObject({
      exitCode: 0,
      stdout: "",
      stderr: ""
    });
    expect(new TextDecoder().decode((await readFuseFile(fs, "/graph.webp")).slice(0, 4))).toBe("RIFF");
  } finally {
    await shell.dispose();
  }
});

test("pipes DOT through SVG conversion from a virtual shell script", async () => {
  const shellSource: string = "../src/shell/shell.js";
  const { Shell } = await import(shellSource);
  const converterSource: string = "safe-bash-command-rsvg-convert";
  const { rsvgConvertCommands } = await import(converterSource);
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/graph.dot", new TextEncoder().encode("digraph { a -> b }"));
  await writeFuseFile(fs, "/render.sh", new TextEncoder().encode("dot -Tsvg graph.dot | rsvg-convert -f pdf -o graph.pdf\n"));
  const shell = new Shell({ fs: fs, cwd: "/" }).use(dotCommands()).use(rsvgConvertCommands());
  try {
    const result = await shell.exec("sh /render.sh");
    expect(result).toMatchObject({ exitCode: 0, stdout: "", stderr: "" });
    expect(PdfDocument.load(await readFuseFile(fs, "/graph.pdf")).pageCount).toBe(1);
  } finally { await shell.dispose(); }
});
