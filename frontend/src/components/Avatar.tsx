import { useEffect, useState } from "react";
import { UserIcon } from "./icons";
import { useActiveAvatars } from "../i18n";
import type { AvatarKind } from "../lib/themeBundle";
import { authedAttachmentUrl } from "../api/http";
import assistantAvatar from "../assets/assistant-avatar.svg";

const BUILTIN_AVATARS: Partial<Record<AvatarKind, string>> = {
  assistant: assistantAvatar,
};

interface AvatarProps {
  size?: number;
  /** The role this avatar stands for (T-16a1 P5; extended per role in T-ea81):
   * 正職 "staff" (the default) / 外包 "outsource" / 助理 "assistant". Selects
   * which of the active theme's avatar images to render; when the theme
   * carries none for this kind, the kind's built-in picture (the assistant's
   * octopus logo) or else the UserIcon glyph is used. null = a person with no
   * role avatar (the owner): no theme image, straight to the glyph. */
  kind?: AvatarKind | null;
  /** Stable-member personal image. It outranks the theme image and falls back
   * through theme -> built-in picture -> glyph if the authenticated blob can no
   * longer load. */
  src?: string;
}

// Pure identity glyph — NO presence dot. Presence is carried exclusively by the
// shared PresenceBadge (its 5-state LifecycleDot colour is the single presence
// signal); an avatar-corner dot would be a second, contradicting presence
// system, so it is gone everywhere.
//
// T-16a1 P5 (extended per role in T-ea81): a custom theme MAY carry a per-role
// avatar IMAGE (an embedded, validated base64 raster). When the active theme provides one for
// this `kind`, it renders as an <img> inside the same .avatar frame (round
// clip, same box); otherwise the kind's built-in picture (BUILTIN_AVATARS,
// only the assistant has one) and finally the UserIcon glyph are used. The
// image is decorative (alt="" + aria-hidden): callers that need an accessible
// name label the button/container that wraps the Avatar (e.g.
// .member-card__avatar), so that wrapper's label stays the only accessible name.
export function Avatar({ size = 40, kind = "staff", src }: AvatarProps) {
  const avatars = useActiveAvatars();
  const personal = authedAttachmentUrl(src);
  const theme = kind ? avatars?.[kind] : undefined;
  const builtin = kind ? BUILTIN_AVATARS[kind] : undefined;
  const [failed, setFailed] = useState<string[]>([]);
  useEffect(() => setFailed([]), [personal, theme, builtin]);
  const selected = [personal, theme, builtin].find(
    (url): url is string => !!url && !failed.includes(url)
  );
  return (
    <span className="avatar" style={{ width: size, height: size }}>
      {selected ? (
        <img
          className="avatar__img"
          src={selected}
          alt=""
          aria-hidden="true"
          width={size}
          height={size}
          draggable={false}
          onError={() => setFailed((current) => [...current, selected])}
        />
      ) : (
        <UserIcon size={Math.round(size * 0.5)} className="avatar__glyph avatar__glyph--office" />
      )}
    </span>
  );
}
