import { expect, it } from "vitest";
import { Volume } from "memfs";
import { readDocumentArchive } from "safe-bash-docx-engine/admission";
import { DocumentBudget } from "safe-bash-docx-engine/budget";
import { parseDocxArguments } from "../../src/command.js";
import { executeImageReplacementCommand } from "../../src/image-replacement-command.js";
import { createDocxInspectionCommandEngine } from "../../src/inspection-command.js";
import { replacementFixture, replacementPng, textContext } from "../engine-fixtures/fixtures/image-replacement.js";
import { streamingFixture } from "../fixtures/streaming-filesystem.js";

it.each(["cli", "batch"])("replaces a PNG from the %s source while preserving unrelated ZIP members", async transport => {
  const input = await replacementFixture(1), stdinImage = replacementPng(89), dashImage = replacementPng(123);
  const volume = Volume.fromJSON({ "/work/input.docx": Buffer.from(input), "/work/-": Buffer.from(dashImage), "/out": "" });
  const paths: string[] = [];
  let stdinReads = 0, diagnostics = "";
  const args = transport === "cli"
    ? ["images", "replace", "input.docx", "--image", "1", "--file", "-", "--output", "-"]
    : ["batch", "input.docx", "--ops-json", JSON.stringify({ version: 1, operations: [{ operation: "images.replace", arguments: { image: 1, file: { kind: "vfs", path: "-", capability: "command" } } }] }), "--output", "-"];
  const result = await createDocxInspectionCommandEngine({ limits: textContext.limits }).execute({
    args: args.map(value => new TextEncoder().encode(value)), cwd: "/work", signal: textContext.signal,
    filesystem: streamingFixture(async function* (path) { paths.push(path); yield new Uint8Array(volume.readFileSync(path) as Buffer); }),
    stdin: { async *[Symbol.asyncIterator]() { stdinReads++; yield stdinImage; } },
    stdout: { async write(bytes) { volume.appendFileSync("/out", bytes); } },
    stderr: { async write(bytes) { diagnostics += new TextDecoder().decode(bytes); } }
  });
  expect(result.exitCode, diagnostics).toBe(0);
  expect(stdinReads).toBe(transport === "cli" ? 1 : 0);
  expect(paths).toEqual(transport === "cli" ? ["/work/input.docx"] : ["/work/input.docx", "/work/-"]);
  const before = await readDocumentArchive(input, textContext);
  const after = await readDocumentArchive(new Uint8Array(volume.readFileSync("/out") as Buffer), textContext);
  expect(after.members.filter(member => member.name.startsWith("word/media/")).map(member => member.bytes))
    .toContainEqual(transport === "cli" ? stdinImage : dashImage);
  for (const member of before.members.filter(member => !member.name.startsWith("word/media/") && member.name !== "word/document.xml" && member.name !== "word/_rels/document.xml.rels" && member.name !== "[Content_Types].xml")) {
    expect(after.members.find(value => value.name === member.name)?.bytes, member.name).toEqual(member.bytes);
  }
  expect(volume.readFileSync("/work/input.docx")).toEqual(Buffer.from(input));
});

it("rejects competing document and image stdin consumers before any reads", async () => {
  let reads = 0, writes = 0, diagnostics = "";
  const result = await createDocxInspectionCommandEngine({ limits: textContext.limits }).execute({
    args: ["images", "replace", "-", "--image", "1", "--file", "-", "--output", "-"].map(value => new TextEncoder().encode(value)),
    cwd: "/work", signal: textContext.signal,
    filesystem: streamingFixture(async function* () { reads++; yield new Uint8Array(); }),
    stdin: { async *[Symbol.asyncIterator]() { reads++; yield new Uint8Array(); } },
    stdout: { async write() { writes++; } }, stderr: { async write(bytes) { diagnostics += new TextDecoder().decode(bytes); } }
  });
  expect(result.exitCode).toBe(2);
  expect(diagnostics).toContain("stdin");
  expect(reads).toBe(0); expect(writes).toBe(0);
});

it.each(["embeddedMediaBytes", "retainedBytes", "work", "abort"] as const)("awaits stdin return and cleanup without publication on %s exhaustion", async failure => {
  const input = await replacementFixture(1), image = replacementPng(89), controller = new AbortController();
  const budget = new DocumentBudget({ retainedBytes: 32 * 1024 * 1024, work: 32 * 1024 * 1024 }, controller.signal);
  const args = ["images", "replace", "input.docx", "--image", "1", "--file", "-", "--output", "-",
    ...(failure === "embeddedMediaBytes" ? ["--limit", `embeddedMediaBytes=${image.length * 2 - 1}`] : [])];
  const cleanups: (() => Promise<void>)[] = [];
  let reads = 0, writes = 0, closed = false, settled = false;
  let enteredReturn!: () => void, releaseReturn!: () => void;
  const returning = new Promise<void>(resolve => { enteredReturn = resolve; });
  const released = new Promise<void>(resolve => { releaseReturn = resolve; });
  const pending = executeImageReplacementCommand(parseDocxArguments(args.map(value => new TextEncoder().encode(value))), input, undefined, {
    args: [], cwd: "/work", signal: controller.signal,
    filesystem: streamingFixture(() => { throw new Error("Reserved stdin must not open a file"); }),
    stdin: { async *[Symbol.asyncIterator]() {
      try {
        reads++;
        if (failure === "abort") controller.abort();
        else if (failure === "retainedBytes" || failure === "work") budget.charge(failure, budget.limits[failure] - budget.usage[failure]);
        yield failure === "embeddedMediaBytes" ? new Uint8Array(image.length * 2) : image;
        reads++;
        yield image;
      } finally { enteredReturn(); await released; closed = true; }
    } },
    stdout: { async write() { writes++; } }, stderr: { async write() {} },
    registerCleanup(cleanup) { cleanups.push(cleanup); }
  }, { ...textContext, signal: controller.signal, budget }).then(
    () => { settled = true; return undefined; },
    error => { settled = true; return error; }
  );
  try {
    await Promise.race([returning, pending.then(() => { throw new Error("Replacement settled before returning stdin"); })]);
    expect(settled).toBe(false); expect(closed).toBe(false); expect(reads).toBe(1); expect(writes).toBe(0);
  } finally { releaseReturn(); }
  expect(await pending).toMatchObject({ code: failure === "abort" ? "cancelled" : "limit-exceeded" });
  expect(closed).toBe(true); expect(reads).toBe(1); expect(writes).toBe(0);
  expect(cleanups.length).toBeGreaterThan(0);
  await Promise.all(cleanups.map(cleanup => cleanup()));
});
