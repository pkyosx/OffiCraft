// CT story: the 主題設定 dialog with 依時段切換 on and the 套組 select above the
// slots, in the real app CSS, on a fresh studio that follows the office set.
import { useEffect, useState } from "react";
import { I18nProvider } from "../../src/i18n";
import { mockApi } from "../../src/api/mock";
import { setToken } from "../../src/api/auth";
import { ThemeAppearanceDialog } from "../../src/components/ThemeAppearanceDialog";

export function ThemeSetSelectStory() {
  const [ready, setReady] = useState(false);
  useEffect(() => {
    void (async () => {
      await mockApi.patchServerSettings({ displayThemeSet: "office" });
      setToken("ct-owner-token");
      setReady(true);
    })();
  }, []);
  return <I18nProvider>{ready && <ThemeAppearanceDialog onClose={() => {}} />}</I18nProvider>;
}
