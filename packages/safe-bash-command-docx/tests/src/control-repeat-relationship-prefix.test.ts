import { Volume } from "memfs";
import { expect, it } from "vitest";
import { readArchive } from "safe-bash-docx-engine/archive";
import { writeArchive } from "safe-bash-docx-engine/archive-write";
import { createDocxInspectionCommandEngine } from "../../src/inspection-command.js";
import { readPackage, xmlStructure } from "../engine-fixtures/assertions.js";
import { r, textContext, textFixture, w } from "../engine-fixtures/fixtures/text.js";
import { streamingFixture } from "../fixtures/streaming-filesystem.js";

it.each(["controls", "template"])("%s expands prefixed hyperlink relationships through the published engine", async group => {
  const input = await textFixture('<w:sdt xmlns:v="http://schemas.microsoft.com/office/word/2012/wordml"><w:sdtPr><w:tag w:val="items"/><v:repeatingSection/></w:sdtPr><w:sdtContent><w:sdt><w:sdtPr><v:repeatingSectionItem/></w:sdtPr><w:sdtContent><w:p><w:hyperlink r:id="link" w:tooltip="Visit harbor"><w:r><w:rPr><w:b/></w:rPr><w:t>Harbor</w:t></w:r></w:hyperlink></w:p></w:sdtContent></w:sdt></w:sdtContent></w:sdt>');
  const archive = await readArchive(input, textContext);
  const namespace = "http://schemas.openxmlformats.org/package/2006/relationships";
  const relationships = `<pkg:Relationships xmlns:pkg="${namespace}" xmlns:retained="urn:retained"><pkg:Relationship Id="link" Type="${r}/hyperlink" Target="https://example.test/harbor?a=1&amp;b=2" TargetMode="External"/><pkg:Relationship Id="orphan" Type="${r}/hyperlink" Target="https://example.test/unused" TargetMode="External"/></pkg:Relationships>`;
  const volume = Volume.fromJSON({ "/input": "", "/records.json": '[{"values":[]},{"values":[]}]', "/out": "", "/err": "" });
  await writeArchive({ ...archive, members: archive.members.map(member => member.name === "word/_rels/document.xml.rels"
    ? { ...member, bytes: new TextEncoder().encode(relationships) } : member) },
  { async write(bytes) { volume.appendFileSync("/input", bytes); } }, { order: "input", compression: "store" }, textContext);
  const original = volume.readFileSync("/input") as Buffer;
  const result = await createDocxInspectionCommandEngine({ limits: textContext.limits }).execute({
    args: [group, group === "controls" ? "repeat" : "apply", "/input", ...(group === "controls" ? ["--control", "1"] : []), "--data-file", "/records.json", "--output", "-"].map(value => new TextEncoder().encode(value)),
    cwd: "/", signal: textContext.signal,
    filesystem: streamingFixture(async function* (path) { yield new Uint8Array(volume.readFileSync(path) as Buffer); }),
    stdin: { async *[Symbol.asyncIterator]() {} },
    stdout: { async write(bytes) { volume.appendFileSync("/out", bytes); } },
    stderr: { async write(bytes) { volume.appendFileSync("/err", bytes); } }
  });
  expect(result.exitCode, volume.readFileSync("/err", "utf8") as string).toBe(0);
  expect(volume.readFileSync("/input")).toEqual(original);
  const saved = readPackage(volume.readFileSync("/out") as Buffer);
  const before = xmlStructure(new TextEncoder().encode(relationships)).children[0]!;
  const after = xmlStructure(saved.get("word/_rels/document.xml.rels")!).children[0]!;
  if (typeof before === "string" || typeof after === "string") throw new Error("Expected relationship roots");
  expect(after.name).toBe(before.name);
  expect(after.children.slice(0, 2)).toEqual(before.children);
  const additions = after.children.slice(2);
  expect(additions).toHaveLength(2);
  const ids = additions.map(edge => {
    if (typeof edge === "string") throw new Error("Expected a relationship element");
    expect(edge.name).toBe(`{${namespace}}Relationship`);
    expect(edge.attributes).toMatchObject({ "{}Type": `${r}/hyperlink`, "{}Target": "https://example.test/harbor?a=1&b=2", "{}TargetMode": "External" });
    return edge.attributes["{}Id"];
  });
  expect(new Set(ids).size).toBe(2);
  expect(ids).not.toContain("link");
  const nodes = [xmlStructure(saved.get("word/document.xml")!)];
  const links = [];
  while (nodes.length) {
    const node = nodes.pop()!;
    if (node.name === `{${w}}hyperlink`) links.push(node);
    for (const child of node.children) if (typeof child !== "string") nodes.push(child);
  }
  expect(links).toHaveLength(2);
  expect(links.map(link => link.attributes[`{${r}}id`]).sort()).toEqual(ids.sort());
  const expectedLink = xmlStructure(new TextEncoder().encode(`<w:hyperlink xmlns:w="${w}"><w:r><w:rPr><w:b/></w:rPr><w:t>Harbor</w:t></w:r></w:hyperlink>`)).children[0]!;
  if (typeof expectedLink === "string") throw new Error("Expected a hyperlink element");
  for (const link of links) {
    expect(link.attributes[`{${w}}tooltip`]).toBe("Visit harbor");
    expect(link.children).toEqual(expectedLink.children);
  }
  for (const [name, bytes] of readPackage(original)) if (!["word/document.xml", "word/_rels/document.xml.rels"].includes(name)) expect(Buffer.compare(saved.get(name)!, bytes), name).toBe(0);
});
