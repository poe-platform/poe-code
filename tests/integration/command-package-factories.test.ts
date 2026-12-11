import { expect, it } from "vitest";
import type { CommandDefinition, VirtualShellPlugin } from "@poe-platform/safe-bash";
import { builtInDirectContextExecutors } from "../../packages/safe-bash/src/commands/internal.js";
import * as dos2unix from "@poe-platform/safe-bash/commands/dos2unix";
import * as csvkit from "@poe-platform/safe-bash/commands/csvkit";
import * as ssconvert from "@poe-platform/safe-bash/commands/ssconvert";
import * as csvcut from "@poe-platform/safe-bash/commands/csvcut";
import * as csvgrep from "@poe-platform/safe-bash/commands/csvgrep";
import * as diff3 from "@poe-platform/safe-bash/commands/diff3";
import * as htmlq from "@poe-platform/safe-bash/commands/htmlq";
import * as publicHtmlq from "../../packages/safe-bash/src/commands/htmlq/index.js";
import * as mmdc from "@poe-platform/safe-bash/commands/mmdc";
import * as pdftk from "@poe-platform/safe-bash/commands/pdftk";
import * as pdftoppm from "@poe-platform/safe-bash/commands/pdftoppm";
import * as pdftotext from "@poe-platform/safe-bash/commands/pdftotext";
import * as qpdf from "@poe-platform/safe-bash/commands/qpdf";
import * as soffice from "@poe-platform/safe-bash/commands/soffice";
import * as wkhtmltopdf from "@poe-platform/safe-bash/commands/wkhtmltopdf";

it("canonical factories preserve direct-context eligibility only for default limits", () => {
  for (const command of [...htmlq.createHtmlqCommands(), ...dos2unix.createDos2unixCommands()]) {
    expect(builtInDirectContextExecutors.has(command.execute)).toBe(true);
  }
  for (const command of [
    ...htmlq.createHtmlqCommands({ limits: { inputBytes: 1 } }),
    ...dos2unix.createDos2unixCommands({ limits: { maxInputBytes: 1 } })
  ]) {
    expect(builtInDirectContextExecutors.has(command.execute)).toBe(false);
  }
});

it("line-ending plugins check all duplicate names before registering commands", () => {
  const registered: string[] = [];
  const host = { commands: {
    has: (name: string) => name === "unix2dos",
    register: (command: CommandDefinition) => registered.push(command.name),
  } };
  expect(() => dos2unix.dos2unixCommands().setup(host as Parameters<VirtualShellPlugin["setup"]>[0])).toThrow("already registered");
  expect(registered).toEqual([]);
  dos2unix.dos2unixCommands({ replace: true }).setup(host as Parameters<VirtualShellPlugin["setup"]>[0]);
  expect(registered).toEqual(["dos2unix", "unix2dos"]);
});

it("csvkit exposes zero-argument command factories and preserves plugin registration", () => {
  const options: csvkit.CsvkitCommandsOptions = {};
  const commands = csvkit.createCsvkitCommands(options);
  expect(commands.map(command => command.name)).toEqual(expect.arrayContaining(['csvclean', 'csvcut', 'csvgrep', 'csvstat']));
  expect(csvkit.createCsvkitCommand().execute).toBeTypeOf("function");
  const plugin: VirtualShellPlugin = csvkit.csvkitCommands();
  const registered: CommandDefinition[] = [];
  const host = { commands: { register: (command: CommandDefinition) => registered.push(command), has: () => false } };
  plugin.setup(host as Parameters<VirtualShellPlugin["setup"]>[0]);
  expect(registered.map(command => command.name)).toEqual(commands.map(command => command.name));
});
it("ssconvert exposes zero-argument command factories and preserves plugin registration", () => {
  const options: ssconvert.SsconvertCommandsOptions = {};
  const commands = ssconvert.createSsconvertCommands(options);
  expect(commands.map(command => command.name)).toEqual(expect.arrayContaining(['ssconvert']));
  expect(ssconvert.createSsconvertCommand().execute).toBeTypeOf("function");
  const plugin: VirtualShellPlugin = ssconvert.ssconvertCommands();
  const registered: CommandDefinition[] = [];
  const host = { commands: { register: (command: CommandDefinition) => registered.push(command), has: () => false } };
  plugin.setup(host as Parameters<VirtualShellPlugin["setup"]>[0]);
  expect(registered.map(command => command.name)).toEqual(commands.map(command => command.name));
});
it("csvcut exposes zero-argument command factories and preserves plugin registration", () => {
  const options: csvcut.CsvcutCommandsOptions = {};
  const commands = csvcut.createCsvcutCommands(options);
  expect(commands.map(command => command.name)).toEqual(expect.arrayContaining(['csvcut']));
  expect(csvcut.createCsvcutCommand().execute).toBeTypeOf("function");
  const plugin: VirtualShellPlugin = csvcut.csvcutCommands();
  const registered: CommandDefinition[] = [];
  const host = { commands: { register: (command: CommandDefinition) => registered.push(command), has: () => false } };
  plugin.setup(host as Parameters<VirtualShellPlugin["setup"]>[0]);
  expect(registered.map(command => command.name)).toEqual(commands.map(command => command.name));
});
it("csvgrep exposes zero-argument command factories and preserves plugin registration", () => {
  const options: csvgrep.CsvgrepCommandsOptions = {};
  const commands = csvgrep.createCsvgrepCommands(options);
  expect(commands.map(command => command.name)).toEqual(expect.arrayContaining(['csvgrep']));
  expect(csvgrep.createCsvgrepCommand().execute).toBeTypeOf("function");
  const plugin: VirtualShellPlugin = csvgrep.csvgrepCommands();
  const registered: CommandDefinition[] = [];
  const host = { commands: { register: (command: CommandDefinition) => registered.push(command), has: () => false } };
  plugin.setup(host as Parameters<VirtualShellPlugin["setup"]>[0]);
  expect(registered.map(command => command.name)).toEqual(commands.map(command => command.name));
});
it("diff3 exposes zero-argument command factories and preserves plugin registration", () => {
  const options: diff3.Diff3CommandsOptions = {};
  const commands = diff3.createDiff3Commands(options);
  expect(commands.map(command => command.name)).toEqual(expect.arrayContaining(['diff3']));
  expect(diff3.createDiff3Command().execute).toBeTypeOf("function");
  const plugin: VirtualShellPlugin = diff3.diff3Commands();
  const registered: CommandDefinition[] = [];
  const host = { commands: { register: (command: CommandDefinition) => registered.push(command), has: () => false } };
  plugin.setup(host as Parameters<VirtualShellPlugin["setup"]>[0]);
  expect(registered.map(command => command.name)).toEqual(commands.map(command => command.name));
});
it("htmlq exposes zero-argument command factories and preserves plugin registration", () => {
  const options: htmlq.HtmlqCommandsOptions = {};
  const commands = htmlq.createHtmlqCommands(options);
  expect(commands.map(command => command.name)).toEqual(expect.arrayContaining(['htmlq']));
  expect(htmlq.createHtmlqCommand().execute).toBeTypeOf("function");
  const plugin: VirtualShellPlugin = htmlq.htmlqCommands();
  const registered: CommandDefinition[] = [];
  const host = { commands: { register: (command: CommandDefinition) => registered.push(command), has: () => false } };
  plugin.setup(host as Parameters<VirtualShellPlugin["setup"]>[0]);
  expect(registered.map(command => command.name)).toEqual(commands.map(command => command.name));
});
it("mmdc exposes zero-argument command factories and preserves plugin registration", () => {
  const options: mmdc.MmdcCommandsOptions = {};
  const commands = mmdc.createMmdcCommands(options);
  expect(commands.map(command => command.name)).toEqual(expect.arrayContaining(['mmdc']));
  expect(mmdc.createMmdcCommand().execute).toBeTypeOf("function");
  const plugin: VirtualShellPlugin = mmdc.mmdcCommands();
  const registered: CommandDefinition[] = [];
  const host = { commands: { register: (command: CommandDefinition) => registered.push(command), has: () => false } };
  plugin.setup(host as Parameters<VirtualShellPlugin["setup"]>[0]);
  expect(registered.map(command => command.name)).toEqual(commands.map(command => command.name));
});
it("pdftk exposes zero-argument command factories and preserves plugin registration", () => {
  const options: pdftk.PdftkCommandsOptions = {};
  const commands = pdftk.createPdftkCommands(options);
  expect(commands.map(command => command.name)).toEqual(expect.arrayContaining(['pdftk']));
  expect(pdftk.createPdftkCommand().execute).toBeTypeOf("function");
  const plugin: VirtualShellPlugin = pdftk.pdftkCommands();
  const registered: CommandDefinition[] = [];
  const host = { commands: { register: (command: CommandDefinition) => registered.push(command), has: () => false } };
  plugin.setup(host as Parameters<VirtualShellPlugin["setup"]>[0]);
  expect(registered.map(command => command.name)).toEqual(commands.map(command => command.name));
});
it("pdftoppm exposes zero-argument command factories and preserves plugin registration", () => {
  const options: pdftoppm.PdftoppmCommandsOptions = {};
  const commands = pdftoppm.createPdftoppmCommands(options);
  expect(commands.map(command => command.name)).toEqual(expect.arrayContaining(['pdftoppm', 'pdftocairo']));
  expect(pdftoppm.createPdftoppmCommand().execute).toBeTypeOf("function");
  const plugin: VirtualShellPlugin = pdftoppm.pdftoppmCommands();
  const registered: CommandDefinition[] = [];
  const host = { commands: { register: (command: CommandDefinition) => registered.push(command), has: () => false } };
  plugin.setup(host as Parameters<VirtualShellPlugin["setup"]>[0]);
  expect(registered.map(command => command.name)).toEqual(commands.map(command => command.name));
});
it("pdftotext exposes zero-argument command factories and preserves plugin registration", () => {
  const options: pdftotext.PdftotextCommandsOptions = {};
  const commands = pdftotext.createPdftotextCommands(options);
  expect(commands.map(command => command.name)).toEqual(expect.arrayContaining(['pdftotext', 'pdftohtml']));
  expect(pdftotext.createPdftotextCommand().execute).toBeTypeOf("function");
  const plugin: VirtualShellPlugin = pdftotext.pdftotextCommands();
  const registered: CommandDefinition[] = [];
  const host = { commands: { register: (command: CommandDefinition) => registered.push(command), has: () => false } };
  plugin.setup(host as Parameters<VirtualShellPlugin["setup"]>[0]);
  expect(registered.map(command => command.name)).toEqual(commands.map(command => command.name));
});
it("qpdf exposes zero-argument command factories and preserves plugin registration", () => {
  const options: qpdf.QpdfCommandsOptions = {};
  const commands = qpdf.createQpdfCommands(options);
  expect(commands.map(command => command.name)).toEqual(expect.arrayContaining(['qpdf']));
  expect(qpdf.createQpdfCommand().execute).toBeTypeOf("function");
  const plugin: VirtualShellPlugin = qpdf.qpdfCommands();
  const registered: CommandDefinition[] = [];
  const host = { commands: { register: (command: CommandDefinition) => registered.push(command), has: () => false } };
  plugin.setup(host as Parameters<VirtualShellPlugin["setup"]>[0]);
  expect(registered.map(command => command.name)).toEqual(commands.map(command => command.name));
});
it("soffice exposes zero-argument command factories and preserves plugin registration", () => {
  const options: soffice.SofficeCommandsOptions = {};
  const commands = soffice.createSofficeCommands(options);
  expect(commands.map(command => command.name)).toEqual(expect.arrayContaining(['soffice', 'libreoffice']));
  expect(soffice.createSofficeCommand().execute).toBeTypeOf("function");
  const plugin: VirtualShellPlugin = soffice.sofficeCommands();
  const registered: CommandDefinition[] = [];
  const host = { commands: { register: (command: CommandDefinition) => registered.push(command), has: () => false } };
  plugin.setup(host as Parameters<VirtualShellPlugin["setup"]>[0]);
  expect(registered.map(command => command.name)).toEqual(commands.map(command => command.name));
});
it("wkhtmltopdf exposes zero-argument command factories and preserves plugin registration", () => {
  const options: wkhtmltopdf.WkhtmltopdfCommandsOptions = {};
  const commands = wkhtmltopdf.createWkhtmltopdfCommands(options);
  expect(commands.map(command => command.name)).toEqual(expect.arrayContaining(['wkhtmltopdf']));
  expect(wkhtmltopdf.createWkhtmltopdfCommand().execute).toBeTypeOf("function");
  const plugin: VirtualShellPlugin = wkhtmltopdf.wkhtmltopdfCommands();
  const registered: CommandDefinition[] = [];
  const host = { commands: { register: (command: CommandDefinition) => registered.push(command), has: () => false } };
  plugin.setup(host as Parameters<VirtualShellPlugin["setup"]>[0]);
  expect(registered.map(command => command.name)).toEqual(commands.map(command => command.name));
});

it("htmlq public facade exposes the family factory and options", () => {
  const options: publicHtmlq.HtmlqCommandsOptions = {};
  const command = publicHtmlq.createHtmlqCommands(options)[0];
  expect(command.name).toBe(htmlq.createHtmlqCommands(options)[0].name);
  expect(builtInDirectContextExecutors.has(command.execute)).toBe(true);
  expect(builtInDirectContextExecutors.has(publicHtmlq.createHtmlqCommands({ limits: { inputBytes: 1 } })[0].execute)).toBe(false);
});
