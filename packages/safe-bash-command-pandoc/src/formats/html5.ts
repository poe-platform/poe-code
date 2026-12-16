import type { FormatDescriptor } from "../formats.js";
import { writeHtml5 } from "../html-writer.js";
export default {
  name: "html5",
  writer: { format: "html5", math: "source", write: writeHtml5 },
  read: false,
  write: true,
  media: "text",
  inputEncoding: "utf8",
  suffixes: ["html", "htm"],
  extensions: {},
  options: {
    read: [],
    write: ["tocDepth", "css", "highlightStyle", "wrap", "numberSections", "toc", "ascii", "standalone", "metadata", "rawContent"]
  },
  aliases: {
    write: ["html"]
  }
} satisfies FormatDescriptor;
