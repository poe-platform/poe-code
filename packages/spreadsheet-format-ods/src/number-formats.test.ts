import { expect, it } from "vitest";
import { createZipCodec } from "@poe-code/office-package";
import { defaultSsconvertLimits, type CapabilityContext } from "@poe-code/spreadsheet-engine";
import { createFormattingCapability, renderCellText } from "@poe-code/spreadsheet-engine/formatting";
import { readOdf } from "./odf.js";

const context: CapabilityContext = { signal: new AbortController().signal, own() {},
  environment: { env: {}, locale: "C", timezone: "UTC" }, limits: defaultSsconvertLimits };
const limits = { maxArchiveBytes: 100000, maxEntryBytes: 100000, maxTotalBytes: 100000,
  maxMembers: 10, maxPathBytes: 1024, maxDepth: 32, maxPaxBytes: 10000, maxTextBytes: 100000, chunkSize: 4096 };
const namespaces = 'xmlns:loext="urn:org:documentfoundation:names:experimental:office:xmlns:loext:1.0" xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:table="urn:oasis:names:tc:opendocument:xmlns:table:1.0" xmlns:style="urn:oasis:names:tc:opendocument:xmlns:style:1.0" xmlns:number="urn:oasis:names:tc:opendocument:xmlns:datastyle:1.0"';
const decimal = '<number:number number:decimal-places="2" number:min-integer-digits="1" number:grouping="true"/>';

const cases = [
  { name: "automatic decimals", body: '<number:number number:min-integer-digits="1"/>', value: 12.0775862068965, format: 'General', text: '12.0775862068965' },
  { name: "automatic decimals with default integer digits", body: '<number:number/>', value: 12.0775862068965, format: 'General', text: '12.0775862068965' },
  { name: "explicit integer precision", body: '<number:number number:decimal-places="0" number:min-integer-digits="1"/>', value: 12.0775862068965, format: '0', text: '12' },
  { name: "explicit decimal precision", body: '<number:number number:decimal-places="2" number:min-integer-digits="1"/>', value: 9.60246744345442, format: '0.00', text: '9.60' },
  { name: "percentage without precision", tag: "percentage-style", body: '<number:number/><number:text>%</number:text>', value: .256, format: '0%', text: '26%' },
  { name: "scientific without precision", body: '<number:scientific-number/>', value: 1234.5, format: '0E+00', text: '1E+03' },
  { name: "engineering notation", body: '<number:scientific-number number:decimal-places="2" number:min-decimal-places="1" number:min-integer-digits="1" number:min-exponent-digits="1" number:exponent-interval="3" number:forced-exponent-sign="false"/>', value: 258900, format: '##0.0#E-0', text: '258.9E3' },
  ...[true, false].flatMap(lowercase => [true, false].flatMap(spaces => [314159.265358979, -0.0000314159265358979].map(value => ({
    name: `scientific lowercase=${lowercase} spaces=${spaces} value=${value}`,
    body: `<number:scientific-number number:decimal-places="6" number:min-integer-digits="1" number:min-exponent-digits="1" number:forced-exponent-sign="true" loext:exponent-lowercase="${lowercase}">${spaces ? [-4, -7, -8].map(position => `<number:embedded-text number:position="${position}"> </number:embedded-text>`).join("") : ""}</number:scientific-number>`,
    value, format: spaces ? `0.000" "000" "${lowercase ? "e" : "E"}+" "0` : `0.000000${lowercase ? "e" : "E"}+0`,
    text: `${value < 0 ? "−" : ""}3.141${spaces ? " " : ""}593${spaces ? " " : ""}${lowercase ? "e" : "E"}${value < 0 ? "−" : "+"}${spaces ? " " : ""}5`
  })))),
  { name: "optional decimals", body: '<number:number number:decimal-places="3" number:min-decimal-places="0" number:min-integer-digits="1"/>', value: .5, format: '0.###', text: '0.5' },
  { name: "elapsed minutes", tag: "time-style", attrs: 'number:truncate-on-overflow="false"', body: '<number:minutes number:style="long"/><number:text>:</number:text><number:seconds number:style="long"/>', value: 1.25, format: '[mm]":"ss', text: '1800:00' },
  { name: "fractional seconds", tag: "time-style", body: '<number:minutes number:style="long"/><number:text>:</number:text><number:seconds number:style="long" number:decimal-places="1"/>', value: 0.5, format: 'mm":"ss.0', text: '00:00.0' },
  { name: "elapsed hours", tag: "time-style", attrs: 'number:truncate-on-overflow="false"', body: '<number:hours number:style="long"/><number:text>:</number:text><number:minutes number:style="long"/>', value: 1.25, format: '[hh]":"mm', text: '30:00' },
  { name: "elapsed seconds", tag: "time-style", attrs: 'number:truncate-on-overflow="false"', body: '<number:seconds number:style="long" number:decimal-places="1"/>', value: 0.5, format: '[ss].0', text: '43200.0' },
  { name: "percentage", tag: "percentage-style", body: '<number:number number:decimal-places="0"/><number:text>%</number:text>', value: .256, format: '0%', text: '26%' },
  { name: "decimal percentage", tag: "percentage-style", body: '<number:number number:decimal-places="2"/><number:text>%</number:text>', value: .256, format: '0.00%', text: '25.60%' },
  { name: "literal percent", body: '<number:number/><number:text>%</number:text>', value: .256, format: '0"%"', text: '0%' },
  { name: "default currency", tag: "currency-style", body: '<number:currency-symbol/>' + decimal, value: 1234.5, format: '"$"#,##0.00', text: '$1,234.50' },
  { name: "explicit currency", tag: "currency-style", body: '<number:currency-symbol>€</number:currency-symbol>' + decimal, value: 1234.5, format: '"€"#,##0.00', text: '€1,234.50' },
  ...[-1234.5, 1234.5, 0].map(value => ({ name: `conditional parentheses ${value}`, body: '<number:text>(</number:text>' + decimal + '<number:text>)</number:text><style:map style:condition="value()&gt;=0" style:apply-style-name="positive"/>',
    extra: `<number:number-style style:name="positive">${decimal}</number:number-style>`, value,
    format: '[>=0]#,##0.00;"("#,##0.00")"', text: value < 0 ? '(1,234.50)' : value ? '1,234.50' : '0.00' })),
  ...[-2, 0, 2].map(value => ({ name: `positive negative zero maps ${value}`, tag: "text-style", body: '<number:text-content/><style:map style:condition="value()&gt;0" style:apply-style-name="positive"/><style:map style:condition="value()&lt;0" style:apply-style-name="negative"/><style:map style:condition="value()=0" style:apply-style-name="zero"/>',
    extra: '<number:number-style style:name="positive"><number:number/></number:number-style><number:number-style style:name="negative"><number:text>(</number:text><number:number/><number:text>)</number:text></number:number-style><number:number-style style:name="zero"><number:text>zero</number:text></number:number-style>',
    value, format: 'General;"("0")";"zero";@', text: value < 0 ? '(2)' : value ? '2' : 'zero' })),
  ...["number", "loext"].flatMap(prefix => [-49990, 49990, 0, "memo"].map(value => ({
    name: `${prefix} literal sections ${value}`, tag: "text-style",
    body: `<${prefix}:text>label: </${prefix}:text><number:text-content/><style:map style:condition="value()&gt;0" style:apply-style-name="positive"/><style:map style:condition="value()&lt;0" style:apply-style-name="negative"/><style:map style:condition="value()=0" style:apply-style-name="zero"/>`,
    extra: `<number:number-style style:name="positive"><${prefix}:text> </${prefix}:text><number:number number:grouping="true" number:decimal-places="0"/><number:text> Ft </number:text></number:number-style><number:number-style style:name="negative"><${prefix}:text>-</${prefix}:text><loext:fill-character>_</loext:fill-character><number:number number:grouping="true" number:decimal-places="0"/><number:text> Ft </number:text></number:number-style><number:number-style style:name="zero"><${prefix}:text>zero Ft</${prefix}:text></number:number-style>`,
    value, format: '" "#,##0" Ft ";"-"#,##0" Ft ";"zero Ft";"label: "@',
    text: typeof value === "string" ? "label: memo" : value < 0 ? "-49,990 Ft " : value ? " 49,990 Ft " : 'zero Ft'
  }))),
  { name: "extension literal decorates automatic precision", body: '<loext:text>pre</loext:text><number:number/><loext:text>post</loext:text>', value: 12.5, format: '"pre"0"post"', text: 'pre13post' },
  { name: "mixed fraction", body: '<number:fraction number:min-integer-digits="0" number:min-numerator-digits="1" number:min-denominator-digits="1" number:max-denominator-value="9"/>', value: .5, format: '# ?/?', text: '1/2 ' },
  { name: "improper fraction", body: '<number:fraction number:min-numerator-digits="1" number:min-denominator-digits="1"/>', value: 1.5, format: '?/?', text: ' 3/2 ' },
  { name: "fixed denominator", body: '<number:fraction number:min-integer-digits="0" number:min-numerator-digits="1" number:denominator-value="8"/>', value: 1.5, format: '# ?/8', text: '1  4/8 ' }
];

for (const part of ["content.xml", "styles.xml"]) it.each(cases)(`imports $name from ${part}`, async item => {
  const tag = "tag" in item ? item.tag : "number-style";
  const definitions = `<number:${tag} style:name="format" ${"attrs" in item ? item.attrs : ""}>${item.body}</number:${tag}>${"extra" in item ? item.extra : ""}`;
  const content = `<office:document-content ${namespaces}><office:automatic-styles>
    ${part === "content.xml" ? definitions : ""}
    <style:style style:name="cell" style:family="table-cell" style:data-style-name="format"/>
    </office:automatic-styles><office:body><office:spreadsheet><table:table table:name="Formats"><table:table-row>
    <table:table-cell table:style-name="cell" office:value-type="${typeof item.value === "string" ? "string" : "float"}" office:${typeof item.value === "string" ? "string-value" : "value"}="${item.value}"/>
    </table:table-row></table:table></office:spreadsheet></office:body></office:document-content>`;
  const codec = createZipCodec(), entries = [];
  for (const [name, xml] of [["content.xml", content], ["styles.xml", `<office:document-styles ${namespaces}><office:styles>${part === "styles.xml" ? definitions : ""}</office:styles></office:document-styles>`]]) {
    entries.push(await codec.makeZipEntry(name!, new TextEncoder().encode(xml),
      { modified: new Date("2000-01-01Z"), mode: 0o644, directory: false, symlink: false, compression: "deflate" }, limits, context.signal));
  }
  const bytes = await codec.writeZipArchive({ entries, comment: new Uint8Array() }, limits, context.signal);
  const book = await readOdf(bytes, context), cell = book.sheets[0]!.cells[0]!;
  expect(cell.value).toEqual({ kind: typeof item.value === "string" ? "string" : "number", value: item.value });
  expect(cell.format).toBe(item.format);
  expect(await renderCellText(cell, book, item.name.startsWith("scientific") ? { ...context, formatting: createFormattingCapability("decimal") } : context, "preserve")).toBe(item.text);
});
