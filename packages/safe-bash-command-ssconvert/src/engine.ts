import { createEngine as createSpreadsheetEngine } from "@poe-code/spreadsheet-engine";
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
      async resolve() {
        const { suppliedDefaultFont } = await import("safe-bash-pdf-engine");
        return suppliedDefaultFont().bytes;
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
