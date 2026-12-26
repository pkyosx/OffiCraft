// Bundled into the inline pre-paint script: no Vite-only syntax here.
import { applyThemeToRoot } from "./themePaint";

/** The external answer page's own look, over office-light's remaining colours. */
const PASTEL_COLORS = {
  "--color-bg": "#efe6ff",
  "--color-card": "#ffffff",
  "--color-border": "#d9d2ea",
  "--color-text": "#3a3350",
  "--color-text-strong": "#26223a",
  "--color-text-muted": "#6b6880",
  "--color-accent": "#5a45a8",
  "--color-accent-soft": "#efeaf9",
  "--color-accent-cta-bg": "#efeaf9",
  "--color-accent-cta-bg-hover": "#e3daf5",
  "--color-indigo": "#e3daf5",
  "--color-overlay": "#26223a",
  "--color-scrollbar-thumb": "#b9add6",
};

const PASTEL_CANVAS = {
  "--canvas-bg-image": "linear-gradient(160deg, #ffe3e6 0%, #efe6ff 48%, #dff0fb 100%)",
  "--canvas-bg-repeat": "no-repeat",
  "--canvas-bg-size": "cover",
};

/** Paints it on the document; returns the tokens to remove again. */
export function paintPastelLook(root: HTMLElement): string[] {
  root.dataset.theme = "office-light";
  const applied = applyThemeToRoot(root, { id: "pastel", name: "pastel", colors: PASTEL_COLORS });
  for (const [token, value] of Object.entries(PASTEL_CANVAS)) root.style.setProperty(token, value);
  return [...applied, ...Object.keys(PASTEL_CANVAS)];
}
