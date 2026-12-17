import { expect, test } from "vitest";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { PdfDocument, decodePng } from "@poe-code/pdf-ast";
import { createRsvgConvertCommand } from "./index.js";

const drawing = '<svg width="8" height="8"><rect width="8" height="8" fill="red"/></svg>';
async function run(args: string[], source = drawing, env: Record<string, string> = {}, maxInputBytes = 4096) {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/theme.css", new TextEncoder().encode("rect { fill: blue }"));
  await writeFuseFile(fs, "/result", new TextEncoder().encode("original"));
  const stdout: Uint8Array[] = []; let stderr = "";
  const result = await createRsvgConvertCommand({ limits: { maxInputBytes } }).execute({
    command: "rsvg-convert", args: createCommandArguments(args).args, cwd: "/", env, fs,
    signal: new AbortController().signal, stdin: toByteSource(source),
    stdout: { async write(bytes) { stdout.push(bytes.slice()); } },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
  });
  return { ...result, stdout, stderr, fs };
}

test.each([["--format=pdf", "--output=result"], ["--format", "pdf", "--output", "result"]])("supports documented format/output syntax %j", async (...args) => {
  const result = await run(args);
  expect(result).toMatchObject({ exitCode: 0, stdout: [], stderr: "" });
  expect(PdfDocument.load(await readFuseFile(result.fs, "/result")).getPage(0).width).toBe(6);
});

test.each(["--version", "-v"])("reports implementation version without reading SVG (%s)", async option => {
  const result = await run([option], "not SVG");
  expect(result).toMatchObject({ exitCode: 0, stderr: "" });
  expect(new TextDecoder().decode(result.stdout[0])).toContain("rsvg-convert");
});

test("loads a user stylesheet from the supplied filesystem", async () => {
  const result = await run(["--stylesheet=theme.css"]);
  expect(result).toMatchObject({ exitCode: 0, stderr: "" });
  expect([...decodePng(result.stdout[0]!).data.slice(0, 4)]).toEqual([0, 0, 255, 255]);
});

test("exports only the requested object and crops to its bounds", async () => {
  const result = await run(["--export-id=chosen"], '<svg width="20" height="20"><rect width="20" height="20" fill="blue"/><g transform="translate(3 4)" fill="red"><rect id="chosen" width="4" height="2"/></g></svg>');
  expect(result).toMatchObject({ exitCode: 0, stderr: "" });
  const image = decodePng(result.stdout[0]!);
  expect([image.width, image.height, ...image.data.slice(0, 4)]).toEqual([4, 2, 255, 0, 0, 255]);
});

const languages = '<svg width="8" height="8"><switch><rect systemLanguage="fr" width="8" height="8" fill="blue"/><rect width="8" height="8" fill="red"/></switch></svg>';
test.each([
  [[], { LANGUAGE: "fr_FR:en" }, [0, 0, 255, 255]],
  [[], { LC_ALL: "fr_FR.UTF-8", LANG: "en_US" }, [0, 0, 255, 255]],
  [[], { LC_MESSAGES: "fr_FR", LANG: "en_US" }, [0, 0, 255, 255]],
  [[], { LANG: "fr_FR.UTF-8" }, [0, 0, 255, 255]],
  [["--accept-language=en"], { LANG: "fr_FR" }, [255, 0, 0, 255]],
  [["-l", "fr-CA,en;q=0.5"], {}, [0, 0, 255, 255]]
] as [string[], Record<string, string>, number[]][])("selects languages from flags and shell environment %j %j", async (args, env, pixel) => {
  const result = await run(args, languages, env);
  expect(result).toMatchObject({ exitCode: 0, stderr: "" });
  expect([...decodePng(result.stdout[0]!).data.slice(0, 4)]).toEqual(pixel);
});

test("uses SOURCE_DATE_EPOCH for reproducible PDF CreationDate", async () => {
  const result = await run(["-f", "pdf"], drawing, { SOURCE_DATE_EPOCH: "946684800" });
  expect(result).toMatchObject({ exitCode: 0, stderr: "" });
  expect(PdfDocument.load(result.stdout[0]!).cos.getInfoString("CreationDate")).toBe("D:20000101000000Z");
});

test.each([["--export-id=missing"], ["--stylesheet=missing.css"], ["--accept-language=not_a_language"], ["--unlimited"]])("invalid controls %j preserve an existing output", async (...args) => {
  const result = await run([...args, "-o", "result"]);
  expect(result).toMatchObject({ exitCode: 1, stdout: [] });
  expect(result.stderr).toContain("rsvg-convert:");
  expect(new TextDecoder().decode(await readFuseFile(result.fs, "/result"))).toBe("original");
});

test("charges both SVG and stylesheet bytes to the input limit", async () => {
  const result = await run(["-s", "theme.css", "-o", "result"], drawing, {}, new TextEncoder().encode(drawing).length);
  expect(result).toMatchObject({ exitCode: 1, stdout: [] });
  expect(result.stderr.split("\n").filter(Boolean)).toHaveLength(1);
  expect(result.stderr).toContain("input byte limit");
  expect(new TextDecoder().decode(await readFuseFile(result.fs, "/result"))).toBe("original");
});
