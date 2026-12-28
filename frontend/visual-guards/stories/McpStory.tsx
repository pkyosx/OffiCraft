// CT story for talking to members from an AI tool: the real settings page with a
// connection that covers every staff member by name, and the real allow page.
import { useEffect, useState } from "react";
import { I18nProvider } from "../../src/i18n";
import { __resetMock, mockApi } from "../../src/api/mock";
import { McpConsentPage } from "../../src/components/McpConsentPage";
import { SettingsPage } from "../../src/components/SettingsPage";

export function McpStory({ mode }: { mode: "settings" | "consent" }) {
  const [ready, setReady] = useState(false);
  useEffect(() => {
    void (async () => {
      __resetMock();
      const staff = (await mockApi.listMembers()).filter((m) => m.kind === "staff").map((m) => m.id);
      for (const c of await mockApi.listMcpConnections())
        await mockApi.updateMcpConnection(c.id, { allMembers: false, allOutsource: true, memberIds: staff });
      setReady(true);
    })();
  }, []);
  if (!ready) return null;
  return (
    <I18nProvider>
      {mode === "settings" && (
        <div className="app">
          <main className="app__main">
            <SettingsPage />
          </main>
        </div>
      )}
      {mode === "consent" && <McpConsentPage query="?state=1" goTo={() => {}} />}
    </I18nProvider>
  );
}
