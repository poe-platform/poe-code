import { docxDisplayUppercase } from "./docx-small-caps.js";

/** Writer capitalizes after spaces/tabs without changing interior capitals or punctuation. */
export function odtCapitalize(value: string, wordStart: boolean, turkishCase = false): {text: string; wordStart: boolean} {
  let text = "";
  for (const character of value) {
    text += wordStart ? docxDisplayUppercase(character, turkishCase) : character;
    wordStart = character === " " || character === "\t";
  }
  return {text, wordStart};
}
