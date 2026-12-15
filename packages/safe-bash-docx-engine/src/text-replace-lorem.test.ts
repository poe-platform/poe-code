import { expect, it } from "vitest";
import { Volume } from "memfs";
import * as docx from "./index.js";
import { paragraph, run, textContext, textFixture } from "../tests/fixtures/text.js";

async function lorem(input: Uint8Array, words?: number, seed = 0) {
  const volume = Volume.fromJSON({ "/output": "" });
  await docx.setDocumentDummyText(input, { paragraph: 1, words, seed, output: "-" }, {
    ...textContext, encoding: { order: "input", compression: "store" }, stdout: { async write(bytes) { volume.appendFileSync("/output", bytes); } }
  });
  const bytes = new Uint8Array(volume.readFileSync("/output") as Buffer);
  const text = (await docx.extractDocumentText(bytes, textContext)).text;
  const xml = new TextDecoder().decode(await docx.getDocumentXml(bytes, textContext, { part: "/word/document.xml", raw: true }) as Uint8Array);
  return { bytes, text, xml };
}

for (const strict of [false, true]) {
  it.each(['<w:tab/>', '<w:br w:type="textWrapping" w:clear="all"/>', '<w:cr/>', '<w:ptab w:alignment="center" w:relativeTo="margin" w:leader="none"/>'])
  (`keeps seeded words intact around %s (strict=${strict})`, async separator => {
    const input = await textFixture(`<w:p><w:r><w:rPr><w:b/></w:rPr><w:t>A</w:t>${separator}<w:t>B</w:t></w:r></w:p>` + paragraph("untouched"), {}, strict);
    for (const seed of [0, 1]) for (const count of [1, 2, 5]) {
      const result = await lorem(input, count, seed);
      const expected = ["amber", "birch", "cedar", "delta", "elm", "fern"].slice(seed, seed + count);
      expect(result.text.split("untouched")[0]!.split(/\s+/u).filter(Boolean)).toEqual(expected);
      expect(result.xml).toContain(separator);
      expect(result.xml).toContain('<w:rPr><w:b/></w:rPr>');
      expect(result.xml).toContain('<w:t>untouched</w:t>');
    }
    let current = input;
    for (let i = 0; i < 3; i++) {
      const result = await lorem(current);
      expect(result.text.split("untouched")[0]!.split(/\s+/u).filter(Boolean)).toEqual(["amber", "birch"]);
      current = result.bytes;
    }
  });
}

it.each([paragraph("AB"), `<w:p>${run("A")}${run("B")}</w:p>`, '<w:p/>', paragraph("  "), paragraph("A\tB"), paragraph("A\nB")])
("retains ordinary and empty paragraph behavior: %s", async body => {
  const result = await lorem(await textFixture(body), 2);
  expect(result.text).toBe("amber birch");
});

it("repairs a split word even when concatenated text already equals the requested word", async () => {
  const result = await lorem(await textFixture('<w:p><w:r><w:t>a</w:t><w:tab/><w:t>mber</w:t></w:r></w:p>'), 1);
  expect(result.text.trim()).toBe("amber");
});

it("keeps words intact across multiple separators and ordinary run boundaries", async () => {
  const input = await textFixture('<w:p>' + run("A") + '<w:r><w:t>B</w:t><w:tab/><w:br/><w:t>C</w:t></w:r>' + run("D") + '<w:r><w:br/><w:t>E</w:t></w:r></w:p>');
  const result = await lorem(input, 3);
  expect(result.text.split(/\s+/u).filter(Boolean)).toEqual(["amber", "birch", "cedar"]);
});

it("preserves fields and relationships outside the selected paragraph", async () => {
  const field = '<w:fldSimple w:instr="PAGE"><w:r><w:t>1</w:t></w:r></w:fldSimple>';
  const input = await textFixture('<w:p><w:r><w:t>A</w:t><w:tab/><w:t>B</w:t></w:r></w:p>' + '<w:p>' + field + '</w:p>');
  const result = await lorem(input, 2);
  expect(result.xml).toContain(field);
  for (const part of ["/_rels/.rels", "/word/_rels/document.xml.rels"]) {
    expect(await docx.getDocumentXml(result.bytes, textContext, { part, raw: true }))
      .toEqual(await docx.getDocumentXml(input, textContext, { part, raw: true }));
  }
});

it.each(["matches", "serializedOutput", "cancelled", "unsupported"] as const)
("leaves source and destination intact on %s refusal", async failure => {
  const control = failure === "unsupported" ? '<w:noBreakHyphen/>' : '<w:tab/>';
  const input = await textFixture(`<w:p><w:r><w:t>A</w:t>${control}<w:t>B</w:t></w:r></w:p>`);
  const original = input.slice();
  const volume = Volume.fromJSON({ "/output": "sentinel" });
  const controller = new AbortController();
  if (failure === "cancelled") controller.abort();
  await expect(docx.setDocumentDummyText(input, {
    paragraph: 1, words: 2, seed: 0, output: "-",
    ...(failure === "matches" || failure === "serializedOutput" ? { limit: [{ name: failure, value: failure === "matches" ? 0 : 1 }] } : {})
  }, {
    ...textContext, signal: controller.signal, encoding: { order: "input", compression: "store" },
    stdout: { async write(bytes) { volume.appendFileSync("/output", bytes); } }
  })).rejects.toMatchObject({ code: failure === "unsupported" ? "unsupported-edit" : failure === "cancelled" ? "cancelled" : "limit-exceeded" });
  expect(input).toEqual(original);
  expect(volume.readFileSync("/output", "utf8")).toBe("sentinel");
});
