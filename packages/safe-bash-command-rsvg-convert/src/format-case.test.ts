import { expect, test } from "vitest";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { decodePng } from "@poe-code/pdf-ast";
import { createRsvgConvertCommand } from "./index.js";

const source = '<svg xmlns="http://www.w3.org/2000/svg" width="12" height="8"><rect width="12" height="8" fill="red"/></svg>';
// Recorded with Debian librsvg 2.54.7 for -f PNG, Png and pNg.
const reference = decodePng(Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAwAAAAICAIAAABChommAAAABmJLR0QA/wD/AP+gvaeTAAAAE0lEQVQYlWP8z0AYMBGhZpgrAgAwUAEP9G+RIQAAAABJRU5ErkJggg==", "base64"));

async function run(args: string[], fs = createMemoryFuseFileSystem()) {
  const stdout: Uint8Array[] = [];
  let stderr = "";
  const result = await createRsvgConvertCommand().execute({
    command: "rsvg-convert", args: createCommandArguments(args).args,
    fs, cwd: "/", env: {}, signal: new AbortController().signal, stdin: toByteSource(source),
    stdout: { async write(bytes) { stdout.push(bytes.slice()); } },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
  });
  return { ...result, stdout, stderr };
}

test.each(["png", "PNG", "Png", "pNg"])("renders recorded PNG pixels with format %s", async format => {
  for (const args of [["-f", format], [`--format=${format}`]]) {
    const result = await run(args);
    expect(result).toMatchObject({ exitCode: 0, stderr: "" });
    expect(result.stdout).toHaveLength(1);
    const image = decodePng(result.stdout[0]!);
    expect([image.width, image.height]).toEqual([reference.width, reference.height]);
    expect(image.data).toEqual(reference.data);
  }
});

test.each(["unknown", "UnKnOwN"])("rejects unknown format %s without replacing output", async format => {
  for (const args of [["-f", format], [`--format=${format}`]]) {
    const fs = createMemoryFuseFileSystem();
    const original = new TextEncoder().encode("original");
    await writeFuseFile(fs, "/Result.PNG", original);
    const result = await run([...args, "-o", "Result.PNG"], fs);
    expect(result).toMatchObject({ exitCode: 1, stdout: [] });
    expect(result.stderr).toContain("unsupported format");
    expect(await readFuseFile(fs, "/Result.PNG")).toEqual(original);
  }
});

test("preserves case in input, stylesheet, output and export ID", async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/Drawing.SVG", new TextEncoder().encode('<svg width="12" height="8"><rect id="Chosen" width="12" height="8" fill="blue"/></svg>'));
  await writeFuseFile(fs, "/Theme.CSS", new TextEncoder().encode("#Chosen { fill: red !important }"));
  const result = await run(["--format=PnG", "--export-id=Chosen", "--stylesheet=Theme.CSS", "-o", "Result.PNG", "Drawing.SVG"], fs);
  expect(result).toMatchObject({ exitCode: 0, stdout: [], stderr: "" });
  const image = decodePng(await readFuseFile(fs, "/Result.PNG"));
  expect([image.width, image.height]).toEqual([reference.width, reference.height]);
  expect(image.data).toEqual(reference.data);
  await expect(readFuseFile(fs, "/result.png")).rejects.toThrow();
});
