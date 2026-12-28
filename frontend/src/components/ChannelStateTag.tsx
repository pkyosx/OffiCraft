import type { ChannelStatusView } from "../types";
import { useI18n } from "../i18n";
import "./settings.css";

/** Whether encryption is enforced, beside the title in the avatar menu and on
 * the channel's page. A server without the channel can enforce nothing, so it
 * gets a neutral tag rather than the red one. */
export function ChannelStateTag({ id, status }: { id?: string; status: ChannelStatusView }) {
  const { t } = useI18n();
  const [tone, text] = status.enforce
    ? [" set-badge--on", t.channel.enforced]
    : status.channelAvailable
      ? [" set-badge--blocked", t.channel.notEnforced]
      : ["", t.channel.channelOff];
  return (
    <span id={id} className={`set-badge${tone}`} data-testid="channel-state">
      {text}
    </span>
  );
}
