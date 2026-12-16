// hooks/useOwnerAvatar.tsx — the owner's personal avatar, server-backed
// (settings `owner_avatar_url`, written by PUT / DELETE /api/owner/avatar) so
// every device draws the same picture. Drawn before the theme's owner avatar.

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
} from "react";
import { api, type ServerSettingsView } from "../api";
import {
  loadServerSettings,
  refreshServerSettings,
} from "./sharedServerSettings";
import { useFailedReadWatch } from "./useFailedReadWatch";

export interface UseOwnerAvatar {
  /** "" = no personal avatar, or not loaded yet. */
  ownerAvatarUrl: string;
  /** Rejects when the server refuses the image; the current one stays. */
  uploadOwnerAvatar: (file: File) => Promise<void>;
  removeOwnerAvatar: () => Promise<void>;
}

export function useOwnerAvatar(): UseOwnerAvatar {
  const [url, setUrl] = useState("");
  // Only the most recently started read or write may land: an older settings
  // read finishing after this tab's own upload must not bring the old image back.
  const generation = useRef(0);

  const watch = useFailedReadWatch(() => land(refreshServerSettings()));
  const land = useCallback((read: Promise<ServerSettingsView>) => {
    const mine = ++generation.current;
    watch(read)
      .then((s) => {
        if (generation.current === mine) setUrl(s.ownerAvatarUrl);
      })
      .catch((e) => {
        console.warn("useOwnerAvatar: load failed", e);
      });
  }, [watch]);

  useEffect(() => {
    land(loadServerSettings());
    const unsubscribe = api.subscribeEvents((topic) => {
      if (topic === "settings") land(refreshServerSettings());
    });
    return () => {
      generation.current += 1;
      unsubscribe();
    };
  }, [land]);

  // A failed write has already retired any read in flight, so ask again or
  // the picture stays whatever it was before that read.
  const write = useCallback(
    async (send: () => Promise<string>) => {
      const mine = ++generation.current;
      let next: string;
      try {
        next = await send();
      } catch (e) {
        if (generation.current === mine) land(refreshServerSettings());
        throw e;
      }
      if (generation.current === mine) setUrl(next);
    },
    [land],
  );

  const uploadOwnerAvatar = useCallback(
    (file: File) => write(() => api.updateOwnerAvatar(file)),
    [write],
  );

  const removeOwnerAvatar = useCallback(
    () => write(() => api.removeOwnerAvatar().then(() => "")),
    [write],
  );

  return { ownerAvatarUrl: url, uploadOwnerAvatar, removeOwnerAvatar };
}

// A context so surfaces that must not fetch while they paint (the collection
// page's creator chip) read the one answer App already holds.
const OwnerAvatarContext = createContext("");

export function OwnerAvatarProvider({
  value,
  children,
}: {
  value: string;
  children: React.ReactNode;
}) {
  return <OwnerAvatarContext.Provider value={value}>{children}</OwnerAvatarContext.Provider>;
}

/** The owner's personal avatar URL, "" when none (or outside a provider). */
export function useOwnerAvatarUrl(): string {
  return useContext(OwnerAvatarContext);
}
