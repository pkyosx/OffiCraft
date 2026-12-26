import { useI18n } from "../i18n";
import { BotIcon } from "./icons";
import { InstantHint } from "./InstantHint";
import "./via-mcp-icon.css";

/** The robot on what an AI tool (/mcp) sent for the owner: before 已讀 on a
 * message, before 你選的 on a reply card's answer. Hover, focus or a tap names
 * the tool. */
export function ViaMcpIcon({ tool, on }: { tool: string; on: "message" | "answer" }) {
  const { t } = useI18n();
  const hint = t.viaMcp[on](tool);
  return (
    <InstantHint hint={hint} className="via-mcp-icon" data-testid="via-mcp-icon" role="img" aria-label={hint}>
      <BotIcon size={on === "message" ? 14 : 16} />
    </InstantHint>
  );
}
