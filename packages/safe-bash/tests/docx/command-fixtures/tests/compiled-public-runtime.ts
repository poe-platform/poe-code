import { readFileSync } from "node:fs";
import { findPackageJSON } from "node:module";
import { pathToFileURL } from "node:url";
import { Document, DocumentBudget } from "safe-bash-command-docx/sdk";

const manifestPath = findPackageJSON("safe-bash-command-docx", import.meta.url);
if (!manifestPath) throw new Error("Missing published DOCX package");
const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
const entry = new URL(manifest.exports["./sdk"].import, pathToFileURL(manifestPath)).href;

// A data module is external to Vitest's source aliases. Node loads the declared
// public import target and its complete compiled dependency graph.
export const compiledPublicRuntime = (import(/* @vite-ignore */ `data:text/javascript;base64,${Buffer.from(
  `export * from ${JSON.stringify(entry)};`
).toString("base64")}`) as Promise<typeof import("safe-bash-command-docx/sdk")>).then(runtime => {
  if (runtime.Document === Document || runtime.DocumentBudget === DocumentBudget)
    throw new Error("Compiled public runtime was replaced by a source alias.");
  return runtime;
});
