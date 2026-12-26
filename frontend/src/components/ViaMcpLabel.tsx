import { useI18n } from "../i18n";
import "./via-mcp-label.css";

/** The small mark on what the owner said through an AI tool (/mcp): a message,
 * or the answer to a reply card. Renders nothing for what came from OffiCraft. */
export function ViaMcpLabel({ tool, on }: { tool: string | undefined; on: "message" | "answer" }) {
  const { t } = useI18n();
  if (!tool) return null;
  return (
    <span className="via-mcp-label" data-testid="via-mcp-label">
      {t.viaMcp[on](tool)}
    </span>
  );
}
