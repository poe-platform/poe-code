import { expect, it, vi } from "vitest";
import { readFuseFile, statFusePath, writeFuseFile } from "@poe-code/safe-fs/core";
import { createDocxInspectionCommandEngine } from "../../src/inspection-command.js";
import { textContext, textFixture } from "../engine-fixtures/fixtures/text.js";
import { publication } from "../engine-fixtures/fixtures/object-publication.js";

async function command(env: Awaited<ReturnType<typeof publication>>, words: string[]) {
  const stdout: Uint8Array[] = [], stderr: Uint8Array[] = [];
  const result = await createDocxInspectionCommandEngine({ limits: textContext.limits }).execute({
    args: words.map(word => new TextEncoder().encode(word)),
    cwd: "/", signal: textContext.signal, filesystem: env.fs,
    stdin: { [Symbol.asyncIterator]() { return { async next(): Promise<IteratorResult<Uint8Array>> { throw new Error("Unexpected stdin read"); } }; } },
    stdout: { async write(bytes) { stdout.push(bytes); } },
    stderr: { async write(bytes) { stderr.push(bytes); } }
  });
  return { ...result, stdout: Buffer.concat(stdout), stderr: Buffer.concat(stderr).toString() };
}

it.each([
  { path: ["sections", "set"], selector: ["--section", "1"], flag: "orientation", expected: ["PORTRAIT", "LANDSCAPE"] },
  { path: ["paragraphs", "set"], selector: ["--paragraph", "1"], flag: "alignment", expected: ["LEFT", "CENTER", "RIGHT", "null"] },
  { path: ["runs", "set"], selector: ["--paragraph", "1", "--run", "1"], flag: "underline", expected: ["true", "false", "SINGLE", "DOUBLE", "null"] }
])("executes the $flag literals discovered in command help", async ({ path, selector, flag, expected }) => {
  const input = await textFixture('<w:p><w:r><w:t>Enum help</w:t></w:r></w:p>');
  const env = await publication(input);
  const help = await command(env, ["help", ...path]);
  expect(help.exitCode, help.stderr).toBe(0);
  const text = help.stdout.toString();
  const option = text.split(`--${flag}  `)[1]!.split("\n  --")[0]!.trim();
  const literals = option.split("|").map(value => value.trim());
  expect(literals).toEqual(expect.arrayContaining(expected));
  expect(option).not.toContain("WD_");
  expect(text).not.toContain("$defs");
  expect(text.split("\n").every(line => line.length <= 140)).toBe(true);
  for (const value of literals) {
    const result = await command(env, [...path, "/input.docx", ...selector, `--${flag}`, value, "-o", "-"]);
    expect(result.exitCode, `${flag}=${value}: ${result.stderr}`).toBe(0);
    expect(result.stdout.subarray(0, 2).toString()).toBe("PK");
  }
  expect(await readFuseFile(env.backing, "/input.docx")).toEqual(input);
});

it.each(["landscape", "1", "null", "WD_ORIENTATION.LANDSCAPE"])("keeps invalid orientation %s atomic and points to concrete help", async value => {
  const input = await textFixture('<w:p><w:r><w:t>Unchanged</w:t></w:r></w:p>');
  const env = await publication(input);
  await writeFuseFile(env.backing, "/out/existing.docx", new TextEncoder().encode("Existing output"));
  const publish = vi.spyOn(env.fs, "publish");
  for (const output of [["-o", "/out/new.docx"], ["-o", "/out/existing.docx", "--force"], ["--in-place"], ["-o", "-"]]) {
    const result = await command(env, ["sections", "set", "/input.docx", "--section", "1", "--orientation", value, ...output]);
    expect(result.exitCode).toBe(2);
    expect(result.stdout).toHaveLength(0);
    expect(result.stderr).toContain("docx help sections set");
  }
  const help = await command(env, ["help", "sections", "set"]);
  expect(help.stdout.toString()).toContain("PORTRAIT | LANDSCAPE");
  expect(publish).not.toHaveBeenCalled();
  expect(await readFuseFile(env.backing, "/input.docx")).toEqual(input);
  expect(new TextDecoder().decode(await readFuseFile(env.backing, "/out/existing.docx"))).toBe("Existing output");
  await expect(statFusePath(env.backing, "/out/new.docx")).rejects.toThrow();
});
