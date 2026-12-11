import { expect, it } from "vitest";
import { readFuseFile } from "@poe-code/safe-fs/core";
import { createDocxInspectionCommandEngine, DocumentArchiveEditor, readArchive } from "../../src/sdk.js";
import { parseDocxArguments } from "../../src/command.js";
import { textContext, textFixture, w } from "../engine-fixtures/fixtures/text.js";
import { publication } from "../engine-fixtures/fixtures/object-publication.js";

it("executes the documented tracked replacement and preserves its input", async () => {
  const input = await textFixture('<w:p><w:r><w:t>Draft</w:t></w:r></w:p>');
  const env = await publication(input);
  async function command(words: string[]) {
    const stdout: Uint8Array[] = [], stderr: Uint8Array[] = [];
    const result = await createDocxInspectionCommandEngine({ limits: textContext.limits }).execute({
      args: words.map(word => new TextEncoder().encode(word)),
      cwd: "/", signal: textContext.signal, filesystem: env.fs,
      stdin: { [Symbol.asyncIterator]() { return { async next(): Promise<IteratorResult<Uint8Array>> { throw new Error("Unexpected stdin read"); } }; } },
      stdout: { async write(bytes) { stdout.push(bytes); } },
      stderr: { async write(bytes) { stderr.push(bytes); } }
    });
    return { ...result, stdout: Buffer.concat(stdout).toString(), stderr: Buffer.concat(stderr).toString() };
  }
  const help = await command(["help", "text", "replace"]);
  expect(help.exitCode, help.stderr).toBe(0);
  expect(help.stdout).not.toContain("--track-changes true");
  expect(help.stdout).toContain("--track-changes  switch (no value)");
  expect(help.stdout).toContain("--bold  boolean");
  expect(help.stdout).toContain("--italic  boolean");
  expect(help.stdout.split("\n").every(line => line.length <= 140)).toBe(true);

  const example = help.stdout.split("Example:\n")[1]!.split("\n\n")[0]!;
  const words = example.split("\\\n").join("").trim().split(" ").filter(Boolean);
  expect(words.shift()).toBe("docx");
  const invocation = parseDocxArguments(words.map(word => new TextEncoder().encode(word)));
  expect(invocation.options).toMatchObject({ trackChanges: true, first: true, author: "Ada", timestamp: "2026-04-03T02:01:00Z", output: "/out/reviewed.docx" });
  const result = await command(words);
  expect(result.exitCode, result.stderr).toBe(0);
  const output = await readFuseFile(env.backing, "/out/reviewed.docx");
  const archive = await readArchive(output, textContext);
  const xml = new DocumentArchiveEditor(archive).xml("word/document.xml");
  const paragraph = xml.root.children[0]!.children[0]!;
  const revisions = paragraph.children.filter(node => node.namespace === w && ["del", "ins"].includes(node.localName));
  expect(revisions.map(node => node.localName)).toEqual(["del", "ins"]);
  for (const revision of revisions) {
    expect(revision.attributes.find(attr => attr.namespace === w && attr.localName === "author")?.value).toBe("Ada");
    expect(revision.attributes.find(attr => attr.namespace === w && attr.localName === "date")?.value).toBe("2026-04-03T02:01:00Z");
    expect(revision.attributes.find(attr => attr.namespace === w && attr.localName === "id")?.value).toBeDefined();
  }
  expect(revisions[0]!.children[0]!.children[0]).toMatchObject({ namespace: w, localName: "delText", content: [{ kind: "text", text: "Draft" }] });
  expect(revisions[1]!.children[0]!.children[0]).toMatchObject({ namespace: w, localName: "t", content: [{ kind: "text", text: "Final" }] });
  expect(await readFuseFile(env.backing, "/input.docx")).toEqual(input);
});

it.each(["true", "false"])("retains explicit %s values for replacement formatting flags", value => {
  const args = ["text", "replace", "input.docx", "--find", "Draft", "--with", "Final", "--first", "--output", "reviewed.docx", "--bold", value, "--italic", value];
  expect(parseDocxArguments(args.map(word => new TextEncoder().encode(word))).options).toMatchObject({ bold: value === "true", italic: value === "true" });
});
