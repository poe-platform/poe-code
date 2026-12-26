import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {readFileSync} from "node:fs";
import test from "node:test";
import {unzipSync} from "fflate";
import {readFuseFile} from "@poe-code/safe-fs/runtime-core";
import {RustWasmBash} from "./index.js";

const sentinel = Buffer.from("spreadsheet-style-output-sentinel\n");
const canonical = readFileSync(new URL("../tests/fixtures/ssconvert-canonical-defaults.gnumeric", import.meta.url));
const command = "ssconvert -I Gnumeric_XmlIO:sax -T Gnumeric_Excel:xlsx /input.gnumeric /output.xlsx";
const decode = value => value.replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&");
const attrs = text => Object.fromEntries([...text.matchAll(/([\w:]+)="([^"]*)"/g)].map(([, key, value]) => [key, decode(value)]));

function projection(bytes) {
  const zip = unzipSync(bytes);
  const sheet = Buffer.from(zip["xl/worksheets/sheet1.xml"]).toString();
  const styles = Buffer.from(zip["xl/styles.xml"]).toString();
  const formats = new Map([[0, "General"], [2, "0.00"], [4, "#,##0.00"], [10, "0.00%"]]);
  for (const [, tag] of styles.matchAll(/<numFmt\b([^>]*)\/>/g)) {
    const a = attrs(tag); formats.set(+a.numFmtId, a.formatCode);
  }
  const xfs = [...styles.match(/<cellXfs\b[^>]*>([\s\S]*?)<\/cellXfs>/)[1].matchAll(/<xf\b([^>]*)/g)].map(([, tag]) => attrs(tag));
  const columns = [...sheet.matchAll(/<col\b([^>]*)\/>/g)].map(([, tag]) => attrs(tag));
  const rows = [...sheet.matchAll(/<row\b([^>]*)/g)].map(([, tag]) => attrs(tag));
  const cells = new Map([...sheet.matchAll(/<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)].map(([, tag, content]) => {
    const a = attrs(tag); return [a.r, {...a, content: content ?? ""}];
  }));
  return {sheet, styles, cells, zip, style(row, col, ref) {
    const cell = cells.get(ref);
    const axis = rows.find(r => +r.r === row);
    const column = columns.find(c => +c.min <= col && +c.max >= col);
    // Explicit cells default to XF 0; axis defaults style unallocated blanks.
    const id = cell ? (cell.s ?? 0) : (axis?.s ?? column?.style ?? 0);
    return xfs[+id];
  }, format(row, col, ref) {return formats.get(+this.style(row, col, ref).numFmtId);}};
}

async function convert(input, check, limits) {
  const shell = new RustWasmBash({forceNative: true, cwd: "/", files: {
    "/input.gnumeric": input, "/output.xlsx": sentinel,
  }});
  try {
    assert.equal(shell.companionFactory, null);
    const result = await shell.exec(command, limits ? {limits} : undefined);
    await check(result, Buffer.from(await readFuseFile(shell.fs, "/output.xlsx")));
    assert.deepEqual(Buffer.from(await readFuseFile(shell.fs, "/input.gnumeric")), Buffer.from(input));
    assert.equal(shell._companion, null);
  } finally {await shell.dispose();}
}

function workbook(regions, cells = "") {
  return Buffer.from(`<gnm:Workbook xmlns:gnm="http://www.gnumeric.org/v10.dtd"><gnm:SheetNameIndex><gnm:SheetName gnm:Cols="256" gnm:Rows="65536">Audit</gnm:SheetName></gnm:SheetNameIndex><gnm:Sheets><gnm:Sheet><gnm:Name>Audit</gnm:Name><gnm:Styles>${regions.map(([r1, c1, r2, c2, format]) => `<gnm:StyleRegion startRow="${r1}" startCol="${c1}" endRow="${r2}" endCol="${c2}"><gnm:Style Format="${format}"/></gnm:StyleRegion>`).join("")}</gnm:Styles><gnm:Cells>${cells}</gnm:Cells></gnm:Sheet></gnm:Sheets></gnm:Workbook>`);
}

test("ssconvert canonical Gnumeric defaults stay sparse through Rust-WASM", async () => {
  assert.equal(createHash("sha256").update(canonical).digest("hex"), "60db64ade792ca48b51af3376ec0e2cba8fdc0df8c16d4adc4480f6490f2a781");
  await convert(canonical, (result, bytes) => {
    assert.deepEqual([result.exitCode, result.stdout, result.stderr], [0, "", ""]);
    assert.ok(bytes.length < 16_384, `${bytes.length} bytes`);
    const p = projection(bytes);
    assert.equal(p.cells.size, 5);
    for (const [ref, value] of [["A1", "12.5"], ["B1", "-12.5"], ["C1", "0"], ["E1", "7"]]) {
      assert.ok(p.cells.get(ref).content.includes(`<v>${value}</v>`), ref);
    }
    assert.match(p.cells.get("D1").content, /<t>item<\/t>/);
    for (let col = 1; col <= 4; col++) assert.equal(p.format(1, col, `${"ABCD"[col - 1]}1`), '0.000;[Red](0.000);"zero";"text:"@');
    for (const [row, col, ref] of [[1, 5, "E1"], [2, 1, "A2"], [65536, 256, "IV65536"]]) assert.equal(p.format(row, col, ref), "General");
    const fonts = [...p.styles.match(/<fonts\b[^>]*>([\s\S]*?)<\/fonts>/)[1].matchAll(/<font>([\s\S]*?)<\/font>/g)].map(([, font]) => font);
    const defaultStyle = p.style(2, 1, "A2");
    assert.match(fonts[+defaultStyle.fontId], /<name val="Sans"/);
    assert.match(fonts[+defaultStyle.fontId], /<sz val="10"/);
    assert.deepEqual(p.style(1, 5, "E1"), defaultStyle);
    assert.deepEqual(p.style(65536, 256, "IV65536"), defaultStyle);
    assert.match(Buffer.from(p.zip["xl/workbook.xml"]).toString(), /name="Audit"/);
  });
});

test("ssconvert preserves sparse axes, finite styled blanks, existing values and last-region overrides", async () => {
  for (const reverse of [false, true]) {
    const axes = [[0, 1, 65535, 1, "0.00"], [2, 0, 3, 255, "0.00%"]];
    if (reverse) axes.reverse();
    const input = workbook([[0, 0, 65535, 255, "General"], ...axes,
      [2, 1, 2, 2, "General"], [4, 3, 5, 4, "0.0000"], [5, 4, 5, 4, "0.00000"]],
      '<gnm:Cell Row="2" Col="1" ValueType="40">7</gnm:Cell><gnm:Cell Row="0" Col="1" ValueType="40">12.5</gnm:Cell>');
    await convert(input, (result, bytes) => {
      assert.deepEqual([result.exitCode, result.stdout, result.stderr], [0, "", ""]);
      assert.ok(bytes.length < 16_384);
      const p = projection(bytes);
      assert.ok(p.cells.size < 16, `${p.cells.size} cells`);
      for (const [row, col, ref, expected] of [[1, 2, "B1", "0.00"], [65536, 2, "B65536", "0.00"],
        [3, 1, "A3", "0.00%"], [3, 2, "B3", "General"], [3, 256, "IV3", "0.00%"],
        [3, 3, "C3", "General"],
        [4, 2, "B4", reverse ? "0.00" : "0.00%"],
        [5, 4, "D5", "0.0000"], [5, 5, "E5", "0.0000"], [6, 4, "D6", "0.0000"], [6, 5, "E6", "0.00000"],
        [65536, 256, "IV65536", "General"]]) assert.equal(p.format(row, col, ref), expected, ref);
      assert.match(p.cells.get("B3").content, /<v>7<\/v>/);
      assert.match(p.cells.get("B1").content, /<v>12.5<\/v>/);
    });
  }
});

test("ssconvert sparse nondefault columns preserve uncovered General cells", async () => {
  await convert(workbook([[0, 2, 65535, 4, "0.00"]]), (result, bytes) => {
    assert.deepEqual([result.exitCode, result.stdout, result.stderr], [0, "", ""]);
    assert.ok(bytes.length < 16_384);
    const p = projection(bytes);
    assert.equal(p.cells.size, 0);
    assert.match(p.sheet, /<dimension ref="A1:E65536"\/>/);
    for (const [row, col, ref, expected] of [[1, 1, "A1", "General"], [1, 3, "C1", "0.00"],
      [65536, 5, "E65536", "0.00"], [65536, 6, "F65536", "General"]]) assert.equal(p.format(row, col, ref), expected, ref);
  });
});

test("ssconvert promotes partitioned nondefault styles without changing uncovered cells", async () => {
  await convert(workbook([[1, 0, 65535, 255, "0.00"]],
    '<gnm:Cell Row="0" Col="0" ValueType="40">12.5</gnm:Cell>'), (result, bytes) => {
    assert.deepEqual([result.exitCode, result.stdout, result.stderr], [0, "", ""]);
    const p = projection(bytes);
    assert.equal(p.cells.size, 1);
    for (const [row, col, ref, expected] of [[1, 1, "A1", "General"], [1, 256, "IV1", "General"],
      [2, 1, "A2", "0.00"], [65536, 256, "IV65536", "0.00"]]) assert.equal(p.format(row, col, ref), expected, ref);
    assert.match(p.cells.get("A1").content, /<v>12.5<\/v>/);
  });
});

test("ssconvert canonical defaults also fit a smaller caller byte budget", async () => {
  await convert(canonical, (result, bytes) => {
    assert.deepEqual([result.exitCode, result.stdout, result.stderr], [0, "", ""]);
    assert.equal(projection(bytes).cells.size, 5);
  }, {maxInputBytes: 16_384});
});

test("ssconvert refuses expensive finite regions and preserves the destination", async () => {
  await convert(workbook([[1, 1, 20000, 200, "0.0000"]]), (result, bytes) => {
    assert.equal(result.exitCode, 1);
    assert.match(result.stderr, /style range exceeds byte limit/);
    assert.deepEqual(bytes, sentinel);
  });
});

// These historical production snapshots materialized whole columns and used
// the first region for blank cells. Independently check the corrected semantics
// before accepting their compact XLSX expectations.
for (const [fixture, names] of [
  ["ssconvert-gnumeric-styles-production.json", ["diagonal:modern-replace:xlsx"]],
  ["ssconvert-xlsx-conditional-production.json", ["range:2:xlsx", "overlap:false:0:xlsx"]],
  ["ssconvert-xlsx-validation-production.json", ["range:2:xlsx", "overlap:false:0:xlsx"]],
]) {
  const cases = JSON.parse(readFileSync(new URL(`../tests/fixtures/${fixture}`, import.meta.url))).cases;
  for (const name of names) test(`ssconvert sparse Gnumeric styles retain metadata: ${fixture} ${name}`, async () => {
    const recorded = cases.find(c => c.name === name);
    await convert(Buffer.from(recorded.inputHex["source.xml"], "hex"), (result, bytes) => {
      assert.deepEqual([result.exitCode, result.stdout, result.stderr], [0, "", ""]);
      assert.ok(bytes.length < 16_384);
      const p = projection(bytes);
      if (name.startsWith("range:")) {
        assert.equal(p.cells.size, 0);
        assert.match(p.sheet, /<dimension ref="A1:A65536"\/>/);
        if (fixture.includes("conditional")) {
          assert.match(p.sheet, /<conditionalFormatting sqref="A1:A65536"/);
          assert.match(p.sheet, /<formula>1<\/formula>/);
          assert.match(p.styles, /FFFF0000/);
        } else {
          assert.match(p.sheet, /<dataValidation\b[^>]*sqref="A1:A65536"/);
          assert.match(p.sheet, /<formula1>1<\/formula1><formula2>9<\/formula2>/);
        }
      } else if (name.startsWith("overlap:")) {
        for (const [row, ref] of [[2, "A2"], [3, "A3"]]) assert.deepEqual(p.style(row, 1, ref), p.style(4, 1, "A4"));
        assert.notEqual(p.style(2, 1, "A2").fontId, p.style(1, 1, "A1").fontId);
        assert.match(p.styles, /<b val="1"\/>/);
      } else {
        for (const [row, col, ref] of [[1, 2, "B1"], [2, 1, "A2"], [2, 2, "B2"]]) assert.deepEqual(p.style(row, col, ref), p.style(1, 1, "A1"));
        assert.match(p.styles, /FF0000FF/);
        assert.doesNotMatch(p.styles, /FFFF0000/);
      }
    });
  });
}
