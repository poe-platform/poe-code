import assert from "node:assert/strict";
import { test } from "node:test";
import { SaxesParser } from "saxes";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/fs/memory";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createCommandArguments, type CommandArguments } from "safe-bash-contracts/command";
import { createExiftoolCommand, evalSyncExiftool } from "./command.js";
import { createExiftoolArguments, type ExiftoolInvocationOptions } from "./sdk.js";
import { parseArguments } from "./arguments.js";
import { renderPresentation, xmlHeader } from "./presentation.js";
import { Resources, exiftoolLimits, type ResourceLimits } from "./resources.js";
import { inspectJpeg } from "./jpeg.js";
import { jpegFrameScan } from "../tests/fixtures.js";

const signal = new AbortController().signal;
const rdf = "http://www.w3.org/1999/02/22-rdf-syntax-ns#";
const members = ["alpha,beta", "A & B", "Ω 🌈"];
const items = "<rdf:li>alpha,beta</rdf:li><rdf:li>A &amp; B</rdf:li><rdf:li>Ω 🌈</rdf:li>";
const packet = `<rdf:RDF xmlns:rdf="${rdf}" xmlns:dc="http://purl.org/dc/elements/1.1/"><rdf:Description><dc:subject><rdf:Bag>${items}</rdf:Bag></dc:subject><dc:creator><rdf:Seq>${items}</rdf:Seq></dc:creator></rdf:Description></rdf:RDF>`;
const xmp = new TextEncoder().encode(packet);
const payload = new TextEncoder().encode("http://ns.adobe.com/xap/1.0/\0" + packet);
const jpeg = new Uint8Array([255, 216, 255, 225, (payload.length + 2) >>> 8, (payload.length + 2) & 255, ...payload, ...jpegFrameScan]);

// Check member text and nesting independently of outer ExifTool namespace URIs.
function property(xml: string, name: string) {
  const elements: { local: string; uri: string; text: string; parent: string }[] = [];
  const stack: string[] = [];
  const parser = new SaxesParser({ xmlns: true });
  parser.on("opentag", tag => {
    if (tag.local === name || stack.includes(name)) elements.push({ local: tag.local, uri: tag.uri, text: "", parent: stack.at(-1)! });
    stack.push(tag.local);
  });
  parser.on("text", text => {
    if (stack.at(-1) === name) elements[0]!.text += text;
    else if (stack.at(-1) === "li") elements.at(-1)!.text += text;
  });
  parser.on("closetag", () => { stack.pop(); });
  parser.write(xml).close();
  return elements;
}

async function invoke(file: string, bytes: Uint8Array, carrier: CommandArguments, limits: Partial<ResourceLimits> = {}) {
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/" + file, bytes);
    let stdout = "", stderr = "";
    const result = await createExiftoolCommand({ limits }).execute({
      command: "exiftool", args: carrier.args, argumentValues: carrier, fs, cwd: "/", env: {}, signal,
      stdin: (async function* () {})(),
      stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
    });
    assert.equal(result.exitCode, 0, stderr);
    assert.equal(stderr, "");
    assert.deepEqual(await readFuseFile(fs, "/" + file), bytes);
    return stdout;
  } finally { await fs.destroy(); }
}

// ExifTool 13.59 -X uses Bags even for source Seqs; -n and API ListJoin
// preserve members, while -listItem, -sep and -s explicitly select scalars.
const cases: { flags: string[]; options: Partial<ExiftoolInvocationOptions>; scalar?: string }[] = [
  { flags: [], options: {} },
  { flags: ["-n"], options: { numeric: true } },
  { flags: ["-api", "ListJoin= / "], options: { api: ["ListJoin= / "] } },
  { flags: ["-listItem", "0"], options: { listItem: 0 }, scalar: members[0]! },
  { flags: ["-listItem", "-1"], options: { listItem: -1 }, scalar: members.at(-1)! },
  { flags: ["-sep", " / "], options: { separator: " / " }, scalar: members.join(" / ") },
  { flags: ["-s"], options: { style: "short" }, scalar: members.join(", ") },
];
for (const [file, bytes, name] of [["image.jpg", jpeg, "Subject"], ["data.xmp", xmp, "Subject"], ["data.xmp", xmp, "Creator"]] as const) {
  for (const { flags, options, scalar } of cases) test(`XML ${file} ${name} ${flags.join(" ") || "list"}`, async () => {
    const cli = createCommandArguments(["-X", ...flags, "-" + name, file]);
    const sdk = createExiftoolArguments({ files: [file], tags: [name], format: "xml", ...options }, { signal });
    const outputs = [await invoke(file, bytes, cli), await invoke(file, bytes, sdk)];
    if (file.endsWith(".jpg")) {
      const original = bytes.slice();
      outputs.push(evalSyncExiftool(undefined, cli.args, () => bytes)!);
      assert.deepEqual(bytes, original);
    }
    for (const output of outputs) {
      const elements = property(output, name);
      assert.equal(elements[0]?.local, name);
      if (scalar !== undefined) {
        assert.equal(elements.length, 1);
        assert.equal(elements[0]!.text, scalar);
      } else {
        assert.deepEqual(elements.slice(1), [
          { local: "Bag", uri: rdf, text: "", parent: name },
          ...members.map(text => ({ local: "li", uri: rdf, text, parent: "Bag" })),
        ]);
      }
    }
  });
}

test("XML list expansion admits members and markup before allocation and output", async () => {
  const invocation = parseArguments(["-X", "-Subject", "image.jpg"], exiftoolLimits);
  const tag = inspectJpeg(jpeg, { signal }).tags.find(tag => tag.name === "Subject")!;
  // Empty members still require per-item storage and XML markup, even when
  // API ListJoin makes the scalar representation empty.
  const tags = [{ ...tag, value: "", listValues: Array<string>(1000).fill("") }];
  const resources = new Resources({ signal });
  const output = renderPresentation("image.jpg", tags, invocation, resources);
  assert.ok(typeof output === "string");
  assert.equal(property(xmlHeader + output + "</rdf:RDF>", "Subject").filter(tag => tag.local === "li").length, 1000);
  assert.throws(() => renderPresentation("image.jpg", tags, invocation,
    new Resources({ signal, maxWork: 20_000 })), /work budget exceeded/);
  assert.throws(() => renderPresentation("image.jpg", tags, invocation,
    new Resources({ signal, maxRetainedBytes: 100_000 })), /retained budget exceeded/);
  const carrier = createCommandArguments(["-X", "-Subject", "image.jpg", "image.jpg"]);
  const expected = await invoke("image.jpg", jpeg, carrier);
  const limit = expected.length * 3;
  assert.equal(await invoke("image.jpg", jpeg, carrier, { maxOutputBytes: limit }), expected);
  await assert.rejects(invoke("image.jpg", jpeg, carrier, { maxOutputBytes: limit - 1 }), /output budget exceeded/);
});
