export function numericLocale(name: string) {
  const fallback = { decimal: ".", thousands: "", groups: [3, 3] };
  if (["c", "posix", "c.utf-8", "c.utf8"].includes(name.toLowerCase())) return fallback;
  const language = name.split(".")[0]!.split("_").join("-");
  try {
    if (name.includes("@") || !Intl.NumberFormat.supportedLocalesOf([language]).length) return fallback;
    const parts = new Intl.NumberFormat(language, { numberingSystem: "latn", useGrouping: true }).formatToParts(123456789.5);
    return {
      decimal: parts.find(part => part.type === "decimal")!.value,
      thousands: parts.find(part => part.type === "group")?.value ?? "",
      groups: parts.filter(part => part.type === "integer").slice(-2).reverse().map(part => part.value.length),
    };
  } catch {
    return fallback;
  }
}
