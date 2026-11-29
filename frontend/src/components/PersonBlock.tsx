import type { ReactNode } from "react";
import { Avatar } from "./Avatar";
import type { AvatarKind } from "../lib/themeBundle";
import "./person-block.css";

/** The person a card is about, under its first line: the asker on a reply
 * card, the assignee on a task card. Avatar, the name in bold, a muted second
 * line (role, or an outsource worker's task), and an optional control at the
 * end (轉派). The avatar opens that person's chat when there is one. */
export function PersonBlock({
  name,
  avatar,
  openLabel,
  onOpen,
  sub,
  end,
  testId,
  avatarTestId,
  nameTestId,
}: {
  name: string;
  avatar: { kind: AvatarKind; src?: string } | null;
  /** A string is one line cut with 「…」; a node lays out its own lines. */
  sub?: ReactNode;
  /** The avatar button's name and tooltip, e.g. 傳訊息給開卡人. */
  openLabel?: string;
  onOpen?: () => void;
  end?: ReactNode;
  testId?: string;
  avatarTestId?: string;
  nameTestId?: string;
}) {
  const glyph = avatar ? <Avatar size={34} kind={avatar.kind} src={avatar.src} /> : null;
  return (
    <div className="person-block" data-testid={testId}>
      {glyph &&
        (onOpen ? (
          <button
            type="button"
            className="person-block__avatar"
            aria-label={openLabel}
            title={openLabel}
            data-testid={avatarTestId}
            onClick={onOpen}
          >
            {glyph}
          </button>
        ) : (
          <span className="person-block__avatar" data-testid={avatarTestId}>
            {glyph}
          </span>
        ))}
      <div className="person-block__who">
        <span className="person-block__name" title={name} data-testid={nameTestId}>
          {name}
        </span>
        {typeof sub === "string" ? (
          sub && (
            <span className="person-block__sub person-block__sub--text" title={sub}>
              {sub}
            </span>
          )
        ) : (
          sub && <div className="person-block__sub">{sub}</div>
        )}
      </div>
      {end}
    </div>
  );
}
