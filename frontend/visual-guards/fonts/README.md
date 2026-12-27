# Webfonts for the layout guards

Copies of the Google Fonts that `index.html` loads, for the CT guards only:
`loadProductionFonts` (`../productionFonts.ts`) serves them from this directory, so the guards make no network
requests. The product still loads its fonts from Google; nothing here ships.

- Source: the `fonts.googleapis.com/css2` stylesheet named in `frontend/index.html`, fetched with a desktop Chrome
  User-Agent, and the woff2 files on `fonts.gstatic.com` it points to.
- Kept: Schibsted Grotesk and Noto Sans TC, the two families the guards draw text in. Noto Serif TC (only reachable
  through a theme's `serif` font) and Ma Shan Zheng (used nowhere in `src`) are left out.
- Of each family, only the unicode-range subsets that cover a character in the guards that call
  `loadProductionFonts`, in the stories, or in `src` outside comments. Google's per-weight rules all point at one
  variable file per subset, so `fonts.css` has one rule per subset spanning those weights. A weight that is not a
  multiple of 100 (e.g. 550) therefore uses the variable axis here, while Google picks the nearest per-weight rule;
  `src` uses none.
- `loadProductionFonts` loads every face in `fonts.css` before the story mounts: Chrome fetches a subset only once
  text in it is drawn, so one fetched after mount would swap in between two measurements. Any request to Google
  Fonts after the helper is called fails the test.
- Licence: SIL Open Font License 1.1, `OFL-*.txt` (from `github.com/google/fonts`, `ofl/<family>/OFL.txt`).

## On a Linux runner

Text that no webfont draws uses the host's own font. `install-on-linux.sh` makes that Inter on a CI runner, because its
widths are close to macOS's; CI runs it before the guards. Chinese text there comes from the `fonts-noto-cjk` package.

## Refresh

From `frontend/`: `node visual-guards/fonts/refresh.mjs`. It rewrites `fonts.css`, the woff2 files and the licences.
Run it when `index.html` changes its font link, or when a guard fails with "visual-guards/fonts has no subset for …"
or "a font file fonts.css names is missing".
