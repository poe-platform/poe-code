import { readFuseFile, statFusePath, writeFuseFile } from "@poe-code/safe-fs/core";
import { expect, it } from "vitest";
import { createDocxInspectionCommandEngine } from "../../src/sdk.js";
import { textContext, textFixture, w } from "../engine-fixtures/fixtures/text.js";
import { readPackage } from "../engine-fixtures/assertions.js";
import { publication } from "../engine-fixtures/fixtures/object-publication.js";

const header = '<w:headerReference w:type="default" r:id="header"/>';
const footer = '<w:footerReference w:type="default" r:id="footer"/>';
const type = '<w:type w:val="continuous"/>';
const size = '<w:pgSz w:w="12240" w:h="15840"/>';
const fixture = (properties: string) => textFixture(`<w:p/><w:sectPr>${properties}</w:sectPr>`, {
  header: { kind: "header", xml: `<w:hdr xmlns:w="${w}"><w:p/></w:hdr>` },
  footer: { kind: "footer", xml: `<w:ftr xmlns:w="${w}"><w:p/></w:ftr>` }
});

async function command(env: Awaited<ReturnType<typeof publication>>, args: string[]) {
  let stdout = "", stderr = "";
  const result = await createDocxInspectionCommandEngine({ limits: textContext.limits }).execute({
    args: args.map(arg => new TextEncoder().encode(arg)), cwd: "/", signal: textContext.signal,
    filesystem: env.fs, stdin: { async *[Symbol.asyncIterator]() {} },
    stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
  });
  return { ...result, stdout, stderr };
}

it("reports invalid section order through docx validate", async () => {
  const env = await publication(await fixture(type + header + footer + size));
  const result = await command(env, ["validate", "/input.docx", "--json"]);
  expect(result.exitCode).toBe(1);
  expect(result.stdout).toContain("Section properties are out of order");
});

it.each(["in-place", "new output", "existing output"])("rejects invalid XML without changing %s", async mode => {
  const input = await fixture(header + footer + type + size);
  const env = await publication(input);
  const replacement = readPackage(await fixture(type + header + footer + size)).get("word/document.xml")!;
  await writeFuseFile(env.backing, "/replacement.xml", replacement);
  const existing = new TextEncoder().encode("Existing destination must survive");
  if (mode === "existing output") await writeFuseFile(env.backing, "/out/result.docx", existing);
  const result = await command(env, ["xml", "set", "/input.docx", "--part", "/word/document.xml", "--file", "/replacement.xml",
    ...(mode === "in-place" ? ["--in-place"] : ["-o", "/out/result.docx"]),
    ...(mode === "existing output" ? ["--force"] : [])]);
  expect(result.exitCode).toBe(1);
  expect(result.stderr).toContain("section-order");
  expect(await readFuseFile(env.backing, "/input.docx")).toEqual(input);
  if (mode === "existing output") expect(await readFuseFile(env.backing, "/out/result.docx")).toEqual(existing);
  else await expect(statFusePath(env.backing, "/out/result.docx")).rejects.toMatchObject({ code: "ENOENT" });
});

it.each([header + footer, footer + header])("validates and preserves valid reference order: %s", async references => {
  const input = await fixture(references + '<w:footnotePr/><w:endnotePr/>' + type + size);
  const env = await publication(input);
  const validation = await command(env, ["validate", "/input.docx", "--json"]);
  expect(validation.exitCode, validation.stderr).toBe(0);
  const xml = readPackage(input).get("word/document.xml")!;
  await writeFuseFile(env.backing, "/replacement.xml", xml);
  const result = await command(env, ["xml", "set", "/input.docx", "--part", "/word/document.xml", "--file", "/replacement.xml", "-o", "/out/result.docx"]);
  expect(result.exitCode, result.stderr).toBe(0);
  expect(readPackage(await readFuseFile(env.backing, "/out/result.docx")).get("word/document.xml")).toEqual(xml);
  expect(await readFuseFile(env.backing, "/input.docx")).toEqual(input);
});
