// CT story: the REAL 檔案頁 for a text file against the REAL mock adapter,
// inside `.app > .app__main` as in App.tsx, with a name too long for a phone
// line.
import { useEffect, useState } from "react";
import { I18nProvider } from "../../src/i18n";
import { SharedDocDetail } from "../../src/components/SharedDocDetail";

const ID = "sd-3f9a2c71b0e4";

export function SharedDocDetailStory() {
  const [ready, setReady] = useState(false);
  useEffect(() => {
    // Dynamic import: a static one makes Playwright's node-side transform parse
    // mock.ts's `?raw` imports as JavaScript and the spec fails to collect.
    void (async () => {
      const { mockApi, __resetMock } = await import("../../src/api/mock");
      __resetMock();
      await mockApi.replaceSharedDoc(ID, {
        name: "PR 審查規則與退件標準：前後端、資料庫遷移與 wire 變更逐項核對清單（2026 下半年版）",
      });
      setReady(true);
    })();
  }, []);
  if (!ready) return null;
  return (
    <I18nProvider>
      <div className="app">
        <main className="app__main">
          <SharedDocDetail id={ID} actorName={(id) => id} onBack={() => undefined} />
        </main>
      </div>
    </I18nProvider>
  );
}
