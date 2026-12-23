import { useEffect, useState, type FormEvent } from "react";
import { useI18n } from "../i18n";
import { channelSignInBlock, type ChannelIncapability } from "../channel/browserChannel";
import { chooseStation, parseStationAddress, stationProblem, type StationProblem } from "../consoleShell/station";
import { ChannelUnsupportedNotice } from "./ChannelUnsupportedNotice";
import { LoginBrand } from "./BrandLogo";
import { SignInCard } from "./LoginPage";
import "./login.css";

type Refusal = StationProblem | "format" | "http" | "not-kept";

/** The first page of a console served from a static host: which station to
 * talk to. The browser never goes to that address; it is only checked here and
 * kept for the encrypted channel. */
export function ConsoleShellStationPage() {
  const { t } = useI18n();
  const c = t.consoleShell;
  const [typed, setTyped] = useState("");
  const [busy, setBusy] = useState(false);
  const [refusal, setRefusal] = useState<Refusal | null>(null);
  const [block, setBlock] = useState<ChannelIncapability | null>(null);

  useEffect(() => {
    let live = true;
    void channelSignInBlock(true).then((b) => {
      if (live) setBlock(b);
    });
    return () => {
      live = false;
    };
  }, []);

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (busy) return;
    const address = parseStationAddress(typed);
    if ("problem" in address) {
      setRefusal(address.problem);
      return;
    }
    setBusy(true);
    setRefusal(null);
    const problem = await stationProblem(address.origin);
    if (problem) {
      setRefusal(problem);
      setBusy(false);
      return;
    }
    try {
      await chooseStation(address.origin);
      window.location.reload();
    } catch (err) {
      console.error("Console shell: the station's address could not be stored.", err);
      setRefusal("not-kept");
      setBusy(false);
    }
  }

  if (block) {
    return (
      <SignInCard testId="console-shell-station">
        <ChannelUnsupportedNotice reason={block} />
      </SignInCard>
    );
  }
  const refusalText: Record<Refusal, string> = {
    format: c.errorFormat,
    http: c.errorHttp,
    unreachable: c.errorUnreachable,
    "not-officraft": c.errorNotOfficraft,
    "no-password-join": c.errorNoPasswordJoin,
    "not-kept": c.errorNotKept,
  };
  return (
    <div className="login" data-testid="console-shell-station">
      <form className="login__card" aria-label={c.connect} onSubmit={(e) => void submit(e)}>
        <LoginBrand />
        <div className="login__hint">{c.stationHint}</div>
        <input
          className="login__input"
          type="text"
          inputMode="url"
          autoComplete="url"
          autoCapitalize="none"
          autoCorrect="off"
          spellCheck={false}
          autoFocus
          value={typed}
          placeholder={c.stationPlaceholder}
          aria-label={c.stationLabel}
          disabled={busy}
          onChange={(e) => {
            setTyped(e.target.value);
            setRefusal(null);
          }}
        />
        {refusal && (
          <div className="login__error" role="alert">
            {refusalText[refusal]}
          </div>
        )}
        <button type="submit" className="login__submit" disabled={busy || typed.trim() === ""}>
          {busy ? c.connecting : c.connect}
        </button>
      </form>
    </div>
  );
}
