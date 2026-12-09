import path from "node:path";
import * as fileSystem from "node:fs/promises";
import { rewriteModuleSpecifiers } from "./module-specifiers.mjs";
import { selectConditionalTarget } from "./package-export-target.mjs";

export async function publishRootImagePackage(rootDir, files = fileSystem) {
  // Keep the PDF engine shared with its public export and leave workspace
  // output intact for the independently packaged scoped libraries.
  const codecs = new Map();
  for (const name of ["safe-bash-checksum-engine", "safe-bash-byte-codec-engine", "safe-bash-compression-engine"]) {
    const pkg = JSON.parse(await files.readFile(path.join(rootDir, "packages", name, "package.json"), "utf8"));
    for (const [route, target] of Object.entries(pkg.exports)) {
      const entry = selectConditionalTarget(target, new Set(["workerd", "browser", "import", "default"]));
      if (typeof entry !== "string" || !entry.startsWith("./dist/")) throw new Error("Invalid codec export: " + name + " " + route);
      codecs.set(name + (route === "." ? "" : route.slice(1)), "../packages/" + name + "/" + entry.slice(2));
    }
  }
  await files.mkdir(path.join(rootDir, "dist"), { recursive: true });
  for (const name of ["pdf-ast", "image-ast"]) {
    const filename = path.join(rootDir, "packages", name, "dist/index.js");
    const source = await files.readFile(filename, "utf8");
    const output = rewriteModuleSpecifiers(filename, source, specifier =>
      ["@poe-code/pdf-ast", "@poe-code/pdf-ast/image"].includes(specifier) ? "poe-code/safe-bash/pdf-ast"
        : ["@poe-code/safe-fs/contracts", "@poe-code/safe-fs/storage", "@poe-code/safe-fs/runtime-core"].includes(specifier) ? "poe-code/safe-fs/core"
        : codecs.get(specifier) ?? specifier
    );
    await files.writeFile(path.join(rootDir, "dist", `${name}.js`), output);
  }
}
