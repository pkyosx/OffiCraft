import { useSyncExternalStore } from "react";
import { useI18n } from "../i18n";
import { channelReloadReason, subscribeReloadForChannel } from "../channel/browserChannel";
import "./status-banner.css";

export function ChannelReloadBanner(): JSX.Element | null {
  const { t } = useI18n();
  const reason = useSyncExternalStore(subscribeReloadForChannel, channelReloadReason);
  if (!reason) return null;
  return (
    <div className="status-banner" role="status" aria-live="polite" aria-label={t.channel.reloadBannerAria}>
      <span className="status-banner__dot" aria-hidden="true" />
      <span className="status-banner__title">{t.channel.reloadBannerTitle}</span>
      <span className="status-banner__body">{reason === "not-carried" ? t.channel.reloadBannerBodyNotCarried : t.channel.reloadBannerBody}</span>
      <button type="button" className="status-banner__reload" onClick={() => window.location.reload()}>
        {t.channel.blockedReload}
      </button>
    </div>
  );
}
