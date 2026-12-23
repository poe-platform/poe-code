import { exiftoolRegistry } from "./registry.js";
import { ResourceLimitError, type Resources } from "./resources.js";

/** Only package-owned capabilities; never load an external catalog. */
export function* listFormats(mode: true | "writable", long: boolean, resources: Resources): Generator<string> {
  yield mode === "writable" ? "Writable file extensions:\n" : "Supported file extensions:\n";
  for (const name in exiftoolRegistry.formats) {
    const format = exiftoolRegistry.formats[name as keyof typeof exiftoolRegistry.formats];
    if (mode === "writable" && !("writer" in format)) continue;
    for (const extension of format.extensions) {
      const extent = long ? Math.max(6, extension.length) + format.description.length + 3 : extension.length + 3;
      resources.admit("work", extent);
      resources.admit("retained", extent * 2);
      // The sink charges emitted bytes; refuse before constructing an oversized line.
      if (extent > resources.limits.maxOutputBytes - resources.usage.output) throw new ResourceLimitError("ExifTool output budget exceeded");
      yield "  " + (long ? extension.padEnd(6) + format.description : extension) + "\n";
    }
  }
}
