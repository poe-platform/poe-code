import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/fs/memory";
import { readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createExiftoolCommand } from "./command.js";
import { createExiftoolArguments } from "./sdk.js";
import { inspectContainerOrWebp } from "./containers.js";
import { Resources, ResourceLimitError } from "./resources.js";
import { zip } from "../tests/zip.js";

const signal = new AbortController().signal;
const namespace = "urn:oasis:names:tc:opendocument:xmlns:container";
const manifest = (path: string) => `<c:container xmlns:c="${namespace}" version="1.0"><c:rootfiles><c:rootfile full-path="${path}" media-type="application/oebps-package+xml"/></c:rootfiles></c:container>`;
const opf = (title: string) => `<package xmlns="http://www.idpf.org/2007/opf"><metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:title>${title}</dc:title></metadata></package>`;
const entries = [
  { name: "mimetype", text: "application/epub+zip", stored: true },
  { name: "META-INF/container.xml", text: manifest("active.opf"), stored: true },
  { name: "active.opf", text: opf("Good"), stored: true },
  { name: "unused.opf", text: opf("Decoy"), stored: true },
];

// ExifTool 13.59 ZIP.pm resolves rootfile/full-path, not every OPF member.
for (const reverse of [false, true]) {
  test(`EPUB rootfile selection ignores ZIP member order (reverse=${reverse})`, () => {
    const archive = zip(reverse ? [...entries].reverse() : entries);
    const tags = inspectContainerOrWebp(archive, "EPUB", new Resources({ signal }))!.tags;
    assert.deepEqual(tags.filter(tag => tag.name === "Title").map(tag => tag.value), ["Good"]);
  });
}

test("EPUB reads deflated manifest and selected metadata", () => {
  const archive = zip(entries.map(entry => ({ ...entry, stored: false })));
  assert.equal(inspectContainerOrWebp(archive, "EPUB", new Resources({ signal }))!.tags.find(tag => tag.name === "Title")?.value, "Good");
});

test("EPUB full-path selects another member, including nested paths and XML entities", () => {
  for (const path of ["unused.opf", "Books/A &amp; B.xml"]) {
    const archive = zip([entries[0]!, { name: "META-INF/container.xml", text: manifest(path), stored: true }, entries[2]!,
      { name: path === "unused.opf" ? path : "Books/A & B.xml", text: opf("Decoy"), stored: true }]);
    assert.deepEqual(inspectContainerOrWebp(archive, "EPUB", new Resources({ signal }))!.tags.filter(tag => tag.name === "Title").map(tag => tag.value), ["Decoy"]);
  }
});

test("EPUB missing or invalid rootfiles never fall back to all OPFs", () => {
  for (const text of [undefined, `<container xmlns="${namespace}"/>`, manifest(""), manifest("missing.opf"),
    `<container xmlns="${namespace}"><rootfiles><rootfile/></rootfiles></container>`,
    '<other><rootfiles><rootfile full-path="unused.opf"/></rootfiles></other>']) {
    const archive = zip([entries[0]!, entries[2]!, entries[3]!, ...(text === undefined ? [] : [{ name: "META-INF/container.xml", text, stored: true }])]);
    assert.deepEqual(inspectContainerOrWebp(archive, "EPUB", new Resources({ signal }))!.tags.filter(tag => tag.name === "Title"), []);
  }
  assert.throws(() => inspectContainerOrWebp(zip([...entries.slice(2), { name: "META-INF/container.xml", text: "<container>", stored: true }]), "EPUB", new Resources({ signal })), /XML/);
});

test("EPUB leaves unused compressed OPFs uninflated and unretained", () => {
  const resources = new Resources({ signal, maxDecodedBytes: 4096, maxRetainedBytes: 16384, maxWork: 16384 });
  const archive = zip([...entries.slice(0, 3), { name: "unused.opf", text: opf("x".repeat(65536)), advertisedSize: 1 }]);
  assert.equal(inspectContainerOrWebp(archive, "EPUB", resources)!.tags.find(tag => tag.name === "Title")?.value, "Good");
});

test("EPUB manifest and selected member preserve cumulative budgets and cancellation", t => {
  const archive = zip(entries), baseline = new Resources({ signal });
  inspectContainerOrWebp(archive, "EPUB", baseline);
  for (const [kind, limit] of [["decoded", "maxDecodedBytes"], ["retained", "maxRetainedBytes"], ["work", "maxWork"]] as const) {
    const resources = new Resources({ signal, [limit]: baseline.usage[kind] - 1 });
    assert.throws(() => inspectContainerOrWebp(archive, "EPUB", resources), ResourceLimitError);
    assert.ok(resources.usage[kind] < baseline.usage[kind]);
  }
  const controller = new AbortController(), reason = new Error("cancel manifest parsing");
  const resources = new Resources({ signal: controller.signal });
  const admit = resources.admit.bind(resources);
  t.mock.method(resources, "admit", (kind: keyof Resources["usage"], amount: number) => {
    if (kind === "retained" && amount === 256) controller.abort(reason);
    admit(kind, amount);
  });
  assert.throws(() => inspectContainerOrWebp(archive, "EPUB", resources), error => error === reason);
});

test("EPUB CLI listing, Title selection and SDK return only the selected title without writes", async () => {
  const fs = createMemoryFuseFileSystem(), bytes = zip(entries);
  await writeFuseFile(fs, "/book.epub", bytes);
  const sdk = createExiftoolArguments({ files: ["book.epub"], tags: ["Title"], format: "json" }, { signal });
  for (const args of [["-j", "book.epub"], ["-j", "-Title", "book.epub"], sdk.args, ["-s3", "-Title", "book.epub"]]) {
    let stdout = "", stderr = "";
    const result = await createExiftoolCommand().execute({ command: "exiftool", args, fs, cwd: "/", env: {}, signal,
      stdin: (async function* () {})(),
      stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
    });
    assert.equal(result.exitCode, 0, stderr);
    assert.equal(stderr, "");
    if (args[0] === "-s3") assert.equal(stdout, "Good\n");
    else assert.equal(JSON.parse(stdout)[0].Title, "Good");
    assert.ok(!stdout.includes("Decoy"));
  }
  assert.deepEqual(await readFuseFile(fs, "/book.epub"), new Uint8Array(bytes));
  assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)), ["book.epub"]);
});
