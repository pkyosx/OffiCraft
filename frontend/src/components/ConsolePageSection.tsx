import { useState } from "react";
import { api } from "../api";
import { serverMessageOf } from "../api/errors";
import { CONSOLE_SHELL } from "../consoleShell/mode";
import { stationPublicOrigin } from "../consoleShell/station";
import { stationFragment } from "../consoleShell/stationLink";
import { adoptConsolePage } from "../hooks/useChannelStatus";
import { useI18n } from "../i18n";
import type { ChannelStatusView, ConsolePageView } from "../types";
import { ConfirmModal } from "./ConfirmModal";
import { ExternalLinkIcon } from "./icons";
import "./member-detail.css";
import "./profile-dropdown.css";

interface Failure {
  text: string;
  detail: string;
  /** What the save asked for. The station may still turn out to have stored it:
   * the answer can be lost, or the save can finish after the status was read. */
  asked: boolean;
}

/** On 頭像選單 › 端到端防護 › 網站簽章: the one page on a static host from which
 * browsers may join this station. */
export function ConsolePageSection({
  page,
  enforce,
  refresh,
}: {
  page: ConsolePageView;
  enforce: boolean;
  refresh: () => Promise<ChannelStatusView | null>;
}) {
  const { t } = useI18n();
  const c = t.channel;
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<Failure | null>(null);

  const on = enforce && page.enabled;

  if (failure && failure.asked === page.enabled) setFailure(null);

  async function save(enabled: boolean) {
    setBusy(true);
    setFailure(null);
    try {
      adoptConsolePage(await api.setConsolePage(enabled));
      void refresh();
    } catch (err) {
      const read = await refresh();
      setFailure({
        text: read ? c.consolePageSaveFailed : c.consolePageSaveUnknown,
        detail: serverMessageOf(err),
        asked: enabled,
      });
    } finally {
      setConfirming(false);
      setBusy(false);
    }
  }

  return (
    <section className="profile-dd__console-page" data-testid="console-page">
      <div className="profile-dd__console-page-head">
        <span className="profile-dd__console-page-title">{c.consolePageTitle}</span>
        <button
          type="button"
          role="switch"
          aria-checked={on}
          aria-label={c.consolePageTitle}
          className={`mp-toggle${on ? " mp-toggle--on" : ""}`}
          disabled={!enforce || busy}
          onClick={() => (on ? setConfirming(true) : void save(true))}
        >
          <span className="mp-toggle__knob" />
        </button>
      </div>
      {!enforce && <div className="profile-dd__hint">{c.consolePageNeedsEnforce}</div>}
      {enforce && failure && (
        <div data-testid="console-page-error" role="alert">
          <div className="profile-dd__error">{failure.text}</div>
          {failure.detail && <div className="profile-dd__error">{failure.detail}</div>}
        </div>
      )}
      {on && !CONSOLE_SHELL && (
        <a
          className="profile-dd__row profile-dd__row--in-form"
          href={page.url + stationFragment(stationPublicOrigin())}
          target="_blank"
          rel="noopener noreferrer"
        >
          <span className="profile-dd__row-icon"><ExternalLinkIcon size={16} /></span>
          <span className="profile-dd__row-body">
            <span className="profile-dd__row-title">{c.consolePageOpen}</span>
            <span className="profile-dd__row-sub profile-dd__row-sub--address">
              {page.url.replace(/^https?:\/\//, "").replace(/\/$/, "")}
            </span>
          </span>
        </a>
      )}

      {confirming && (
        <ConfirmModal
          testId="console-page-confirm"
          danger
          busy={busy}
          title={c.consolePageOffTitle}
          cancelLabel={c.cancel}
          confirmLabel={c.consolePageOff}
          body={
            <>
              {CONSOLE_SHELL && <strong className="profile-dd__console-page-self">{c.consolePageOffThisBrowser}</strong>}
              <div>{c.consolePageOffConfirm}</div>
            </>
          }
          onCancel={() => setConfirming(false)}
          onConfirm={() => void save(false)}
        />
      )}
    </section>
  );
}
