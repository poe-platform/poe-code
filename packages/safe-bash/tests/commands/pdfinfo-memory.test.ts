import assert from "node:assert/strict";
import { test } from "node:test";
import { PdfDocument, cosArray, cosDict, cosName, cosStream, cosString, dictSet } from "@poe-code/pdf-ast";
import { mkdirFusePath, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { pdfinfoCommands } from "../../src/commands/pdfinfo/index.js";
import { setup } from "../shell/helpers.js";

for (const [name, flags] of [
  ["pdfinfo", []], ["pdffonts", []],
  ["pdfdetach", ["-list"]], ["pdfdetach", ["-save", "1", "-o", "/out.bin"]],
] as const) test(`${name} ${flags.join(" ")} shares installed inspection memory through direct and nested calls`, async t => {
  const { shell, fs, commands } = setup({ cwd: "/", env: { TMPDIR: "/scratch" } });
  t.after(async () => { await shell.dispose(); await fs.destroy(); });
  shell.use(pdfinfoCommands({ limits: { memoryBytes: 32 * 1024 * 1024 } }));
  const doc = PdfDocument.create();
  doc.addPage([32, 32]).drawText("Inspection", { x: 2, y: 20, size: 8 });
  const attachment = Uint8Array.from({ length: 4096 }, (_, i) => i % 251);
  const stream = doc.cos.allocateObject(cosStream(cosDict({ Type: cosName("EmbeddedFile") }), attachment));
  const spec = doc.cos.allocateObject(cosDict({ Type: cosName("Filespec"), F: cosString("data.bin"), EF: cosDict({ F: stream }) }));
  dictSet(doc.cos.resolveDict(doc.cos.rootRef)!, "Names", cosDict({ EmbeddedFiles: cosDict({ Names: cosArray([cosString("data.bin"), spec]) }) }));
  const input = doc.save(), original = new TextEncoder().encode("KEEP"), maximum = 34 * 1024 * 1024 + 123;
  const save = flags.some(flag => flag === "-save");
  await mkdirFusePath(fs, "/scratch");
  await writeFuseFile(fs, "/in.pdf", input);
  const command = commands.get(name)!;
  for (const stdin of name === "pdfdetach" ? [false] : [false, true]) {
    const args = [...flags, stdin ? "-" : "/in.pdf"], script = [name, ...args].join(" ");
    const options = stdin ? { stdin: input } : {};
    let live = 0, reservations = 0, held = 0, cancel = false, stdout = "";
    let controller = new AbortController();
    let settle: () => void, settled: Promise<void>;
    const reason = new Error("cancel admitted inspection");
    commands.register({ ...command, async execute(context) {
      const budget = context.memoryBudget!;
      try { return await command.execute({ ...context, stdout: { async write(bytes) {
        stdout += new TextDecoder().decode(bytes); await context.stdout.write(bytes);
      } }, memoryBudget: { reserve(bytes) {
        const release = budget.reserve(bytes);
        live += bytes; reservations++;
        if (cancel && bytes > 0) controller.abort(reason);
        let released = false;
        return () => { if (!released) { released = true; live -= bytes; } release(); };
      } } }); }
      finally { settle(); }
    } }, { replace: true });
    commands.register({ name: "inspect-pdf", async execute(context) {
      const release = context.memoryBudget!.reserve(held);
      try { return await context.invoke!(name, args); }
      finally { release(); }
    } }, { replace: true });
    for (const nested of [false, true]) for (const mode of ["zero", "small", "finite", "held", "success", "cancel"]) {
      await writeFuseFile(fs, "/out.bin", original);
      held = nested && mode === "held" ? maximum : nested ? 123 : 0;
      cancel = mode === "cancel"; reservations = 0; stdout = "";
      settled = new Promise(resolve => { settle = resolve; }); controller = new AbortController();
      const maxMemoryBytes = mode === "zero" ? 0 : mode === "small" ? 512 : mode === "finite" ? 128 * 1024 : maximum;
      // A zero parent reservation must reach the child to exercise its admission.
      if (mode === "zero") held = 0;
      const succeeds = mode === "success" || mode === "held" && !nested;
      const run = shell.exec(nested ? "inspect-pdf" : script, { ...options, signal: controller.signal, limits: { maxMemoryBytes } });
      if (succeeds) {
        const result = await run;
        assert.equal(result.exitCode, 0, result.stderr);
        assert.ok(reservations > 0);
        if (name === "pdfinfo") {
          assert.match(result.stdout, /^Pages: +1$/m);
          assert.match(result.stdout, /^Page size: +32 x 32 pts$/m);
          assert.match(result.stdout, new RegExp(`^File size: +${stdin ? 0 : input.length} bytes$`, "m"));
        } else if (name === "pdffonts") {
          const rows = result.stdout.trimEnd().split("\n");
          assert.equal(rows.length, 3);
          assert.deepEqual(rows[2]!.trim().split(/\s+/).slice(0, 7), ["Helvetica", "Type", "1", "WinAnsi", "no", "no", "no"]);
        } else assert.equal(result.stdout, save ? "" : "1 embedded files\n1: data.bin\n");
      } else await assert.rejects(run, cancel ? /cancel admitted inspection/ : /memory/i);
      await settled;
      if (!succeeds) assert.equal(stdout, "");
      assert.deepEqual(await readFuseFile(fs, "/out.bin"), succeeds && save ? attachment : original);
      assert.equal(live, 0);
      assert.deepEqual(await readFuseDirectory(fs, "/scratch"), []);
    }
    cancel = false; held = 123; reservations = 0;
    await writeFuseFile(fs, "/out.bin", original);
    await assert.rejects(shell.exec("inspect-pdf", { ...options, limits: { maxCommands: 1, maxMemoryBytes: maximum } }), /maxCommands/);
    assert.equal(reservations, 0);
    assert.deepEqual(await readFuseFile(fs, "/out.bin"), original);
  }
});
