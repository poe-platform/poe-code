import { build } from "esbuild";
import { owned } from "./support.js";

export const probeProgram = await build({
  entryPoints: [`${owned}/probe.ts`], bundle: true,
  platform: "node", format: "esm", target: "es2022", write: false,
  packages: "external",
});
