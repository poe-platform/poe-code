import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { tokenizeRtf } from "safe-bash-command-unrtf";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, runSofficeFileCli } from "./index.js";

async function check(input: Uint8Array, route: "command" | "file", expected: [string, string][], left = 1080) {
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.odt", input);
    const args = ["--headless", "--convert-to", "rtf", "/input.odt"];
    let diagnostic = "";
    const stdout = {async write() {}}, stderr = {async write(bytes: Uint8Array) {diagnostic += new TextDecoder().decode(bytes);}};
    const result = route === "file" ? await runSofficeFileCli(args, {filesystem: fs, stdout, stderr}) : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), stdout, stderr});
    assert.equal(result.exitCode, 0, diagnostic);
    assert.deepEqual(await readFuseFile(fs, "/input.odt"), input);
    let state = {footer: false, body: false, alignment: "ql"};
    const stack: typeof state[] = [], footer: [string, string][] = [];
    let body = "";
    const margins = new Map<string, number>();
    for await (const token of tokenizeRtf(toByteSource(await readFuseFile(fs, "/input.rtf")), {signal: new AbortController().signal})) {
      if (token.kind === "open") {stack.push(state); state = {...state};}
      else if (token.kind === "close") state = stack.pop()!;
      else if (token.kind === "control") {
        if (token.name === "footer") state.footer = true;
        if (token.name === "pard") {state.alignment = "ql"; state.body = !state.footer;}
        if (["ql", "qc", "qr"].includes(token.name)) state.alignment = token.name;
        if (["marglsxn", "margrsxn", "pgwsxn"].includes(token.name)) margins.set(token.name, token.parameter!);
      } else if (token.kind === "byte") {
        const char = String.fromCharCode(token.byte);
        if (state.footer) footer.push([char, state.alignment]);
        else if (state.body) {body += char; assert.equal(state.alignment, "ql");}
      }
    }
    assert.deepEqual(footer, expected.flatMap(([text, alignment]) => Array.from(text, char => [char, alignment])));
    assert.equal(body, "BODY marker");
    assert.equal(margins.get("marglsxn"), left);
    assert.equal(margins.get("margrsxn"), 1080);
    assert.equal(margins.get("pgwsxn"), 12240);
  } finally {await fs.destroy();}
}

for (const route of ["command", "file"] as const) {
  for (const [name, alignment] of [["arial12", "ql"], ["center", "qc"], ["right", "qr"]]) it(`preserves ${name} footer alignment in editable RTF (${route})`, async () => {
    const input = new Uint8Array(await readFile(new URL(`./fixtures/odt-footer-alignment/odt-footer-${name}.odt`, import.meta.url)));
    await check(input, route, [["FOOTER marker", alignment!]]);
  });
  it(`resets inherited footer paragraph alignment within asymmetric margins (${route})`, async () => {
    const ns = 'xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:style="urn:oasis:names:tc:opendocument:xmlns:style:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0" xmlns:fo="urn:oasis:names:tc:opendocument:xmlns:xsl-fo-compatible:1.0"';
    const encode = (text: string) => new TextEncoder().encode(text);
    const input = createStoredZipArchive({
      "content.xml": encode(`<office:document-content ${ns}><office:body><office:text><text:p>BODY marker</text:p></office:text></office:body></office:document-content>`),
      "styles.xml": encode(`<office:document-styles ${ns}><office:styles>
        ${["center", "right", "left"].map(alignment => `<style:style style:name="${alignment}" style:family="paragraph"><style:paragraph-properties fo:text-align="${alignment}"/></style:style><style:style style:name="${alignment}Child" style:family="paragraph" style:parent-style-name="${alignment}"/>`).join("")}
        </office:styles><office:automatic-styles><style:page-layout style:name="Layout"><style:page-layout-properties fo:page-width="612pt" fo:page-height="792pt" fo:margin-left="90pt" fo:margin-right="54pt"/></style:page-layout></office:automatic-styles><office:master-styles><style:master-page style:name="Standard" style:page-layout-name="Layout"><style:footer>
        ${["center", "right", "left", ""].map(alignment => `<text:p${alignment ? ` text:style-name="${alignment}Child"` : ""}>A<text:span>B</text:span>C</text:p>`).join("")}
        </style:footer></style:master-page></office:master-styles></office:document-styles>`)
    });
    await check(input, route, [["ABC", "qc"], ["ABC", "qr"], ["ABC", "ql"], ["ABC", "ql"]], 1800);
  });
}
