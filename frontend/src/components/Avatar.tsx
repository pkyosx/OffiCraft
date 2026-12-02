import { useEffect, useState } from "react";
import { UserIcon } from "./icons";
import { useActiveAvatarStates, useActiveAvatars, useMotionSetting } from "../i18n";
import type { AvatarKind, AvatarState } from "../lib/themeBundle";
import type { MemberAvatarStateUrls } from "../types";
import { authedAttachmentUrl } from "../api/http";
import { AUTO_STILL_QUERY, stillFrameUrl } from "../lib/stillCanvas";
import assistantAvatar from "../assets/assistant-avatar.svg";

const BUILTIN_AVATARS: Partial<Record<AvatarKind, string>> = {
  assistant: assistantAvatar,
};

interface AvatarProps {
  size?: number;
  /** The role this avatar stands for: 正職 "staff" (the default) / 外包
   * "outsource" / 助理 "assistant" / the human CEO "owner" (default image only,
   * never a state image). null = no role avatar: straight to the glyph. */
  kind?: AvatarKind | null;
  /** The member's personal default image. */
  src?: string;
  /** The member's personal per-state images. */
  stateSrcs?: MemberAvatarStateUrls;
  /** The activity state to draw (lib/avatarKind.ts avatarStateFor); null or
   * absent draws the default images. */
  state?: AvatarState | null;
}

function autoStillMatches(): boolean {
  return typeof window.matchMedia === "function" && window.matchMedia(AUTO_STILL_QUERY).matches;
}

/** Whether this device's Animation setting asks for first frames right now. */
function useStillWanted(): boolean {
  const motion = useMotionSetting();
  const [touch, setTouch] = useState(autoStillMatches);
  useEffect(() => {
    if (motion !== "auto" || typeof window.matchMedia !== "function") return;
    const mql = window.matchMedia(AUTO_STILL_QUERY);
    const onChange = () => setTouch(mql.matches);
    onChange();
    mql.addEventListener("change", onChange);
    return () => mql.removeEventListener("change", onChange);
  }, [motion]);
  return motion === "still" || (motion === "auto" && touch);
}

/** `url`, or its first frame once converted when `still` and the image is
 * animated. Until the conversion lands, or when it fails, the image plays. */
function useShownImage(url: string | undefined, still: boolean): string | undefined {
  const [frame, setFrame] = useState<{ of: string; still: string } | null>(null);
  useEffect(() => {
    if (!url || !still) return;
    let live = true;
    void stillFrameUrl(url).then((first) => {
      if (live) setFrame(first ? { of: url, still: first } : null);
    });
    return () => {
      live = false;
    };
  }, [url, still]);
  return still && url && frame?.of === url ? frame.still : url;
}

// Identity picture only — presence is the PresenceAvatar corner dot.
//
// The image is the first of these that exists and loads: the member's own
// image for `state`, the member's default, the theme's role image for `state`,
// the theme's role image, the kind's built-in picture (only the assistant has
// one); else the UserIcon glyph. A failed load falls to the next. The image is
// decorative (alt="" + aria-hidden): the wrapping button/container carries the
// accessible name.
export function Avatar({ size = 40, kind = "staff", src, stateSrcs, state }: AvatarProps) {
  const avatars = useActiveAvatars();
  const avatarStates = useActiveAvatarStates();
  const personalState = authedAttachmentUrl(state ? stateSrcs?.[state] : undefined);
  const personal = authedAttachmentUrl(src);
  const themeState = kind && kind !== "owner" && state ? avatarStates?.[kind]?.[state] : undefined;
  const theme = kind ? avatars?.[kind] : undefined;
  const builtin = kind ? BUILTIN_AVATARS[kind] : undefined;
  const [failed, setFailed] = useState<string[]>([]);
  useEffect(() => setFailed([]), [personalState, personal, themeState, theme, builtin]);
  const selected = [personalState, personal, themeState, theme, builtin].find(
    (url): url is string => !!url && !failed.includes(url)
  );
  const shown = useShownImage(selected, useStillWanted());
  return (
    <span className="avatar" style={{ width: size, height: size }}>
      {selected ? (
        <img
          className="avatar__img"
          src={shown}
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
