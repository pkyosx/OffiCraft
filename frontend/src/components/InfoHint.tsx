import { useI18n } from "../i18n";
import { InstantHint } from "./InstantHint";
import "./info-hint.css";

/** Here, not in icons.tsx, so that no page can draw an ⓘ of its own. */
function InfoIcon() {
  return (
    <svg
      width={14}
      height={14}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={2}
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <circle cx="12" cy="12" r="10" />
      <path d="M12 16v-4" />
      <path d="M12 8h.01" />
    </svg>
  );
}

/** The ⓘ after a title that holds its explanation: hover or focus shows it, a
 * click or tap pins it (the only way to read it on a phone), and the click
 * never reaches the row or label around it. A settings row's explanation,
 * consequences included, goes in here; errors, empty states and current state
 * stay on the page. `about` is the title it explains, for the accessible name.
 *
 * Inside a button, pass `descriptionId` and point the button's
 * `aria-describedby` at it: a button may not hold a focusable element, so there
 * the ⓘ leaves the tab order and the accessibility tree, and the hint text is
 * kept as a hidden element the button is described by. */
function InfoHint({
  about,
  hint,
  descriptionId,
}: {
  about: string;
  hint: string;
  descriptionId?: string;
}) {
  const { t } = useI18n();
  if (descriptionId) {
    return (
      <>
        <InstantHint hint={hint} className="info-hint" data-testid="info-hint" focusable={false} aria-hidden="true">
          <InfoIcon />
        </InstantHint>
        <span id={descriptionId} hidden>
          {hint}
        </span>
      </>
    );
  }
  const name = `${t.common.infoAboutLead}${about}${t.common.infoAboutTail}`;
  return (
    <InstantHint
      hint={hint}
      className="info-hint"
      data-testid="info-hint"
      role="img"
      aria-label={name}
    >
      <InfoIcon />
    </InstantHint>
  );
}

/** A title followed by its ⓘ, the only way to draw one: in the title's own line
 * of text the icon is placed from the text's baseline, while a flex or grid row
 * would centre it on the line box, which sits elsewhere in every font. So `hint`
 * may be left out (no icon) and `about` names what the ⓘ explains when that is
 * not the whole title. `id` is on the title alone, so a control or dialog named
 * by it is not also named after the ⓘ. A wrapping title never leaves the icon
 * alone on the next line: see info-hint.css. */
export function TitleWithInfo({
  title,
  hint,
  about = title,
  id,
  descriptionId,
}: {
  title: string;
  hint?: string;
  about?: string;
  id?: string;
  /** See InfoHint: for a title inside a button. */
  descriptionId?: string;
}) {
  if (!hint) return <span id={id}>{title}</span>;
  return (
    <span className="info-hint__title">
      <span id={id} className="info-hint__text">
        {title}
      </span>
      <InfoHint about={about} hint={hint} descriptionId={descriptionId} />
    </span>
  );
}
