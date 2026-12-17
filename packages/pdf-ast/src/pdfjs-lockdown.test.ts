import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";
import { expect, it } from "vitest";

for (const module of ["fonts", "image-decoders"]) {
  for (const lockdown of [false, true]) {
    it(`imports PDF.js ${module} in a fresh process (lockdown: ${lockdown})`, () => {
      const url = new URL(`./vendor/pdfjs-${module}.mjs`, import.meta.url).href;
      const env = { ...process.env };
      delete env.FORCE_COLOR;
      const result = spawnSync(process.execPath, ["--input-type=module", "-e", `
        import assert from "node:assert/strict";
        if (${lockdown}) Object.defineProperty(Function.prototype, "constructor", { writable: false, configurable: false });
        const inherited = Object.getOwnPropertyDescriptor(Function.prototype, "constructor");
        const api = await import(${JSON.stringify(url)});
        assert.deepEqual(Object.getOwnPropertyDescriptor(Function.prototype, "constructor"), inherited);
        let diagnostic;
        try {
          ${module === "fonts"
            ? "new api.FlateStream(new api.Stream(new Uint8Array())).getBytes();"
            : "new api.JpegImage().parse(new Uint8Array());"}
        } catch (error) { diagnostic = error; }
        assert.ok(diagnostic instanceof Error);
        assert.equal(diagnostic.name, ${JSON.stringify(module === "fonts" ? "FormatError" : "JpegError")});
        assert.equal(diagnostic.message, ${JSON.stringify(module === "fonts" ? "Invalid header in flate stream: -1, -1" : "JPEG error: SOI not found")});
        const base = Object.getPrototypeOf(diagnostic.constructor);
        assert.deepEqual(Object.getOwnPropertyDescriptor(base, "constructor"), {
          value: base, writable: true, enumerable: true, configurable: true,
        });
        assert.equal(Object.getPrototypeOf(base), Function.prototype);
        assert.deepEqual(Object.getOwnPropertyDescriptor(Function.prototype, "constructor"), inherited);
      `], { encoding: "utf8", env });
      expect(result.error).toBeUndefined();
      expect(result.stderr).toBe("");
      expect(result.status).toBe(0);
      expect(result.stdout).toBe("");
    });
  }
}

it("reapplies decoder vendoring without other changes and rejects source drift", () => {
  const vendored = readFileSync(new URL("./vendor/pdfjs-image-decoders.mjs", import.meta.url), "utf8");
  const assignment = "BaseException.constructor = BaseException;";
  const source = vendored.replace('Object.defineProperty(BaseException, "constructor", { value: BaseException, writable: true, enumerable: true, configurable: true });', assignment);
  const script = fileURLToPath(new URL("../scripts/patch-pdfjs-image-decoders.mjs", import.meta.url));
  const patched = spawnSync(process.execPath, [script], { input: source, encoding: "utf8", maxBuffer: 2 * 1024 * 1024 });
  expect(patched.status).toBe(0);
  expect(patched.stdout).toBe(vendored);
  for (const input of [vendored, source + assignment, source.replace('"4.1.392"', '"5.0.0"')]) {
    const result = spawnSync(process.execPath, [script], { input, encoding: "utf8" });
    expect(result.status).toBe(1);
    expect(result.stderr).toContain("PDF.js image decoder version or exception constructor source marker changed");
    expect(result.stdout).toBe("");
  }
});
