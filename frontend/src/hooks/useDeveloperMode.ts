// hooks/useDeveloperMode.ts — whether the server's 開發者模式 is on, read off
// the shared /api/settings snapshot (the same copy SettingsPage edits and
// adopts). Anything short of a successful read is "off".

import { useEffect, useState } from "react";
import { loadServerSettings } from "./sharedServerSettings";

export function useDeveloperMode(): boolean {
  const [on, setOn] = useState(false);
  useEffect(() => {
    let alive = true;
    Promise.resolve()
      .then(loadServerSettings)
      .then(
        (s) => {
          if (alive) setOn(s.developerMode === true);
        },
        () => {
          if (alive) setOn(false);
        },
      );
    return () => {
      alive = false;
    };
  }, []);
  return on;
}
