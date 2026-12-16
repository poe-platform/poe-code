import type {FormatDescriptor} from "../formats.js";
import {slideWriter} from "../slides.js";
export default {
  name: "revealjs", writer: slideWriter("revealjs"),
  read: false, write: true, media: "text", inputEncoding: "utf8",
  suffixes: [], extensions: {},
  options: {read: [], write: ["standalone", "rawContent", "wrap", "numberSections", "toc", "ascii"]}
} satisfies FormatDescriptor;
