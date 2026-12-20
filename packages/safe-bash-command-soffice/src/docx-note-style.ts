// Inline reference names follow Writer's ASCII-insensitive anchor mapping.
// Note-area labels intentionally keep their separate exact-name aliases.
export function docxNoteAnchorKind(name: string | undefined): "footnote" | "endnote" | undefined {
  if (name === undefined || name.length !== 18 && name.length !== 17) return undefined;
  let ascii = "";
  for (let index = 0; index < name.length; index++) {
    const code = name.charCodeAt(index);
    ascii += String.fromCharCode(code >= 65 && code <= 90 ? code + 32 : code);
  }
  if (ascii === "footnote reference") return "footnote";
  if (ascii === "endnote reference") return "endnote";
  return undefined;
}
