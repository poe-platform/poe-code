import { readFileSync } from "node:fs";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { expect, it, onTestFinished } from "vitest";
import { DocumentBudget, editDocumentControls, executeDocumentBatch, inspectDocumentControls, readArchive, validateDocumentArchive } from "safe-bash-docx-engine";
import { createDocxInspectionCommandEngine } from "../../src/inspection-command.js";
import { textContext, textFixture, run, table, w } from "../engine-fixtures/fixtures/text.js";

const original = new Uint8Array(readFileSync(new URL("../../../safe-bash-docx-engine/tests/fixtures/apache-poi-cursor-control/Bug55142.docx", import.meta.url)));
const encode = (value: string) => new TextEncoder().encode(value);
const start = '<w:bookmarkStart w:id="0" w:name="_GoBack"/>';
const end = '<w:bookmarkEnd w:id="0"/>';
const control = (content: string, properties = "") => `<w:sdt><w:sdtPr><w:id w:val="123"/>${properties}</w:sdtPr><w:sdtContent>${content}</w:sdtContent></w:sdt>`;

async function fill(input: Uint8Array, route: string, ordinal: number, failure?: string) {
  const filesystem = createMemoryFuseFileSystem();
  onTestFinished(() => filesystem.destroy());
  await writeFuseFile(filesystem, "/input.docx", input);
  await writeFuseFile(filesystem, "/output.docx", encode("Existing output"));
  const signal = failure === "cancelled" ? AbortSignal.abort() : textContext.signal;
  const context = { signal, filesystem, encoding: { order: "input", compression: "store" } as const, budget: new DocumentBudget(failure === "work" ? { work: 1 } : failure === "output" ? { serializedOutput: 1 } : {}, signal) };
  const args = { control: ordinal, text: "Ready" }, options = { output: "/output.docx", force: true };
  let error: unknown;
  let exitCode: number | undefined;
  let stdout = "";
  try {
    if (route === "cli") {
      let out = "", err = "";
      const result = await createDocxInspectionCommandEngine().execute({
        args: ["controls", "set", "/input.docx", "--control", String(ordinal), "--text", "Ready", "-o", "/output.docx", "--force", "--json",
          ...(failure === "work" || failure === "output" ? ["--limit", `${failure === "work" ? "work" : "serializedOutput"}=1`] : [])].map(encode),
        cwd: "/", signal, filesystem, stdin: { async *[Symbol.asyncIterator]() {} },
        stdout: { async write(bytes) { out += new TextDecoder().decode(bytes); } },
        stderr: { async write(bytes) { err += new TextDecoder().decode(bytes); } }
      });
      exitCode = result.exitCode;
      stdout = out;
      if (result.exitCode) error = out ? JSON.parse(out).errors[0] : { code: failure, message: err };
    } else if (route === "sdk") await editDocumentControls(input, { ...args, ...options }, context);
    else await executeDocumentBatch(input, { version: 1, operations: [
      { operation: "controls.set", arguments: args },
      ...(failure === "late" ? [{ operation: "controls.set", arguments: { control: 999, text: "Fail" } }] : [])
    ] }, options, context);
  } catch (caught) { error = caught; }
  expect(await readFuseFile(filesystem, "/input.docx")).toEqual(input);
  return { error, exitCode, stdout, bytes: await readFuseFile(filesystem, "/output.docx") };
}

it.each(["cli", "sdk", "batch"])("fills the real table-cell cursor control through %s, preserving all other XML and parts", async route => {
  const before = original.slice();
  const result = await fill(original, route, 8);
  expect(result.error).toBeUndefined();
  const context = { signal: textContext.signal };
  expect(validateDocumentArchive(await readArchive(result.bytes, context)).valid).toBe(true);
  const controls = await inspectDocumentControls(original, {}, context);
  const afterControls = await inspectDocumentControls(result.bytes, {}, context);
  expect(afterControls.items.map(({ location: _location, ...item }) => item)).toEqual(controls.items.map(({ location: _location, ...item }, i) => i === 7 ? { ...item, value: "Ready" } : item));
  const after = await readArchive(result.bytes, context);
  for (const member of (await readArchive(original, context)).members) {
    const output = after.members.find(item => item.name === member.name)!.bytes;
    if (member.name !== "word/document.xml") expect(output, member.name).toEqual(member.bytes);
    else {
      const xml = new TextDecoder().decode(member.bytes), actual = new TextDecoder().decode(output);
      const identity = 'w:val="-1111809939"';
      const contentStart = xml.indexOf("<w:sdtContent>", xml.indexOf(identity));
      const contentEnd = xml.indexOf("</w:sdtContent>", contentStart) + "</w:sdtContent>".length;
      expect(contentStart).toBeGreaterThan(0);
      expect(actual.slice(0, contentStart)).toBe(xml.slice(0, contentStart));
      expect(actual.endsWith(xml.slice(contentEnd))).toBe(true);
      expect(actual).not.toContain('w:name="_GoBack"');
    }
  }
  expect(original).toEqual(before);
});

for (const route of ["cli", "sdk", "batch"]) it.each([false, true])(`fills a cursor inside a nested table cell through ${route} (strict=%s)`, async strict => {
  const input = await textFixture(table([table([`<w:p>${control(run("Old") + start + end + run("tail"))}</w:p>`]) + "<w:p/>"]), {}, strict);
  const result = await fill(input, route, 1);
  expect(result.error).toBeUndefined();
  expect((await inspectDocumentControls(result.bytes, {}, textContext)).items[0]!.value).toBe("Ready");
});

const unsafe: [string, string, string?, string?][] = [
  ["named", start.replace("_GoBack", "Keep") + end],
  ["nonempty", start + run("Keep") + end],
  ["crossing", start + '<w:bookmarkStart w:id="1" w:name="Other"/>' + end + '<w:bookmarkEnd w:id="1"/>'],
  ["nonempty marker", start.replace("/>", ">" + run("Keep") + "</w:bookmarkStart>") + end],
  ["start only", start], ["end only", end], ["reversed", end + start], ["duplicate", start + end + end],
  ["outside end", start, end], ["outside start", end, "", start],
  ["nested control", control(run("Nested") + start + end)],
  ["revision", `<w:ins w:id="1" w:author="Ada">${start}${end}${run("Revision")}</w:ins>`],
  ["field", `<w:fldSimple w:instr="AUTHOR">${start}${end}${run("Cached")}</w:fldSimple>`],
  ["hyperlink reference", start + end, `<w:hyperlink w:anchor="_GoBack">${run("Jump")}</w:hyperlink>`],
  ["REF reference", start + end, `<w:fldSimple w:instr=" REF _GoBack ">${run("Cached")}</w:fldSimple>`],
  ["PAGEREF reference", start + end, `<w:fldSimple w:instr=" PAGEREF _GoBack ">${run("Cached")}</w:fldSimple>`],
  ["split field reference", start + end, '<w:r><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:instrText> REF _Go</w:instrText></w:r><w:r><w:instrText>Back </w:instrText></w:r><w:r><w:fldChar w:fldCharType="end"/></w:r>']
];
for (const route of ["cli", "sdk", "batch"]) it.each(unsafe)(`refuses %s through ${route} without replacing existing output`, async (_label, markers, suffix = "", prefix = "") => {
  const input = await textFixture(table([`<w:p>${prefix}${control(run("Old") + markers)}${suffix}</w:p>`]));
  const before = input.slice(), result = await fill(input, route, 1);
  expect(result.error).toMatchObject({ code: expect.stringMatching(/^(unsupported-edit|invalid-package)$/) });
  expect(result.bytes).toEqual(encode("Existing output"));
  expect(input).toEqual(before);
});

it.each(['<w:lock w:val="contentLocked"/>', '<w:dataBinding w:storeItemID="{11111111-2222-3333-4444-555555555555}" w:xpath="/root/value"/>'])("retains protected control %s", async properties => {
  const input = await textFixture(`<w:p>${control(run("Old") + start + end, properties)}</w:p>`);
  expect((await fill(input, "sdk", 1)).error).toMatchObject({ code: "unsupported-edit" });
});

it("checks references in other parts", async () => {
  const input = await textFixture(`<w:p>${control(run("Old") + start + end)}</w:p>`, {
    header: { kind: "header", xml: `<w:hdr xmlns:w="${w}"><w:p><w:hyperlink w:anchor="_GoBack">${run("Jump")}</w:hyperlink></w:p></w:hdr>` }
  });
  expect((await fill(input, "sdk", 1)).error).toMatchObject({ code: "unsupported-edit" });
});

for (const route of ["cli", "sdk", "batch"]) it.each(["cancelled", "work", "output", ...(route === "batch" ? ["late"] : [])])(`preserves source and existing output on ${route} %s failure`, async failure => {
  const result = await fill(original, route, 8, failure);
  if (route === "cli" && (failure === "work" || failure === "output")) {
    expect(result.exitCode).toBe(4);
    expect(result.stdout).toBe("");
  } else expect(result.error).toMatchObject({ code: failure === "late" ? "missing-selection" : failure === "cancelled" ? "cancelled" : "limit-exceeded" });
  expect(result.bytes).toEqual(encode("Existing output"));
});
