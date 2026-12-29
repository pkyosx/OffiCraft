import { BotIcon } from "./icons";
import "./via-mcp-mark.css";

/** The first line of what an AI tool (/mcp) sent for the owner, a message or a
 * reply card's answer: a robot and the connection's name. */
export function ViaMcpMark({ tool }: { tool: string }) {
  return (
    <div className="via-mcp" data-testid="via-mcp">
      <BotIcon size={13} />
      <span className="via-mcp__name">{tool}</span>
    </div>
  );
}
