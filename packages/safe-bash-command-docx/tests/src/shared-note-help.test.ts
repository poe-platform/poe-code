import { expect, it } from "vitest";
import { readFuseFile, removeFusePath, writeFuseFile } from "@poe-code/safe-fs/core";
import { toByteSource } from "safe-bash-contracts/io";
import { createDocxCommand } from "../../src/index.js";
import { DocumentArchiveEditor, inspectDocumentNotes, readArchive } from "../../src/sdk.js";
import { publication } from "../engine-fixtures/fixtures/object-publication.js";
import { run, textContext, textFixture, w } from "../engine-fixtures/fixtures/text.js";

it("executes the shared-note help example only with explicit shared intent", async () => {
  const reference = '<w:r><w:footnoteReference w:id="1"/></w:r>';
  const input = await textFixture(`<w:p>${run("First")}${reference}${run("Second")}${reference}</w:p>`, {
    footnotes: { kind: "footnotes", xml: `<w:footnotes xmlns:w="${w}">
<w:footnote w:type="separator" w:id="-1"><w:p><w:r><w:separator/></w:r></w:p></w:footnote>
<w:footnote w:type="continuationSeparator" w:id="0"><w:p><w:r><w:continuationSeparator/></w:r></w:p></w:footnote>
<w:footnote w:id="1"><w:p><w:r><w:footnoteRef/></w:r>${run("Original")}</w:p></w:footnote>
</w:footnotes>` }
  });
  const env = await publication(input);
  const command = createDocxCommand();
  async function execute(args: string[]) {
    let stdout = "", stderr = "";
    const result = await command.execute({ command: "docx", args, fs: env.fs, cwd: "/", env: {},
      stdin: toByteSource(""), signal: textContext.signal,
      stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } } });
    return { ...result, stdout, stderr };
  }
  const help = await execute(["help", "notes", "set"]);
  expect(help.exitCode, help.stderr).toBe(0);
  expect(help.stdout).not.toContain("--shared true");
  expect(help.stdout).toContain("--shared  switch (no value)");
  const example = help.stdout.split("\n").map(line => line.trim()).find(line => line.startsWith("docx notes set input.docx"));
  expect(example).toBe("docx notes set input.docx --kind footnote --note 1 --shared --text Revised -o updated.docx");
  const words = example!.split(" ").slice(1);
  const beforeNotes = await inspectDocumentNotes(input, { operation: "notes.list", options: {} }, textContext);
  expect(beforeNotes.items).toHaveLength(1);
  expect(beforeNotes.items[0]!.references).toHaveLength(2);

  const sentinel = new TextEncoder().encode("Existing output");
  await writeFuseFile(env.backing, "/updated.docx", sentinel);
  const refused = await execute([...words.filter(word => word !== "--shared"), "--force", "--json"]);
  expect(refused.exitCode, refused.stderr).toBe(1);
  expect(refused.stdout).toContain("ambiguous-selection");
  expect(await readFuseFile(env.backing, "/updated.docx")).toEqual(sentinel);
  expect(await readFuseFile(env.backing, "/input.docx")).toEqual(input);
  await removeFusePath(env.backing, "/updated.docx");

  const updated = await execute(words);
  expect(updated.exitCode, updated.stderr).toBe(0);
  expect(updated.stderr).toBe("");
  expect(await readFuseFile(env.backing, "/input.docx")).toEqual(input);
  const output = await readFuseFile(env.backing, "/updated.docx");
  const afterNotes = await inspectDocumentNotes(output, { operation: "notes.list", options: {} }, textContext);
  expect(afterNotes.items).toHaveLength(1);
  expect(afterNotes.items[0]).toMatchObject({ id: 1, text: "Revised" });
  expect(afterNotes.items[0]!.references.map(reference => reference.positions))
    .toEqual(beforeNotes.items[0]!.references.map(reference => reference.positions));
  const before = await readArchive(input, textContext), after = await readArchive(output, textContext);
  expect(after.members.map(member => member.name)).toEqual(before.members.map(member => member.name));
  for (const member of before.members) {
    const actual = after.members.find(candidate => candidate.name === member.name)!.bytes;
    if (member.name !== "word/footnotes.xml") expect(actual).toEqual(member.bytes);
  }
  const beforeXml = new DocumentArchiveEditor(before).xml("word/footnotes.xml");
  const afterXml = new DocumentArchiveEditor(after).xml("word/footnotes.xml");
  expect(afterXml.root.children).toHaveLength(3);
  expect(afterXml.root.children.slice(0, 2)).toEqual(beforeXml.root.children.slice(0, 2));
  expect(afterXml.root.children[2]!.children[0]!.children).toMatchObject([
    { namespace: w, localName: "r", children: [{ namespace: w, localName: "footnoteRef" }] },
    { namespace: w, localName: "r", children: [{ namespace: w, localName: "t", content: [{ kind: "text", text: "Revised" }] }] }
  ]);
});
