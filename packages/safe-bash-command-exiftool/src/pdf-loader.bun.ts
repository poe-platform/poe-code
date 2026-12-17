declare const require: (specifier: string) => typeof import("./pdf.js");

// Bun's synchronous loader also remains lazy when bundled or compiled.
export function getPdf(): typeof import("./pdf.js") {
  return require("./pdf.js");
}
