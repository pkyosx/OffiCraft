import type { ReactNode } from "react";
import { Avatar } from "./Avatar";
import type { AvatarSource } from "../lib/avatarKind";
import "./person-block.css";

interface PersonBlockProps {
  name: string;
  avatar: AvatarSource | null;
  /** Drawn directly after the name and never shortened with it: an outsource
   * worker's open-task icon. */
  nameIcon?: ReactNode;
  /** A string is one line cut with 「…」; a node lays out its own lines. */
  sub?: ReactNode;
  /** The avatar button's name and tooltip, e.g. 傳訊息給開卡人. */
  openLabel?: string;
  onOpen?: () => void;
  testId?: string;
  avatarTestId?: string;
  nameTestId?: string;
}

/** What a person block says about someone's current task. */
export type PersonTaskProps = Pick<PersonBlockProps, "nameIcon" | "sub">;

/** The person a card is about, under its first line: the asker on a reply
 * card, the assignee on a task card. Avatar, the name in bold, a muted second
 * line (role, or an outsource worker's task). The avatar opens that person's
 * chat when there is one. */
export function PersonBlock({
  name,
  avatar,
  nameIcon,
  openLabel,
  onOpen,
  sub,
  testId,
  avatarTestId,
  nameTestId,
}: PersonBlockProps) {
  const glyph = avatar ? <Avatar size={34} {...avatar} /> : null;
  return (
    <div className="person-block" data-testid={testId}>
      {glyph &&
        (onOpen ? (
          <button
            type="button"
            className="person-block__avatar"
            aria-label={openLabel}
            data-hint={openLabel}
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
        <div className="person-block__name-line">
          <span className="person-block__name" data-hint={name} data-testid={nameTestId}>
            {name}
          </span>
          {nameIcon}
        </div>
        {typeof sub === "string" ? (
          sub && (
            <span className="person-block__sub person-block__sub--text" data-hint={sub}>
              {sub}
            </span>
          )
        ) : (
          sub && <div className="person-block__sub">{sub}</div>
        )}
      </div>
    </div>
  );
}
