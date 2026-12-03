import { expect, it } from "vitest";
import { parseXml } from "@poe-code/safe-fs/xml";
import { normalizeVml } from "./vml.js";

async function normalize(source: string, size = 1): Promise<string> {
  async function* chunks() { for (let index = 0; index < source.length; index += size) yield source.slice(index, index + size); }
  let result = "";
  for await (const chunk of normalizeVml(chunks())) result += chunk;
  return result;
}
for (const size of [1, 2, 7, 4096]) it(`normalizes textbox breaks across ${size}-character chunks without changing XML literals`, async () => {
  const source = '<xml xmlns:v="urn:schemas-microsoft-com:vml"><v:textbox><div title="a > b">'
    + '<!-- <br> --><![CDATA[<br>]]><?test <br>?>A<br>B<br clear="all">C<br/>D<br></br></div></v:textbox><br/></xml>';
  const expected = source.replace('A<br>B<br clear="all">', 'A<br/>B<br clear="all"/>').replace('D<br></br>', 'D<br/>');
  const result = await normalize(source, size);
  expect(result).toBe(expected);
  expect(() => parseXml(result)).not.toThrow();
});
for (const source of [
  '<xml><br></xml>',
  '<xml xmlns:v="urn:schemas-microsoft-com:vml"><v:textbox><b>text<br></v:textbox></xml>',
  '<xml xmlns:v="urn:schemas-microsoft-com:vml"><v:textbox><br bad="a<b"></v:textbox></xml>',
  '<xml><!-- <v:textbox> --><br></xml>',
  '<xml><!--:textbox --><br></xml>',
  '<xml><?test:textbox content?><br></xml>',
  '<xml><v:textbox><br></v:textbox></xml>',
  '<xml><v:textbox',
  '<!DOCTYPE xml><xml/>'
]) it(`keeps strict XML validation for ${source}`, async () => {
  expect(() => parseXml(source)).toThrow();
  const normalized = await normalize(source);
  expect(() => parseXml(normalized)).toThrow();
});
