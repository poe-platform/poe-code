import { expect, it } from "vitest";
import { useNativeProcess } from "../tests/fixtures/native-process.js";

const script = `
import { DocumentBudget } from ${JSON.stringify(new URL("./budget.ts", import.meta.url).href)};
import { parseDocumentXml } from ${JSON.stringify(new URL("./package-xml.ts", import.meta.url).href)};
import { displayXml } from ${JSON.stringify(new URL("./xml-display.ts", import.meta.url).href)};
import { opaqueXmlContent } from ${JSON.stringify(new URL("./xml-retention.ts", import.meta.url).href)};
import { compatibilityProfileForPart } from ${JSON.stringify(new URL("./compatibility.ts", import.meta.url).href)};
import { createInterface } from 'node:readline';
console.log(JSON.stringify({ ready: true }));
for await (const raw of createInterface({ input: process.stdin })) {
  const request = JSON.parse(raw);
  const w = request.strict ? 'http://purl.oclc.org/ooxml/wordprocessingml/main' : 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
  const budget = () => new DocumentBudget({ xmlDepth: 8192, retainedBytes: 2**31, work: 2**31, serializedOutput: 1024*1024 });
  const tag = request.scenario === 'native-retention' ? 'w:customXml' : 'f:unknown';
  const leaf = '<f:value attribute="line&#10;tab&#9;cr&#13;">CR&#13;end</f:value>';
  const chain = ('<' + tag + '>').repeat(request.depth) + leaf + ('</' + tag + '>').repeat(request.depth);
  const source = '<w:document xmlns:w="' + w + '" xmlns:f="urn:original:preservation-depth" xmlns:mc="http://schemas.openxmlformats.org/markup-compatibility/2006" mc:Ignorable="f"><w:body>' + chain + '</w:body></w:document>';
  try {
    const root = parseDocumentXml(new TextEncoder().encode(source), {}, budget()).root;
    if (request.scenario === 'opaque-display') console.log(JSON.stringify({ ok: true, exact: displayXml(root, budget(), false) === source }));
    else if (request.scenario === 'native-retention') {
      const records = JSON.parse(opaqueXmlContent(root, budget(), compatibilityProfileForPart('/word/document.xml')));
      console.log(JSON.stringify({ ok: true, records: records.length, pathLength: records.at(-1)[0].length, retained: records.at(-1)[3] }));
    } else {
      displayXml(root, budget(), true);
      console.log(JSON.stringify({ ok: true }));
    }
  } catch (error) { console.log(JSON.stringify({ ok: false, error: String(error), code: error.code ?? null, stack: error.stack })); }
}`;
const execute = useNativeProcess(["--import", "tsx", "--input-type=module", "-e", script]);

for (const strict of [false, true]) for (const depth of [4096, 7800]) for (const scenario of ["opaque-display", "native-retention", "pretty-limit"])
it(`text and preservation walks honor admitted depth; strict=${strict}; depth=${depth}; scenario=${scenario}`, async () => {
  const result = await execute({ strict, depth, scenario }) as { ok: boolean; error?: string; stack?: string };
  if (scenario === "opaque-display") expect(result, result.stack ?? result.error).toEqual({ ok: true, exact: true });
  else if (scenario === "native-retention") expect(result, result.stack ?? result.error).toEqual({ ok: true, records: 2, pathLength: depth + 2, retained: '<f:value attribute="line&#10;tab&#9;cr&#13;">CR&#13;end</f:value>' });
  else expect(result, result.stack ?? result.error).toMatchObject({ ok: false, code: "limit-exceeded" });
});
