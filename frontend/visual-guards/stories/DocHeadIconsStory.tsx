// CT story: a global-context DocCard (使用者語言's shape: factory badge and a
// size readout) with its pencil and version-history icons, inside
// `.app > .app__main > .settings` as in production.
import { I18nProvider, useI18n } from "../../src/i18n";
import { DocCard } from "../../src/components/DocCard";

function Card() {
  const { t } = useI18n();
  return (
    <DocCard
      title={t.settings.userLanguageName}
      doc={{ text: "Use English for everything you write to the user, including reports.", isDefault: true }}
      hasSeed
      crumbs={[{ label: t.settings.globalContext }, { label: t.settings.userLanguageName }]}
      onSave={() => undefined}
      usage={{ size: 69, cap: 37500 }}
      history={{
        kind: "global_context",
        docKey: "global",
        title: t.settings.historyGlobalTitle,
        currentContent: { text: "" },
      }}
    />
  );
}

export function DocHeadIconsStory() {
  return (
    <I18nProvider>
      <div className="app">
        <main className="app__main">
          <Card />
        </main>
      </div>
    </I18nProvider>
  );
}
