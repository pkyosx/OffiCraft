import { useSyncExternalStore } from "react";
import { useI18n } from "../i18n";
import { reloadForChannelNeeded, subscribeReloadForChannel } from "../channel/browserChannel";
import "./status-banner.css";

export function ChannelReloadBanner(): JSX.Element | null {
  const { t } = useI18n();
  const needed = useSyncExternalStore(subscribeReloadForChannel, reloadForChannelNeeded);
  if (!needed) return null;
  return (
    <div className="status-banner" role="status" aria-live="polite" aria-label={t.channel.reloadBannerAria}>
      <span className="status-banner__dot" aria-hidden="true" />
      <span className="status-banner__title">{t.channel.reloadBannerTitle}</span>
      <span className="status-banner__body">{t.channel.reloadBannerBody}</span>
      <button type="button" className="status-banner__reload" onClick={() => window.location.reload()}>
        {t.channel.blockedReload}
      </button>
    </div>
  );
}
