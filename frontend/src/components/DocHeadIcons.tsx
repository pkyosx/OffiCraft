// The pencil and the version-history icon on a document's first line. Every
// surface that edits a document or shows its history draws them from here, at
// the task card's icon-button size, so the pair looks the same everywhere.

import type { ReactNode } from "react";
import { useI18n } from "../i18n";
import { FileClockIcon, PencilIcon } from "./icons";
import "./card-head.css";

interface IconButtonProps {
  onClick: () => void;
  disabled?: boolean;
  testId?: string;
  /** Which document the button acts on, appended to its accessible name so a
   * list of cards does not read as a row of identical buttons. */
  subject?: string;
}

const named = (label: string, subject?: string) =>
  subject ? `${label} ${subject}` : label;

export function EditIconButton({
  label,
  onClick,
  disabled,
  testId,
  subject,
}: IconButtonProps & { label: string }) {
  return (
    <button
      type="button"
      className="card-head__icon-btn"
      data-testid={testId}
      aria-label={named(label, subject)}
      data-hint={label}
      disabled={disabled}
      onClick={onClick}
    >
      <PencilIcon size={14} />
    </button>
  );
}

export function HistoryIconButton({
  label,
  onClick,
  disabled,
  testId,
  subject,
}: IconButtonProps & { label?: string }) {
  const { t } = useI18n();
  const name = label ?? t.settings.historyTitle;
  return (
    <button
      type="button"
      className="card-head__icon-btn"
      data-testid={testId}
      aria-label={named(name, subject)}
      data-hint={name}
      disabled={disabled}
      onClick={onClick}
    >
      <FileClockIcon size={14} />
    </button>
  );
}

/** The pencil, then whatever opens the history (a `HistoryIconButton`, or a
 * `DocumentHistoryEntry` that draws one and owns its window). */
export function EditHistoryIcons({
  edit,
  history,
}: {
  edit?: IconButtonProps & { label: string };
  history?: ReactNode;
}) {
  return (
    <span className="card-head__icons">
      {edit && <EditIconButton {...edit} />}
      {history}
    </span>
  );
}
