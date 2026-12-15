import assert from "node:assert/strict";
import { it } from "node:test";
import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, runSofficeCli, runSofficeFileCli } from "./index.js";

const namespace = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";
const run = (text: string, properties = "") => `<w:r><w:rPr>${properties}</w:rPr><w:t xml:space="preserve">${text}</w:t></w:r>`;
const none = '<w:u w:val="none"/>', single = '<w:u w:val="single"/>';
const style = '<w:rStyle w:val="NoUnderline"/>';
const anchor = (external: boolean, content: string, reset = false) => `<a href="${external ? "https://example.org/?a=1&amp;b=2#part" : "#target"}"${reset ? ' style="text-decoration:none"' : ""}>${content}</a>`;
const cases = [
  ...[false, true].flatMap(external => [
    {name: `direct none ${external}`, external, content: run("OpenA", none), expected: anchor(external, "OpenA", true)},
    {name: `style none ${external}`, external, content: run("OpenA", style), expected: anchor(external, "OpenA", true)},
    {name: `single ${external}`, external, content: run("OpenA", single), expected: anchor(external, "<u>OpenA</u>")}
  ]),
  {name: "plain none", external: false, content: run("OpenA", none), expected: "OpenA", unlinked: true},
  {name: "mixed", external: false, content: run("Open", none) + run("A", single), expected: anchor(false, "Open", true) + anchor(false, "<u>A</u>")},
  {name: "default link", external: false, content: run("OpenA"), expected: anchor(false, "OpenA")},
  {name: "reset between default runs", external: true, content: run("Open") + run("A", none) + run("gain"), expected: anchor(true, "Open") + anchor(true, "A", true) + anchor(true, "gain")},
  {name: "derived style", external: false, content: run("OpenA", '<w:rStyle w:val="Derived"/>'), expected: anchor(false, "OpenA", true)},
  {name: "direct single overrides style", external: false, content: run("OpenA", style + single), expected: anchor(false, "<u>OpenA</u>")},
  {name: "direct none overrides style", external: false, content: run("OpenA", '<w:rStyle w:val="Underlined"/>' + none), expected: anchor(false, "OpenA", true)},
  {name: "adjacent reset runs", external: false, content: run("Open", none) + run("A", style), expected: anchor(false, "OpenA", true)}
];
const inputFor = (controls = cases, styles = true) => createStoredZipArchive({
  "word/document.xml": new TextEncoder().encode(`<w:document xmlns:w="${namespace}" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><w:body>${controls.map(test => `<w:p>${run("Before ")}${"unlinked" in test && test.unlinked ? test.content : `<w:hyperlink ${test.external ? 'r:id="url"' : 'w:anchor="target"'}>${test.content}</w:hyperlink>`}${run(" After")}</w:p>`).join("")}<w:p><w:bookmarkStart w:id="1" w:name="target"/>${run("Destination")}<w:bookmarkEnd w:id="1"/></w:p></w:body></w:document>`),
  "word/_rels/document.xml.rels": new TextEncoder().encode('<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="url" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/hyperlink" Target="https://example.org/?a=1&amp;b=2#part" TargetMode="External"/></Relationships>'),
  ...(styles ? {"word/styles.xml": new TextEncoder().encode(`<w:styles xmlns:w="${namespace}"><w:style w:type="character" w:styleId="NoUnderline"><w:rPr>${none}</w:rPr></w:style><w:style w:type="character" w:styleId="Derived"><w:basedOn w:val="NoUnderline"/></w:style><w:style w:type="character" w:styleId="Underlined"><w:rPr>${single}</w:rPr></w:style></w:styles>`)} : {})
});

for (const route of ["async", "file", "command"] as const) it(`preserves DOCX hyperlink underline resets (${route})`, async () => {
  const controls = route === "file" ? cases : cases.filter(test => test.name === "mixed");
  const input = inputFor(controls), original = input.slice(), args = ["--headless", "--convert-to", "html", "/input.docx"];
  let output: Uint8Array;
  if (route === "async") {
    const files = new Map([["/input.docx", input]]);
    const result = await runSofficeCli(args, files);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.deepEqual(files.get("/input.docx"), original);
    assert.deepEqual([...files.keys()].sort(), ["/input.docx", "/input.html"]);
    output = files.get("/input.html")!;
  } else {
    const fs = createMemoryFuseFileSystem();
    await writeFuseFile(fs, "/input.docx", input);
    const sinks = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {assert.fail(new TextDecoder().decode(bytes));}}};
    const result = route === "file" ? await runSofficeFileCli(args, {filesystem: fs, ...sinks}) : await createSofficeCommand().execute({
      command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), ...sinks
    });
    assert.equal(result.exitCode, 0);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), original);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.docx", "input.html"]);
    output = await readFuseFile(fs, "/input.html");
  }
  const html = new TextDecoder().decode(output);
  for (const test of controls) assert.ok(html.includes(`Before ${test.expected} After`), `${test.name}: ${html}`);
  assert.ok(html.includes('<a name="target"></a>Destination'), html);
});

it("retains direct hyperlink resets without a styles part", async () => {
  const controls = cases.filter(test => test.name === "direct none false");
  const input = inputFor(controls, false), files = new Map([["/input.docx", input]]);
  const result = await runSofficeCli(["--convert-to", "html", "/input.docx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.ok(new TextDecoder().decode(files.get("/input.html")).includes(controls[0]!.expected));
});

for (const mode of ["cancel", "budget"] as const) it(`preserves link input and existing HTML on ${mode}`, async () => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController(), reason = new Error("cancelled");
  const input = inputFor(cases.filter(test => test.name === "mixed")), saved = new TextEncoder().encode("existing output");
  await writeFuseFile(fs, "/input.docx", input);
  await writeFuseFile(fs, "/input.html", saved);
  const filesystem = new Proxy(fs, {get(target, key) {
    if (key === "publish") return async (...args: Parameters<NonNullable<typeof fs.publish>>) => {
      controller.abort(reason);
      return target.publish!(...args);
    };
    const value = Reflect.get(target, key, target);
    return typeof value === "function" ? value.bind(target) : value;
  }});
  await assert.rejects(runSofficeFileCli(["--convert-to", "html", "/input.docx"], {
    filesystem, signal: controller.signal, limits: mode === "budget" ? {maxOutputBytes: 10} : {},
    stdout: {async write() {}}, stderr: {async write(bytes) {assert.fail(new TextDecoder().decode(bytes));}}
  }), error => mode === "cancel" ? error === reason : error instanceof RangeError);
  assert.deepEqual(await readFuseFile(fs, "/input.docx"), input);
  assert.deepEqual(await readFuseFile(fs, "/input.html"), saved);
  assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.docx", "input.html"]);
});
