import { CONSOLE_SHELL } from "../consoleShell/mode";
import { useChannelStatus } from "../hooks/useChannelStatus";
import { useDeveloperMode } from "../hooks/useDeveloperMode";
import { useI18n } from "../i18n";
import { ChevronLeftIcon, ChevronRightIcon, GearIcon } from "./icons";
import "./profile-dropdown.css";

/** 頭像選單 › 端到端防護: the way to 通道加密 and 網站簽章, each with whether it is on. */
export function EndToEndProtectionMenu({
  onBack,
  onOpenChannel,
  onOpenSignature,
}: {
  onBack: () => void;
  onOpenChannel: () => void;
  onOpenSignature: () => void;
}) {
  const { t } = useI18n();
  const c = t.channel;
  const { status } = useChannelStatus();
  const developerMode = useDeveloperMode();
  const consolePage = status?.consolePage;

  return (
    <>
      <button type="button" className="profile-dd__back" onClick={onBack}>
        <ChevronLeftIcon size={16} />
        <span>{c.protectionTitle}</span>
      </button>

      <button type="button" className="profile-dd__row" data-testid="profile-channel-row" onClick={onOpenChannel}>
        <span className="profile-dd__row-icon"><GearIcon size={16} /></span>
        <span className="profile-dd__row-body">
          <span className="profile-dd__row-title">{c.menuTitle}</span>
          <span className="profile-dd__row-sub">{status ? (status.enforce ? c.enforced : c.notEnforced) : ""}</span>
        </span>
        <ChevronRightIcon size={16} className="profile-dd__row-chevron" />
      </button>

      {/* One that is on stays, or it could not be turned off. In a console opened
          from the page, 更換站台 is behind this row, whatever the status says. */}
      {(CONSOLE_SHELL || (consolePage && (developerMode || consolePage.enabled))) && (
        <button type="button" className="profile-dd__row" data-testid="profile-signature-row" onClick={onOpenSignature}>
          <span className="profile-dd__row-icon"><GearIcon size={16} /></span>
          <span className="profile-dd__row-body">
            <span className="profile-dd__row-title">{c.signatureTitle}</span>
            <span className="profile-dd__row-sub">{status ? (status.enforce && consolePage?.enabled ? c.signatureOn : c.signatureOff) : ""}</span>
          </span>
          <ChevronRightIcon size={16} className="profile-dd__row-chevron" />
        </button>
      )}
    </>
  );
}
