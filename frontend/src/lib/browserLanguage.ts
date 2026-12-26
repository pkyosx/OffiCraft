import { joinReadiness } from "../channel/browserChannel";

/** How long a page waits for the station before it speaks the browser's language. */
const STATION_LANGUAGE_WAIT_MS = 3000;

/** The language of a page read by someone who is not this station's owner: the
 * station's, which its questions are usually written in, or the browser's when
 * the station has chosen none or does not say. */
export async function visitorPageLanguage(): Promise<"zh" | "en"> {
  const station = await Promise.race([
    joinReadiness().then((r) => r.displayLanguage),
    new Promise<string>((resolve) => setTimeout(() => resolve(""), STATION_LANGUAGE_WAIT_MS)),
  ]).catch(() => "");
  return station === "zh" || station === "en" ? station : browserLanguage();
}

/** The first language the browser asks for that a page here can speak. */
export function browserLanguage(preferred: readonly string[] = navigator.languages): "zh" | "en" {
  for (const tag of preferred) {
    const base = tag.toLowerCase().split("-")[0];
    if (base === "zh" || base === "en") return base;
  }
  return "en";
}
