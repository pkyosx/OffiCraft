import { I18nProvider } from "../../src/i18n";
import { LoginPage } from "../../src/components/LoginPage";
import { FirstRunPage } from "../../src/components/FirstRunPage";

export function LoginWordmarkStory({ page }: { page: "login" | "first-run" }) {
  return (
    <I18nProvider>
      {page === "login" ? (
        <LoginPage onSuccess={() => {}} mfaRequired />
      ) : (
        <FirstRunPage onSuccess={() => {}} onGotoLogin={() => {}} />
      )}
    </I18nProvider>
  );
}
