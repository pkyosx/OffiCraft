/** The first language the browser asks for that a page here can speak. */
export function browserLanguage(preferred: readonly string[] = navigator.languages): "zh" | "en" {
  for (const tag of preferred) {
    const base = tag.toLowerCase().split("-")[0];
    if (base === "zh" || base === "en") return base;
  }
  return "en";
}
