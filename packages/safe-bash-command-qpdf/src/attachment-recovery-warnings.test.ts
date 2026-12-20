import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { mkdirFusePath, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { PdfDocument, PdfMemoryBudget, decodePdfString, dictGet } from "@poe-code/pdf-ast";
import { createQpdfCommand, runQpdfCli, runQpdfCliSync } from "./index.js";

const target = readFileSync(new URL("./fixtures/attachment-recovery/target.pdf", import.meta.url));
const donor = readFileSync(new URL("./fixtures/attachment-recovery/intact.pdf", import.meta.url));
const original = JSON.parse(readFileSync(new URL("./fixtures/attachment-recovery/original.json", import.meta.url), "utf8")) as {
  results: Record<"intact" | "damaged", { exitCode: number; warningSources: string[] }>;
};
function damage(bytes: Uint8Array): Uint8Array {
  const text = Buffer.from(bytes).toString("latin1"), start = text.lastIndexOf("startxref\n") + "startxref\n".length;
  const end = text.indexOf("\n", start), offset = Number(text.slice(start, end));
  assert.equal(text.slice(offset, offset + 4), "xref");
  return Buffer.from(text.slice(0, start) + (offset + 1) + text.slice(end), "latin1");
}
const cases = [
  { name: "intact", target, donor, flags: [], ...original.results.intact },
  { name: "donor", target, donor: damage(donor), flags: [], ...original.results.damaged },
  { name: "primary", target: damage(target), donor, flags: [], exitCode: 3, warningSources: ["/target.pdf"] },
  { name: "both", target: damage(target), donor: damage(donor), flags: [], exitCode: 3, warningSources: ["/target.pdf", "/donor.pdf"] },
  { name: "no-warn", target, donor: damage(donor), flags: ["--no-warn"], exitCode: 3, warningSources: [] },
  { name: "warning-exit-0", target, donor: damage(donor), flags: ["--warning-exit-0"], exitCode: 0, warningSources: ["/donor.pdf"] },
  { name: "both flags", target, donor: damage(donor), flags: ["--no-warn", "--warning-exit-0"], exitCode: 0, warningSources: [] },
];
for (const route of ["buffered", "retained", "sync"]) for (const scenario of route === "sync" ? cases.slice(1, 2) : cases) {
  it(`${route}: attachment recovery warnings identify ${scenario.name}`, async t => {
    const args = ["/target.pdf", "/output.pdf", "--copy-attachments-from", "/donor.pdf", "--prefix=copy-", "--", ...scenario.flags];
    const keep = new TextEncoder().encode("KEEP"), files = new Map<string, Uint8Array>([["/target.pdf", scenario.target.slice()], ["/donor.pdf", scenario.donor.slice()], ["/KEEP", keep.slice()]]);
    const memoryBudget = new PdfMemoryBudget(64 * 1024 * 1024), reserve = memoryBudget.reserve.bind(memoryBudget);
    let peak = 0;
    t.mock.method(memoryBudget, "reserve", (bytes: number) => { const release = reserve(bytes); peak = Math.max(peak, memoryBudget.liveBytes); return release; });
    let result: { exitCode: number; stdout: string; stderr: string };
    if (route === "retained") {
      const fs = createMemoryFuseFileSystem();
      try {
        await mkdirFusePath(fs, "/scratch");
        for (const [name, bytes] of files) await writeFuseFile(fs, name, bytes);
        const stdout: Uint8Array[] = [], stderr: Uint8Array[] = [];
        const execution = await createQpdfCommand().execute({ command: "qpdf", args, cwd: "/", env: { TMPDIR: "/scratch" }, fs, memoryBudget,
          signal: new AbortController().signal, stdin: (async function* () {})(),
          stdout: { async write(bytes) { stdout.push(bytes.slice()); } }, stderr: { async write(bytes) { stderr.push(bytes.slice()); } } });
        result = { exitCode: execution.exitCode, stdout: Buffer.concat(stdout).toString(), stderr: Buffer.concat(stderr).toString() };
        for (const name of [...files.keys(), "/output.pdf"]) files.set(name, await readFuseFile(fs, name));
        assert.deepEqual(await readFuseDirectory(fs, "/scratch"), []);
      } finally { await fs.destroy(); }
    } else result = route === "sync" ? runQpdfCliSync(args, files, { memoryBudget }) : await runQpdfCli(args, files, undefined, undefined, { memoryBudget });
    assert.equal(memoryBudget.liveBytes, 0);
    assert.ok(peak > 0 && peak <= memoryBudget.maxMemoryBytes);
    assert.deepEqual(Buffer.from(files.get("/target.pdf")!), scenario.target);
    assert.deepEqual(Buffer.from(files.get("/donor.pdf")!), scenario.donor);
    assert.deepEqual(files.get("/KEEP"), keep);
    assert.equal(result.exitCode, scenario.exitCode, result.stderr);
    assert.equal(result.stdout, "");
    const warnings = scenario.warningSources.map(source => `WARNING: ${source}: Damaged cross-reference data; reconstructing cross-reference table\n`).join("");
    assert.equal(result.stderr, warnings ? warnings + "qpdf: operation succeeded with warnings\n" : "");
    const output = PdfDocument.load(files.get("/output.pdf")!), primary = PdfDocument.load(target);
    const title = dictGet(output.cos.resolveDict(output.cos.infoRef)!, "Title");
    assert.ok(title?.kind === "string");
    assert.equal(decodePdfString(title), "target attachment source");
    assert.equal(output.pageCount, 2);
    for (let index = 0; index < 2; index++) {
      assert.deepEqual(output.getPage(index).getSize(), primary.getPage(index).getSize());
      assert.deepEqual(output.getPage(index).getRawContentStream(), primary.getPage(index).getRawContentStream());
    }
    const names = output.cos.resolveDict(dictGet(output.cos.resolveDict(output.cos.rootRef)!, "Names"))!;
    const tree = output.cos.resolveDict(dictGet(names, "EmbeddedFiles"))!;
    const pairs = output.cos.resolve(dictGet(tree, "Names"));
    assert.ok(pairs?.kind === "array");
    const attachments = [];
    for (let index = 0; index < pairs.items.length; index += 2) {
      const key = pairs.items[index], spec = output.cos.resolveDict(pairs.items[index + 1])!;
      const filename = dictGet(spec, "UF"), ef = output.cos.resolveDict(dictGet(spec, "EF"))!;
      const stream = output.cos.resolve(dictGet(ef, "F"));
      assert.ok(key?.kind === "string" && filename?.kind === "string" && stream?.kind === "stream");
      attachments.push([decodePdfString(key), decodePdfString(filename), Buffer.from(output.cos.decodeStream(stream)).toString("hex")]);
    }
    assert.deepEqual(attachments.sort(), [
      ["copy-one", "one.bin", "464952535420444f4e4f520080"],
      ["copy-two", "two.bin", "5345434f4e4420444f4e4f5200fe"],
      ["existing", "existing.bin", "544152474554204441544100ff"],
    ]);
  });
}
