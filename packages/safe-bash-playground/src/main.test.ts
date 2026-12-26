import { readFileSync } from "node:fs";
import { JSDOM } from "jsdom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createSession, type PlaygroundSession } from "./session.js";

// Keep the real session and filesystem; these editor tests do not run shell commands.
vi.mock("./engine/index.js", async () => ({
  ...await import("@poe-code/safe-fs/core"),
  supportedCommands: [],
  browserLimits: { maxOutputBytes: 65536, maxSourceBytes: 16384, maxCommands: 1000, maxLoopIterations: 1000 }
}));
vi.mock("./execution.js", () => ({ executeInWorker: vi.fn() }));
vi.mock("./session.js", async (importOriginal) => ({
  ...await importOriginal<typeof import("./session.js")>(),
  createSession: vi.fn()
}));

const fixtures = [
  { name: "crlf", text: "alpha\r\nbeta\r\n", displayed: "alpha\nbeta\n" },
  { name: "cr", text: "alpha\rbeta\r", displayed: "alpha\nbeta\n" },
  { name: "mixed", text: "alpha\r\nbeta\rgamma\n", displayed: "alpha\nbeta\ngamma\n" },
  { name: "lf", text: "alpha\nbeta\n", displayed: "alpha\nbeta\n" },
  { name: "bom", text: "\uFEFFalpha\nbeta\n", displayed: "\uFEFFalpha\nbeta\n" },
  { name: "empty", text: "", displayed: "" },
  { name: "unicode", text: "Zażółć 😀\n", displayed: "Zażółć 😀\n" }
];
const html = readFileSync(new URL("../index.html", import.meta.url), "utf8");
const binaryBytes = new Uint8Array([0, 255, 128, 13, 10]);
let dom: JSDOM;
let session: PlaygroundSession;
let downloads: Blob[];

function element<T extends HTMLElement = HTMLElement>(id: string): T {
  return document.getElementById(id) as T;
}

function expectClean(): void {
  expect(element("preview").dataset.dirty).toBe("false");
  expect(element<HTMLButtonElement>("save-file-button").disabled).toBe(true);
  expect(element("preview-name").textContent).not.toContain("Unsaved");
  expect(document.querySelector("dialog")).toBeNull();
  const unload = new dom.window.Event("beforeunload", { cancelable: true });
  dom.window.dispatchEvent(unload);
  expect(unload.defaultPrevented).toBe(false);
}

async function open(name: string): Promise<void> {
  document.querySelector<HTMLButtonElement>(`button[data-path="/home/uploads/${name}.txt"]`)!.click();
  await vi.waitFor(() => {
    expect(element("preview-name").title).toBe(`/home/uploads/${name}.txt`);
    expect(element<HTMLTextAreaElement>("editor").readOnly).toBe(false);
  });
}

function edit(text: string): void {
  element<HTMLTextAreaElement>("editor").value = text;
  element("editor").dispatchEvent(new dom.window.Event("input", { bubbles: true }));
}

async function download(): Promise<Uint8Array> {
  const count = downloads.length;
  element("download-file-button").click();
  await vi.waitFor(() => expect(downloads).toHaveLength(count + 1));
  return new Uint8Array(await downloads[count]!.arrayBuffer());
}

beforeEach(async () => {
  vi.resetModules();
  const actual = await vi.importActual<typeof import("./session.js")>("./session.js");
  session = await actual.createSession();
  await session.upload(fixtures.map(({ name, text }) => ({
    name: `${name}.txt`, data: new TextEncoder().encode(text)
  })));
  await session.upload([{ name: "binary.bin", data: binaryBytes }]);
  vi.mocked(createSession).mockResolvedValue(session);
  dom = new JSDOM(html, { url: "https://playground.test/" });
  vi.stubGlobal("window", dom.window);
  vi.stubGlobal("document", dom.window.document);
  vi.stubGlobal("Node", dom.window.Node);
  vi.stubGlobal("crossOriginIsolated", true);
  // jsdom implements textarea normalization, but not the dialog lifecycle.
  dom.window.HTMLDialogElement.prototype.showModal = function () {
    this.open = true;
  };
  dom.window.HTMLDialogElement.prototype.close = function () {
    this.open = false;
    this.dispatchEvent(new dom.window.Event("close"));
  };
  downloads = [];
  vi.spyOn(URL, "createObjectURL").mockImplementation((blob) => {
    downloads.push(blob);
    return "blob:playground-download";
  });
  vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => {});
  vi.spyOn(dom.window.HTMLAnchorElement.prototype, "click").mockImplementation(() => {});
  await import("./main.js");
  await vi.waitFor(() => expect(element("status-message").textContent).toContain("Ready."));
});

afterEach(() => {
  dom.window.close();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe.each(fixtures)("$name files in the editor", ({ name, text, displayed }) => {
  it("opens clean, downloads original bytes, and navigates without asking to save", async () => {
    await open(name);
    expect(element<HTMLTextAreaElement>("editor").value).toBe(displayed);
    expectClean();
    element("editor").dispatchEvent(new dom.window.KeyboardEvent("keydown", { key: "s", ctrlKey: true }));
    expect(await download()).toEqual(new TextEncoder().encode(text));
    await open(name === "lf" ? "unicode" : "lf");
    expectClean();
    await open(name);
    element("close-preview-button").click();
    await vi.waitFor(() => expect(element("preview").hidden).toBe(true));
    expectClean();
    expect(await session.readBytes(`/home/uploads/${name}.txt`)).toEqual(new TextEncoder().encode(text));
  });

  it("tracks real edits and becomes clean when the displayed baseline is restored", async () => {
    await open(name);
    edit(`${displayed}changed`);
    expect(element("preview").dataset.dirty).toBe("true");
    expect(element<HTMLButtonElement>("save-file-button").disabled).toBe(false);
    edit(displayed);
    expectClean();
    expect(await download()).toEqual(new TextEncoder().encode(text));
  });

  it("discards edits and downloads the unchanged bytes while leaving the editor clean", async () => {
    await open(name);
    edit(`${displayed}changed`);
    element("download-file-button").click();
    await vi.waitFor(() => expect(document.querySelector("dialog[open]")).not.toBeNull());
    document.querySelector<HTMLButtonElement>('dialog button[value="discard"]')!.click();
    await vi.waitFor(() => expect(downloads).toHaveLength(1));
    expect(element<HTMLTextAreaElement>("editor").value).toBe(displayed);
    expectClean();
    expect(new Uint8Array(await downloads[0]!.arrayBuffer())).toEqual(new TextEncoder().encode(text));
  });

  it("saves actual edits as UTF-8 with LF endings and establishes a new clean baseline", async () => {
    await open(name);
    const edited = `${displayed}edited 😀\n`;
    edit(edited);
    element("save-file-button").click();
    await vi.waitFor(() => expect(element("status-message").textContent).toContain("Saved"));
    expectClean();
    expect(await download()).toEqual(new TextEncoder().encode(edited));
    edit(`${edited}more`);
    edit(edited);
    expectClean();
  });
});

it("keeps binary files uneditable and downloads their original bytes", async () => {
  document.querySelector<HTMLButtonElement>('button[data-path="/home/uploads/binary.bin"]')!.click();
  await vi.waitFor(() => expect(element("editor").hidden).toBe(true));
  expect(element<HTMLTextAreaElement>("editor").readOnly).toBe(true);
  expectClean();
  expect(await download()).toEqual(binaryBytes);
});
