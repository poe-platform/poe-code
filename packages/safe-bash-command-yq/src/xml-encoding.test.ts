import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createYqCommand } from "./index.js";

for (const encoding of ["UTF-16", "utf-16le", "UTF-16BE", "ISO-8859-1", "latin1"]) {
  for (const source of ["stdin", "file", "inplace"]) {
    test(`yq strict XML parser rejects ${encoding} declarations in UTF-8 ${source}`, async () => {
      const fs = createMemoryFuseFileSystem();
      const input = `<?xml version='1.0' encoding = '${encoding}'?><r>é😀</r>`;
      const original = new TextEncoder().encode(input);
      let stdout = "", stderr = "";
      try {
        if (source !== "stdin") await writeFuseFile(fs, "/doc.xml", original);
        const args = ["-p", "xml", "-o", "json", "-I", "0", ...(source === "inplace" ? ["-i"] : []), ".", ...(source === "stdin" ? [] : ["/doc.xml"])];
        const result = await createYqCommand().execute({
          command: "yq", ...createCommandArguments(args), cwd: "/", env: {}, fs,
          signal: new AbortController().signal, stdin: toByteSource(source === "stdin" ? original : ""),
          stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
          stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
        });
        assert.deepEqual({ exitCode: result.exitCode, stdout, stderr }, {
          exitCode: 1, stdout: "", stderr: "Error: bad xml input: Invalid XML: unsupported XML declaration\n",
        });
        if (source !== "stdin") assert.deepEqual(await readFuseFile(fs, "/doc.xml"), original);
      } finally { await fs.destroy(); }
    });
  }
}

for (const declaration of ["", '<?xml version="1.0" encoding="utf-8"?>', '<?xml version="1.0" encoding="UTF-8"?>']) {
  test(`yq strict XML parser accepts UTF-8 input ${declaration || "without a declaration"}`, async () => {
    const fs = createMemoryFuseFileSystem();
    let stdout = "", stderr = "";
    try {
      const result = await createYqCommand().execute({
        command: "yq", ...createCommandArguments(["-p", "xml", "-o", "json", "-I", "0", "."]), cwd: "/", env: {}, fs,
        signal: new AbortController().signal, stdin: toByteSource(`${declaration}<r>é😀</r>`),
        stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
      });
      assert.deepEqual({ exitCode: result.exitCode, stdout, stderr }, { exitCode: 0, stdout: JSON.stringify({ ...(declaration ? { "+p_xml": declaration.slice(6, -2) } : {}), r: "é😀" }) + "\n", stderr: "" });
    } finally { await fs.destroy(); }
  });
}
