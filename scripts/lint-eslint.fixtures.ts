import { createFsFromVolume, Volume } from "memfs";
import tseslint from "typescript-eslint";
export { lintRoot, main, parseLintArguments, printLintResult } from "./lint-eslint.mjs";

export const root = "/lint-owned";

export function model(files: Record<string, string> = {}) {
  const volume = Volume.fromJSON(Object.fromEntries(Object.entries(files).map(([path, text]) => [root + "/" + path, text])));
  volume.mkdirSync(root, { recursive: true });
  const memory = createFsFromVolume(volume);
  const operations: string[] = [];
  const fileSystem = { ...memory, readFileSync(path: string) {
    operations.push(path);
    return memory.readFileSync(path);
  } };
  const config = [
    { ignores: ["out/**", "**/node_modules/**"] },
    { files: ["**/*.js", "**/*.mjs", "**/*.cjs"], rules: { "no-undef": "error", "no-unused-vars": "warn" } },
    { files: ["**/*.ts", "**/*.tsx", "**/*.mts", "**/*.cts"], languageOptions: { parser: tseslint.parser }, rules: { "no-undef": "error" } },
  ];
  return { root, volume, memory, fileSystem, operations, config };
}
