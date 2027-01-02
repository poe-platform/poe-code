import { CommandRegistry, type CommandDefinition } from "../contracts/index.js";
import { createOptionalCommands, createPandocCommand, createExiftoolCommands } from "../lazy-optional.js";
import { createMmdcCommands } from "../lazy-mmdc.js";
import { createYqCommands } from "../commands/yq/index.js";
import { createHtmlqCommands } from "../commands/htmlq/index.js";
import { createDiff3Commands } from "../commands/diff3/index.js";
import { createUnrtfCommands } from "../commands/unrtf/index.js";
import { createCsvcutCommands } from "../commands/csvcut/index.js";
import { createCsvgrepCommands } from "../commands/csvgrep/index.js";
import { createOpCommands } from "../commands/op/index.js";

export function createPortableAgentCommands(hasCommand?: (name: string) => boolean): readonly CommandDefinition[] {
  return new CommandRegistry([
    ...createYqCommands(),
    ...createHtmlqCommands(),
    ...createDiff3Commands(),
    ...createExiftoolCommands(),
    ...createUnrtfCommands(),
    ...createMmdcCommands(),
    ...createOpCommands(),
    ...createOptionalCommands({ families: ["ffmpeg", "soffice"] }),
    createPandocCommand({}, hasCommand),
    ...createOptionalCommands({ families: [
      "ssconvert", "pdfinfo", "pdftotext",
      "pdfimages", "pdftoppm", "pdftk", "qpdf", "sips", "imagemagick",
      "wkhtmltopdf", "csvkit", "openscad", "vega",
    ] }),
    // Dedicated CSV implementations take precedence over CSVKit fallbacks.
    ...createCsvcutCommands(),
    ...createCsvgrepCommands(),
  ]).list();
}
