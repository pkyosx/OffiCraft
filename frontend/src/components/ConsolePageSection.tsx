import { useId, useState, type FormEvent } from "react";
import { api } from "../api";
import { isHttpStatus, serverMessageOf } from "../api/errors";
import { CONSOLE_SHELL } from "../consoleShell/mode";
import { stationPublicOrigin } from "../consoleShell/station";
import { stationFragment } from "../consoleShell/stationLink";
import { adoptConsolePage } from "../hooks/useChannelStatus";
import { useI18n } from "../i18n";
import { isSameConsolePage } from "../lib/consolePageUrl";
import type { ChannelStatusView, ConsolePageView } from "../types";
import { ConfirmModal } from "./ConfirmModal";
import { ExternalLinkIcon } from "./icons";
import { InfoHint } from "./InfoHint";
import "./member-detail.css";
import "./profile-dropdown.css";

interface Failure {
  text: string;
  detail: string;
  /** What the save asked for, when the station may still turn out to have stored
   * it: the answer can be lost, or the save can finish after the status was read. */
  asked?: SaveRequest;
}

interface SaveRequest {
  enabled: boolean;
  url: string;
}

function isStored(asked: SaveRequest, page: ConsolePageView): boolean {
  return asked.enabled === page.enabled && (!asked.enabled || isSameConsolePage(asked.url, page.url));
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
  const urlId = useId();
  const [typed, setTyped] = useState<string | null>(null);
  const [confirming, setConfirming] = useState<"off" | "change" | null>(null);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<Failure | null>(null);

  const on = enforce && page.enabled;
  const url = typed ?? page.url;
  const changed = !isSameConsolePage(url, page.url);
  const isDefault = isSameConsolePage(url, page.defaultUrl);

  if (failure?.asked && isStored(failure.asked, page)) {
    setFailure(null);
    setTyped(null);
  }

  async function save(enabled: boolean, nextUrl: string) {
    setBusy(true);
    setFailure(null);
    try {
      adoptConsolePage(await api.setConsolePage(enabled, nextUrl));
      setTyped(null);
      void refresh();
    } catch (err) {
      const reason = serverMessageOf(err);
      if (isHttpStatus(err, 422)) {
        setFailure({ text: c.consolePageUrlRefused, detail: reason && `${c.requestTechnicalDetail.trimStart()}${reason}` });
      } else {
        const read = await refresh();
        setFailure({
          text: read ? c.consolePageSaveFailed : c.consolePageSaveUnknown,
          detail: reason,
          asked: { enabled, url: nextUrl },
        });
      }
    } finally {
      setConfirming(null);
      setBusy(false);
    }
  }

  // Saving an address also turns the page on, and the status on screen can be
  // older than someone else turning it off.
  async function changeAddress() {
    setBusy(true);
    const read = await refresh();
    if (read?.enforce && read.consolePage?.enabled) {
      await save(true, url.trim());
      return;
    }
    setFailure({ text: read ? c.consolePageOffMeanwhile : c.consolePageSaveFailed, detail: "" });
    setConfirming(null);
    setBusy(false);
  }

  function edit(next: string) {
    setTyped(next);
    setFailure(null);
  }

  function handleSubmit(e: FormEvent) {
    e.preventDefault();
    if (!busy && changed && url.trim()) setConfirming("change");
  }

  const failed = failure && (
    <div data-testid="console-page-error" role="alert">
      <div className="profile-dd__error">{failure.text}</div>
      {failure.detail && <div className="profile-dd__error">{failure.detail}</div>}
    </div>
  );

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
          onClick={() => (on ? setConfirming("off") : void save(true, page.url))}
        >
          <span className="mp-toggle__knob" />
        </button>
      </div>
      {!enforce && <div className="profile-dd__hint">{c.consolePageNeedsEnforce}</div>}
      {enforce && !on && failed}

      {on && (
        <form className="profile-dd__console-page-form" onSubmit={handleSubmit}>
          <div className="profile-dd__console-page-field">
            <div>
              <label htmlFor={urlId} className="profile-dd__field-label">{c.consolePageUrl}</label>
              <InfoHint about={c.consolePageUrl} hint={c.consolePageUrlHint} />
            </div>
            <div className="profile-dd__console-page-address">
              <input
                id={urlId}
                className="profile-dd__input"
                type="text"
                inputMode="url"
                autoComplete="off"
                autoCapitalize="none"
                autoCorrect="off"
                spellCheck={false}
                value={url}
                disabled={busy}
                onChange={(e) => edit(e.target.value)}
              />
              {/* It opens the stored address, so not beside another one being typed. */}
              {!changed && !CONSOLE_SHELL && (
                <a
                  className="profile-dd__console-page-open"
                  href={page.url + stationFragment(stationPublicOrigin())}
                  target="_blank"
                  rel="noopener noreferrer"
                  aria-label={c.consolePageOpen}
                  title={c.consolePageOpen}
                >
                  <ExternalLinkIcon size={16} />
                </a>
              )}
            </div>
          </div>
          {failed}
          {(changed || !isDefault) && (
            <div className="profile-dd__console-page-actions">
              {changed && (
                <button type="submit" className="profile-dd__submit" disabled={busy || !url.trim()}>
                  {c.consolePageSave}
                </button>
              )}
              {!isDefault && (
                <button type="button" className="profile-dd__chip" disabled={busy} onClick={() => edit(page.defaultUrl)}>
                  {c.consolePageUseDefault}
                </button>
              )}
            </div>
          )}
        </form>
      )}

      {confirming && (
        <ConfirmModal
          testId="console-page-confirm"
          danger
          busy={busy}
          title={confirming === "off" ? c.consolePageOffTitle : c.consolePageChangeTitle}
          cancelLabel={c.cancel}
          confirmLabel={confirming === "off" ? c.consolePageOff : c.consolePageChange}
          body={
            confirming === "off" ? (
              <>
                {CONSOLE_SHELL && <strong className="profile-dd__console-page-self">{c.consolePageOffThisBrowser}</strong>}
                <div>{c.consolePageOffConfirm}</div>
              </>
            ) : (
              <>
                <div>{c.consolePageChangeConfirm}</div>
                {CONSOLE_SHELL && <strong className="profile-dd__console-page-self">{c.consolePageChangeThisBrowser}</strong>}
              </>
            )
          }
          onCancel={() => setConfirming(null)}
          onConfirm={() => void (confirming === "off" ? save(false, page.url) : changeAddress())}
        />
      )}
    </section>
  );
}
