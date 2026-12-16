import {expect, it} from "vitest";
import {createMemoryFuseFileSystem, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {toByteSource} from "safe-bash-contracts/io";
import {createPandocCommand} from "./command.js";

// Pandoc Markdown enables footnotes by default; GFM reads this case as a reference link.
const source = "Text[^note]\n\n[^note]: Footnote.\n";

it.each([
  {name: "stdin", args: [], note: true},
  {name: "explicit Markdown", args: ["-f", "markdown", "/input.md"], note: true},
  {name: "inferred .md", args: ["/input.md"], note: true},
  {name: "inferred .markdown", args: ["/input.markdown"], note: true},
  {name: "explicit GFM", args: ["-f", "gfm", "/input.md"], note: false},
  {name: "inferred .gfm", args: ["/input.gfm"], note: false}
])("preserves $name defaults through the command", async ({args, note}) => {
  const fs = createMemoryFuseFileSystem();
  for (const suffix of ["md", "markdown", "gfm"])
    await writeFuseFile(fs, `/input.${suffix}`, new TextEncoder().encode(source));
  let stdout = "", stderr = "";
  const result = await createPandocCommand().execute({
    command: "pandoc", args: [...args, "-t", "json", "-o", "/output.json", "--fail-if-warnings"],
    cwd: "/", env: {}, fs, signal: new AbortController().signal, stdin: toByteSource(source),
    stdout: {async write(chunk) {stdout += new TextDecoder().decode(chunk);}},
    stderr: {async write(chunk) {stderr += new TextDecoder().decode(chunk);}}
  });
  expect(result.exitCode, stderr).toBe(0);
  expect(stderr).toBe("");
  expect(stdout).toBe("");
  const output = JSON.parse(new TextDecoder().decode(await readFuseFile(fs, "/output.json")));
  expect(output.blocks).toEqual(note
    ? [{t: "Para", c: [{t: "Str", c: "Text"}, {t: "Note", c: [{t: "Para", c: [{t: "Str", c: "Footnote."}]}]}]}]
    : [{t: "Para", c: [{t: "Str", c: "Text"}, {t: "Link", c: [["", [], []], [{t: "Str", c: "^note"}], ["Footnote.", ""]]}]}]);
  for (const suffix of ["md", "markdown", "gfm"])
    expect(new TextDecoder().decode(await readFuseFile(fs, `/input.${suffix}`))).toBe(source);
});
