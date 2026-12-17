import { readFileSync } from "node:fs";

// Final vendoring step: preserve the decoder's existing local adaptations.
const source = readFileSync(0, "utf8");
const assignment = "BaseException.constructor = BaseException;";
if (!source.includes('const pdfjsVersion = "4.1.392";') || source.split(assignment).length !== 2) {
  throw new Error("PDF.js image decoder version or exception constructor source marker changed");
}
process.stdout.write(source.replace(assignment, 'Object.defineProperty(BaseException, "constructor", { value: BaseException, writable: true, enumerable: true, configurable: true });'));
