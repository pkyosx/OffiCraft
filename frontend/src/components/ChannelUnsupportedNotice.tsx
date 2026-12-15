import { useI18n } from "../i18n";
import type { ChannelIncapability } from "../channel/browserChannel";
import "./login.css";

/** Shown instead of the sign-in, first-run or join form. */
export function ChannelUnsupportedNotice({ reason }: { reason: ChannelIncapability }) {
  const { t } = useI18n();
  return (
    <>
      <div className="login__error login__error--standalone" role="alert" data-testid="channel-unsupported">
        {t.channel.browserCannotUse}
      </div>
      {reason === "key-store" && <div className="login__hint">{t.channel.browserCannotUseKeyStoreHint}</div>}
    </>
  );
}
