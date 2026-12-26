import { useEffect, useState } from "react";
import { CONSOLE_SHELL } from "../consoleShell/mode";
import { relatedOriginsSupported } from "../lib/webauthn";

/** Whether this page may ask for the passkeys of the station's address. A
 * console opened from a static host is at another address, so there it takes a
 * browser that supports related origins; false until the browser has said so. */
export function usePageMayUsePasskeys(): boolean {
  const [may, setMay] = useState(!CONSOLE_SHELL);
  useEffect(() => {
    if (!CONSOLE_SHELL) return;
    let shown = true;
    void relatedOriginsSupported().then((supported) => {
      if (shown) setMay(supported);
    });
    return () => {
      shown = false;
    };
  }, []);
  return may;
}
