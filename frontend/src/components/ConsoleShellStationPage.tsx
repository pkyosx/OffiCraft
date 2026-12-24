import { useEffect, useState, type FormEvent } from "react";
import { useI18n } from "../i18n";
import { channelSignInBlock, type ChannelIncapability } from "../channel/browserChannel";
import { chooseStation, parseStationAddress, stationProblem, type StationProblem } from "../consoleShell/station";
import { stationInFragment } from "../consoleShell/stationLink";
import { ChannelUnsupportedNotice } from "./ChannelUnsupportedNotice";
import { LoginBrand } from "./BrandLogo";
import { ConsoleShellNotice, StationUnreachableNotice } from "./ConsoleShellNotice";
import { SignInCard } from "./LoginPage";
import "./login.css";

type Refusal = StationProblem | "format" | "http" | "not-kept";

/** The first page of a console served from a static host: which station to
 * talk to. The browser never goes to that address; it is only checked here and
 * kept for the encrypted channel. */
export function ConsoleShellStationPage() {
  const { t } = useI18n();
  const c = t.consoleShell;
  const [link, setLink] = useState(() => stationInFragment(window.location.hash));
  const linked = link && "origin" in link ? link.origin : "";
  const [typed, setTyped] = useState(linked);
  const [busy, setBusy] = useState(false);
  const [refusal, setRefusal] = useState<Refusal | null>(link && "problem" in link ? link.problem : null);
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

  useEffect(() => {
    function onHashChange() {
      const next = stationInFragment(window.location.hash);
      if (next === null) return;
      setLink(next);
      setTyped("origin" in next ? next.origin : "");
      setRefusal("problem" in next ? next.problem : null);
    }
    window.addEventListener("hashchange", onHashChange);
    return () => window.removeEventListener("hashchange", onHashChange);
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
      // The person may have changed what a link filled in.
      window.history.replaceState(null, "", window.location.pathname + window.location.search);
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
  const refusals: Record<Exclude<Refusal, "unreachable">, { title?: string; text: string }> = {
    format: { title: c.errorFormatTitle, text: c.errorFormat },
    http: { title: c.errorHttpTitle, text: c.errorHttp },
    "not-officraft": { title: c.errorNotOfficraftTitle, text: c.errorNotOfficraft },
    "no-password-record": { text: t.channelJoin.noRecord },
    "password-join-disabled": { text: t.channelJoin.disabled },
    "not-kept": { title: c.errorNotKeptTitle, text: c.errorNotKept },
  };
  return (
    <div className="login" data-testid="console-shell-station">
      <form className="login__card" aria-label={c.connect} onSubmit={(e) => void submit(e)}>
        <LoginBrand />
        <label className="console-shell-label" htmlFor="console-shell-address">
          {c.stationLabel}
        </label>
        <input
          id="console-shell-address"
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
          disabled={busy}
          onChange={(e) => {
            setTyped(e.target.value);
            setRefusal(null);
          }}
        />
        {linked && typed === linked && !refusal && <div className="login__hint">{c.stationFromLink}</div>}
        {refusal === "unreachable" ? <StationUnreachableNotice /> : refusal && <ConsoleShellNotice {...refusals[refusal]} />}
        <button type="submit" className="login__submit" disabled={busy || typed.trim() === ""}>
          {busy ? c.connecting : c.connect}
        </button>
      </form>
    </div>
  );
}
