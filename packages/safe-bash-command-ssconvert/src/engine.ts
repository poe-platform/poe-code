import { createEngine as createSpreadsheetEngine } from "@poe-code/spreadsheet-engine";
import { SsconvertError } from "./contracts.js";
import type { Engine, EngineOptions } from "./contracts.js";
import { sourceProviders } from "./codecs/providers.generated.js";
import { snapshotFormats } from "./codecs/format-provider.js";
import { createRegistry } from "./codecs/registry.js";
import { createImageRendering } from "./rendering/images/index.js";
import { excelTextGeneralNumber } from "./text-general.js";

export { defaultSsconvertLimits } from "@poe-code/spreadsheet-engine";

/** Compatibility composition: native format defaults and optional rendering services. */
export function createEngine(supplied: EngineOptions = {}): Engine {
  const formats = snapshotFormats(supplied.formats ?? sourceProviders);
  const codecs = supplied.codecs ?? [];
  const registry = createRegistry(codecs, formats);
  return createSpreadsheetEngine({ ...supplied, formats, codecs,
    textGeneralNumber: supplied.textGeneralNumber ?? excelTextGeneralNumber,
    fonts: "fonts" in supplied ? supplied.fonts : {
      async resolve({family, bold, italic, maxBytes, signal}) {
        signal.throwIfAborted();
        const {defaultFontData} = await import("./rendering/print/default-font-data.js");
        const {readZipArchiveEntries} = await import("@poe-code/office-package/zip-sync");
        signal.throwIfAborted();
        const name = family.trim().toLowerCase();
        const fonts = ["serif", "dejavu serif", "times", "times new roman", "liberation serif"].includes(name)
          ? defaultFontData.DejaVuSerif
          : ["monospace", "dejavu sans mono", "courier", "courier new", "liberation mono", "jetbrains mono"].includes(name)
            ? defaultFontData.DejaVuSansMono : defaultFontData.DejaVuSans;
        const face = fonts[bold ? italic ? "BoldItalic" : "Bold" : italic ? "Italic" : "Regular"];
        if (face.size > maxBytes) throw new SsconvertError("resource-limit", "ssconvert PDF font bytes limit exceeded");
        const encoded = atob(face.zip), bytes = new Uint8Array(encoded.length);
        for (let index = 0; index < encoded.length; index++) bytes[index] = encoded.charCodeAt(index);
        return readZipArchiveEntries(bytes).get("font.ttf")!;
      }
    },
    rendering: supplied.rendering ?? createImageRendering(),
    clipboard: supplied.clipboard ?? {
      async serialize(book, target, range, context) {
        const { serializeClipboard } = await import("./conversion/clipboard.js");
        return serializeClipboard(book, target, range, context, id => registry.select("write", id));
      }
    }
  });
}
