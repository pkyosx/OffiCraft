// hooks/useOrgName.ts — the studio display name (T-d693), shown as the browser
// tab title.
//
// The name lives SERVER-SIDE (DB org.name, behind /api/settings) so every
// device sees the same studio name and each agent can read it back through
// get_global_context. This hook mount-fetches the stored value and resolves to
// the localized default when unset.

import { useEffect, useState } from "react";
import { loadServerSettings } from "./sharedServerSettings";

export function useOrgName(fallback: string): { orgName: string } {
  // null = not yet loaded / never set. Either way an empty resolved value falls
  // back to the default.
  const [stored, setStored] = useState<string | null>(null);

  useEffect(() => {
    let alive = true;
    loadServerSettings()
      .then((s) => {
        if (alive) setStored(s.orgName);
      })
      .catch((e) => {
        // A failed load must never masquerade as "no name" — keep the localized
        // default showing rather than fabricating a value.
        console.warn("useOrgName: load failed", e);
      });
    return () => {
      alive = false;
    };
  }, []);

  const orgName = stored && stored.length > 0 ? stored : fallback;
  return { orgName };
}
