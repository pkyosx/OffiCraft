import { readFileSync, readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import type { Plugin } from "vite";

const MODULE_ID = "virtual:theme-colours";
const RESOLVED_ID = `\0${MODULE_ID}`;
const THEMES_DIR = fileURLToPath(new URL("../themes/", import.meta.url));
const FILE_SUFFIX = ".theme.json";

/** `virtual:theme-colours`: the colours of every shipped theme file by its file
 * stem, and how its background is laid out (null: it has none). A theme file is
 * over a megabyte, nearly all of it pictures. */
export function themeColoursModule(): Plugin {
  return {
    name: "oc-theme-colours",
    resolveId: (id) => (id === MODULE_ID ? RESOLVED_ID : undefined),
    load(id) {
      if (id !== RESOLVED_ID) return undefined;
      const files = readdirSync(THEMES_DIR).filter((file) => file.endsWith(FILE_SUFFIX));
      const themes = files.map((file) => {
        this.addWatchFile(THEMES_DIR + file);
        const { colors, backgrounds, backgroundModes } = JSON.parse(readFileSync(THEMES_DIR + file, "utf8"));
        const backgroundMode = backgrounds?.canvas ? (backgroundModes?.canvas ?? "tile") : null;
        return [file.slice(0, -FILE_SUFFIX.length), { colors, backgroundMode }];
      });
      return `export default ${JSON.stringify(Object.fromEntries(themes))};`;
    },
  };
}
