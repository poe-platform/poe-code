/** LibreOffice JSON FilterData uses a typed boolean for full-sheet export. */
export function singlePageSheets(filterOptions?: string): boolean {
  try {
    const option = JSON.parse(filterOptions ?? "{}").SinglePageSheets;
    return option?.type === "boolean" && (option.value === true || option.value === "true");
  } catch { return false; }
}
