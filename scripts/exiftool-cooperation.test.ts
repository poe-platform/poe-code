import { cooperationCases } from "./command-cooperation.fixture.js";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createExiftoolCommand } from "../packages/safe-bash-command-exiftool/src/index.js";
const pdf = PdfDocument.create(); pdf.addPage();
cooperationCases([
  ["exiftool", createExiftoolCommand, Array.from({ length: 10 }, (_, i) => `/doc${i}.pdf`), "", Object.fromEntries(Array.from({ length: 10 }, (_, i) => [`/doc${i}.pdf`, pdf.save()]))]
]);
