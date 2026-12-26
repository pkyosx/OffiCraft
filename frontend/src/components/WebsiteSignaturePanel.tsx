import { CONSOLE_SHELL } from "../consoleShell/mode";
import { useChannelStatus } from "../hooks/useChannelStatus";
import { useI18n } from "../i18n";
import { ConsolePageSection } from "./ConsolePageSection";
import { ConsoleShellStationRow } from "./ConsoleShellStation";
import { ChevronLeftIcon } from "./icons";
import "./profile-dropdown.css";

/** 頭像選單 › 端到端防護 › 網站簽章. */
export function WebsiteSignaturePanel({ onBack }: { onBack: () => void }) {
  const { t } = useI18n();
  const c = t.channel;
  const { status, error, refresh } = useChannelStatus();

  return (
    <>
      <button type="button" className="profile-dd__back" onClick={onBack}>
        <ChevronLeftIcon size={16} />
        <span>{c.signatureTitle}</span>
      </button>
      <div className="profile-dd__form profile-dd__channel" data-testid="signature-panel">
        <div className="profile-dd__hint">
          {c.signatureSummary}
          {CONSOLE_SHELL ? c.signatureAtOfficialPage : c.signatureAtStationAddress}
        </div>
        {!status && error && (
          <>
            <div className="profile-dd__error">{c.loadFailed}</div>
            <button type="button" className="profile-dd__submit" onClick={() => void refresh()}>
              {c.retry}
            </button>
          </>
        )}
        {status?.consolePage && (
          <ConsolePageSection page={status.consolePage} enforce={status.enforce} refresh={refresh} />
        )}
        <ConsoleShellStationRow />
      </div>
    </>
  );
}
