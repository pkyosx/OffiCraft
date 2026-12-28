import { useI18n } from "../i18n";
import { BotIcon } from "./icons";
import { InstantHint } from "./InstantHint";
import "./via-mcp-mark.css";

/** The first line of what an AI tool (/mcp) sent for the owner, a message or a
 * reply card's answer: a robot and the connection's name. Hover, focus or a tap
 * says what that means. */
export function ViaMcpMark({ tool, on }: { tool: string; on: "message" | "answer" }) {
  const { t } = useI18n();
  const hint = t.viaMcp[on](tool);
  return (
    <div className="via-mcp">
      <InstantHint hint={hint} className="via-mcp__hint" data-testid="via-mcp" role="img" aria-label={hint}>
        <BotIcon size={13} />
        <span className="via-mcp__name">{tool}</span>
      </InstantHint>
    </div>
  );
}
