import { exiftoolRegistry } from "./registry.js";
import type { Resources } from "./resources.js";

/** Only package-owned reader capabilities; never load an external catalog. */
export function* listFormats(long: boolean, resources: Resources): Generator<string> {
  yield "Supported file extensions:\n";
  for (const name in exiftoolRegistry.formats) {
    const format = exiftoolRegistry.formats[name as keyof typeof exiftoolRegistry.formats];
    for (const extension of format.extensions) {
      const extent = extension.length + (long ? format.description.length + 8 : 3);
      resources.admit("work", extent);
      resources.admit("retained", extent * 2);
      yield "  " + (long ? extension.padEnd(6) + format.description : extension) + "\n";
    }
  }
}
