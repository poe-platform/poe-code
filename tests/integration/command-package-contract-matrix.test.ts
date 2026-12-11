import { expect, test } from "vitest";
import { CommandRegistry, type CommandDefinition, type VirtualShellPlugin } from "@poe-platform/safe-bash";
import * as csvkit from "@poe-platform/safe-bash/commands/csvkit";
import * as ssconvert from "@poe-platform/safe-bash/commands/ssconvert";
import * as op from "@poe-platform/safe-bash/commands/op";
import * as pandoc from "@poe-platform/safe-bash/commands/pandoc";
import * as xmllint from "@poe-platform/safe-bash/commands/xmllint";
import * as xz from "@poe-platform/safe-bash/commands/xz";
import { pathToFileURL } from "node:url";
import { publishedEntry } from "../../scripts/safe-bash-published.fixture.js";
const fmt = await import(/* @vite-ignore */ pathToFileURL(publishedEntry("safe-bash-command-fmt", ".", "node")).href);
import * as imagemagick from "@poe-platform/safe-bash/commands/imagemagick";
import * as csvcut from "@poe-platform/safe-bash/commands/csvcut";
import * as csvgrep from "@poe-platform/safe-bash/commands/csvgrep";
import * as diff3 from "@poe-platform/safe-bash/commands/diff3";
import * as exiftool from "@poe-platform/safe-bash/commands/exiftool";
import * as fold from "@poe-platform/safe-bash/commands/fold";
import * as htmlq from "@poe-platform/safe-bash/commands/htmlq";
import * as mmdc from "@poe-platform/safe-bash/commands/mmdc";
import * as pdfimages from "@poe-platform/safe-bash/commands/pdfimages";
import * as pdfinfo from "@poe-platform/safe-bash/commands/pdfinfo";
import * as pdftk from "@poe-platform/safe-bash/commands/pdftk";
import * as pdftoppm from "@poe-platform/safe-bash/commands/pdftoppm";
import * as pdftotext from "@poe-platform/safe-bash/commands/pdftotext";
import * as qpdf from "@poe-platform/safe-bash/commands/qpdf";
import * as sips from "@poe-platform/safe-bash/commands/sips";
import * as soffice from "@poe-platform/safe-bash/commands/soffice";
import * as unrtf from "@poe-platform/safe-bash/commands/unrtf";
import * as wkhtmltopdf from "@poe-platform/safe-bash/commands/wkhtmltopdf";

const families: Record<string, Record<string, unknown>> = { csvkit, ssconvert, op, pandoc, xmllint, xz, fmt, imagemagick, csvcut, csvgrep, diff3, exiftool, fold, htmlq, mmdc, pdfimages, pdfinfo, pdftk, pdftoppm, pdftotext, qpdf, sips, soffice, unrtf, wkhtmltopdf };

for (const [name, exports] of Object.entries(families)) {
  test(`${name} provides optional single, family, and plugin factories`, () => {
    const title = name[0]!.toUpperCase() + name.slice(1);
    const single = exports[`create${title}Command`] as () => CommandDefinition;
    const family = exports[`create${title}Commands`] as () => readonly CommandDefinition[];
    const plugin = exports[`${name}Commands`] as () => VirtualShellPlugin;
    expect(single).toBeTypeOf("function");
    expect(family).toBeTypeOf("function");
    expect(plugin).toBeTypeOf("function");
    const command = single();
    expect(command.name).toBeTypeOf("string");
    expect(command.execute).toBeTypeOf("function");
    const commands = family();
    expect(commands.length).toBeGreaterThan(0);
    expect(commands.some(member => member.name === command.name)).toBe(true);
    const registry = new CommandRegistry();
    const instance = plugin();
    instance.setup({ commands: registry } as Parameters<VirtualShellPlugin["setup"]>[0]);
    for (const member of commands) expect(registry.has(member.name)).toBe(true);
  });
}
