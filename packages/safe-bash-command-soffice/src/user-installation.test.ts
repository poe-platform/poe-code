import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommands, createStoredZipArchive, runSofficeCli, runSofficeCliSync, runSofficeFileCli } from "./index.js";

const input = createStoredZipArchive({
  "word/document.xml": new TextEncoder().encode('<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>Profile-independent conversion.</w:t></w:r></w:p></w:body></w:document>')
});
const profile = "-env:UserInstallation=file:///outside/admitted/profile";
const conversion = ["--headless", "--convert-to", "pdf", "--outdir", "/", "/input.docx"];

for (const route of ["sync", "map", "file", "soffice", "libreoffice"]) {
  test(`UserInstallation is a no-op for DOCX conversion (${route})`, async () => {
    let expected: string | undefined;
    for (const options of [[], [profile], ["-env:UserInstallation=file:///outside/profile with spaces"],
      ["-env:UserInstallation=file:///outside/profile%20with%20spaces"], [profile, profile],
      [profile, "-env:UserInstallation=file:///another/profile"]]) {
      for (const position of options.length ? [0, 1, conversion.length] : [0]) {
        const args = [...conversion];
        args.splice(position, 0, ...options);
        const previous = new TextEncoder().encode("existing destination");
        const files = new Map([["/input.docx", input.slice()], ["/input.pdf", previous]]);
        const fs = createMemoryFuseFileSystem();
        for (const [path, bytes] of files) await writeFuseFile(fs, path, bytes);
        let stdout = "", stderr = "";
        const io = {
          stdout: { async write(bytes: Uint8Array) { stdout += new TextDecoder().decode(bytes); } },
          stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } }
        };
        const result = route === "sync" ? runSofficeCliSync(args, files)
          : route === "map" ? await runSofficeCli(args, files)
          : route === "file" ? await runSofficeFileCli(args, { filesystem: fs, ...io })
          : await createSofficeCommands().find(command => command.name === route)!.execute({
            command: route, cwd: "/", env: {}, fs, ...createCommandArguments(args),
            signal: new AbortController().signal, stdin: toByteSource(""), ...io
          });
        assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : stderr);
        const pdf = PdfDocument.load(route === "sync" || route === "map" ? files.get("/input.pdf")! : await readFuseFile(fs, "/input.pdf"));
        expected ??= pdf.extractText();
        assert.ok(expected.includes("Profile-independent conversion."));
        assert.equal(pdf.extractText(), expected);
        assert.equal("stdout" in result ? result.stdout : stdout, "convert /input.docx -> /input.pdf using filter : writer_pdf_Export\n");
        assert.deepEqual(files.get("/input.docx"), input);
        assert.deepEqual(await readFuseFile(fs, "/input.docx"), input);
        assert.deepEqual([...files.keys()].sort(), ["/input.docx", "/input.pdf"]);
        assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.docx", "input.pdf"]);
      }
    }
  });
}

for (const option of [
  "-env:UserInstallation", "-env:UserInstallation=", "-env:UserInstallation=/profile",
  "-env:UserInstallation=file:relative", "-env:UserInstallation=file://server/profile",
  "-env:UserInstallation=https://example.com/profile", "-env:UserInstallation=file:///bad%escape",
  "-env:UserInstallation=file:///profile?query", "-env:UserInstallation=file:///profile#fragment",
  "-env:UserInstallation=file:///profile%00", "-env:UserInstallation=file:///profile\nother",
  "-env:UserInstallation=file:///profile\\other", "-env:Other=file:///profile",
  "--env:UserInstallation=file:///profile"
]) {
  test(`rejects unsupported bootstrap option ${JSON.stringify(option)} before file access`, async () => {
    const fs = createMemoryFuseFileSystem();
    await writeFuseFile(fs, "/input.docx", input);
    const previous = Uint8Array.of(1, 2, 3);
    await writeFuseFile(fs, "/input.pdf", previous);
    const filesystem = new Proxy(fs, { get() { assert.fail("invalid options must not access files"); } });
    let stderr = "";
    const result = await runSofficeFileCli([profile, ...conversion, option], {
      filesystem, stdout: { async write() { assert.fail("unexpected output"); } },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
    });
    assert.equal(result.exitCode, 1);
    assert.equal(stderr, `Error in option: ${option}\n`);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), input);
    assert.deepEqual(await readFuseFile(fs, "/input.pdf"), previous);
  });
}

test("profile compatibility preserves cancellation and the existing PDF", async () => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController();
  const failure = new Error("cancel DOCX conversion");
  const previous = Uint8Array.of(1, 2, 3);
  await writeFuseFile(fs, "/input.docx", input);
  await writeFuseFile(fs, "/input.pdf", previous);
  const filesystem = new Proxy(fs, { get(target, key) {
    if (key === "publish") return async (...args: Parameters<NonNullable<typeof target.publish>>) => {
      controller.abort(failure);
      return target.publish!(...args);
    };
    const value = Reflect.get(target, key, target);
    return typeof value === "function" ? value.bind(target) : value;
  } });
  await assert.rejects(runSofficeFileCli([profile, ...conversion], {
    filesystem, signal: controller.signal, stdout: { async write() {} }, stderr: { async write() {} }
  }), error => error === failure);
  assert.deepEqual(await readFuseFile(fs, "/input.docx"), input);
  assert.deepEqual(await readFuseFile(fs, "/input.pdf"), previous);
  assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.docx", "input.pdf"]);
});
