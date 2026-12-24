// The page behind an external reply card's link (`/ask#<token>`): the question for
// someone with no account, in the station's own theme. It holds nothing that needs a
// session (main.tsx mounts it without AuthGate and the channel guard), and it never
// sends the sign-in this browser may hold (api/externalCard.ts).
// 🔴 The owner ruled what the reader may learn: their own answer, never the owner's
// nor whether the owner agreed, and never which member asked.

import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { useI18n } from "../i18n";
import { api } from "../api";
import type {
  ExternalCardAnswerInput,
  ExternalCardAttachmentView,
  ExternalCardView,
} from "../api/adapter";
import { ApiError, isHttpStatus } from "../api/errors";
import { useIsMobile } from "../hooks/useIsMobile";
import {
  askPageThemeAt,
  loadThemeColours,
  paintAskPageTheme,
  type AskPageTheme,
} from "../lib/askPageTheme";
import { autosizeTextarea } from "../lib/autosize";
import { enterShouldSend } from "../lib/composerKeys";
import { externalAskToken } from "../lib/externalCard";
import { paintPastelLook } from "../lib/pastelLook";
import { canvasLayout } from "../lib/themePaint";
import { BrandLogo } from "./BrandLogo";
import { Markdown } from "./Markdown";
import {
  ReplyCardSecretBox,
  ReplyOptionChips,
  ReplySelectionBar,
  initialSelection,
  toggleSelection,
} from "./ReplyCardBody";
import {
  CheckIcon,
  CircleCheckIcon,
  ClockIcon,
  PaperclipIcon,
  PencilIcon,
  SendIcon,
} from "./icons";
import "./office.css"; // the composer's classes
import "./replies.css";
import "./external-ask.css";

const OFFICRAFT_URL = "https://github.com/pkyosx/OffiCraft";

type DeadEnd = "closed" | "throttled" | "failed";

/** An answer this reader tried to send that was refused. `words` stay on screen:
 * the form they were typed in is gone. */
interface Unsent {
  /** `unknown`: an earlier try may be stored, and the card did not show whether. */
  why: "taken" | "notSent" | "unknown";
  words: string[];
}

type View =
  | { kind: "loading" }
  | { kind: "card"; card: ExternalCardView; theme: AskPageTheme | null; unsent?: Unsent }
  | { kind: DeadEnd; unsent?: Unsent };

/** What a failed read means to the reader. An unknown link and one that stopped
 * working read the same. */
function deadEndOf(e: unknown): DeadEnd {
  if (isHttpStatus(e, 404)) return "closed";
  if (isHttpStatus(e, 429)) return "throttled";
  return "failed";
}

/** The card and the theme it shows in, together: the page draws no content in
 * other colours first. */
async function readView(token: string, refused: Refusal | null, formOnScreen: boolean): Promise<View> {
  const card = await api.getExternalCard(token);
  const theme =
    card.look &&
    (await askPageThemeAt(new Date(), token, card.look).catch((e: unknown) => {
      console.warn("ExternalAskPage: theme colours failed", e);
      return null;
    }));
  const unsent = refused ? unsentOf(card, refused, formOnScreen) : undefined;
  if (card.state === "closed") return { kind: "closed", unsent };
  return { kind: "card", card, theme, unsent };
}

/** What to say about a refused answer once the card is read. */
function unsentOf(card: ExternalCardView, refused: Refusal, formOnScreen: boolean): Unsent | undefined {
  const { sent, words, mayHaveLanded } = refused;
  if (card.state === "closed") return unsentUnread(refused);
  if (mayHaveLanded && card.externalAnswer !== null && sent(card.externalAnswer)) return undefined;
  if (card.state === "open") return formOnScreen ? undefined : { why: "notSent", words };
  return { why: "taken", words };
}

/** The same when the card could not be read, or is closed and shows no answer. */
function unsentUnread(refused: Refusal | null): Unsent | undefined {
  if (!refused) return undefined;
  const { words, mayHaveLanded } = refused;
  if (mayHaveLanded && words.length === 0) return undefined;
  return { why: mayHaveLanded ? "unknown" : "notSent", words };
}

export function ExternalAskPage() {
  const { t } = useI18n();
  const [token, setToken] = useState(() => externalAskToken(window.location) ?? "");
  // Another link opened in this tab changes only the hash, which loads nothing.
  useEffect(() => {
    const follow = () => setToken(externalAskToken(window.location) ?? "");
    window.addEventListener("hashchange", follow);
    return () => window.removeEventListener("hashchange", follow);
  }, []);
  useEffect(() => {
    document.title = t.ask.pageTitle;
  }, [t]);
  return (
    <main className="ask">
      <Ask key={token} token={token} />
    </main>
  );
}

function Ask({ token }: { token: string }) {
  const [view, setView] = useState<View>(() => ({ kind: token ? "loading" : "closed" }));
  const [attempt, setAttempt] = useState(0);
  // Kept across a failed re-read: the next one still has to tell whether the
  // answer was stored, and the form that held the words is gone.
  const refusedRef = useRef<Refusal | null>(null);

  useEffect(() => {
    if (!token) return;
    let alive = true;
    setView({ kind: "loading" });
    readView(token, refusedRef.current, false).then(
      (next) => {
        if (alive) setView(next);
      },
      (e: unknown) => {
        console.warn("ExternalAskPage: read failed", e);
        if (alive) setView({ kind: deadEndOf(e), unsent: unsentUnread(refusedRef.current) });
      },
    );
    return () => {
      alive = false;
    };
  }, [token, attempt]);

  useEffect(() => {
    void loadThemeColours().catch(() => {});
  }, []);

  /** The server refused an answer: the card is no longer open. */
  const onRefused = useCallback(
    async (refusal: Refusal) => {
      try {
        setView(await readView(token, refusal, true));
      } catch (e) {
        console.warn("ExternalAskPage: re-read after a refusal failed", e);
        refusedRef.current = refusal;
        setView({ kind: deadEndOf(e), unsent: unsentUnread(refusal) });
      }
    },
    [token],
  );

  const theme = view.kind === "card" ? view.theme : null;
  return (
    <>
      <AskBackdrop theme={theme} />
      <div className="ask__column">
        {view.kind === "card" && <AskHost card={view.card} unsent={view.unsent} />}
        {view.kind === "loading" ? (
          <AskLoading />
        ) : view.kind === "card" ? (
          <AskCard
            token={token}
            card={view.card}
            unsent={view.unsent}
            onSent={(answer) =>
              setView({ ...view, unsent: undefined, card: { ...view.card, state: "review", externalAnswer: answer } })
            }
            onRefused={onRefused}
          />
        ) : (
          <AskNotice kind={view.kind} unsent={view.unsent} onRetry={() => setAttempt((n) => n + 1)} />
        )}
      </div>
    </>
  );
}

/** The page's colours, on the document, and the theme's picture over them once it
 * can be drawn. */
function AskBackdrop({ theme }: { theme: AskPageTheme | null }) {
  const [picture, setPicture] = useState<{ theme: AskPageTheme; src: string } | null>(null);
  useLayoutEffect(() => {
    const root = document.documentElement;
    const applied = theme ? paintAskPageTheme(root, theme) : paintPastelLook(root);
    return () => applied.forEach((token) => root.style.removeProperty(token));
  }, [theme]);
  useEffect(() => {
    if (!theme) return;
    let alive = true;
    theme.loadBackground().then(
      (src) => {
        if (alive) setPicture({ theme, src });
      },
      (e: unknown) => console.warn("ExternalAskPage: background failed", e),
    );
    return () => {
      alive = false;
    };
  }, [theme]);
  if (!theme || picture?.theme !== theme) return null;
  const { image, repeat, position, size } = canvasLayout(picture.src, theme.backgroundMode);
  return (
    <div
      className="ask__backdrop"
      aria-hidden="true"
      data-testid="ask-backdrop"
      style={{
        backgroundImage: image,
        backgroundRepeat: repeat,
        backgroundPosition: position,
        backgroundSize: size,
      }}
    />
  );
}

/** The octopus saying the owner's message, before and after the answer: where the
 * card stands has its own place, on the card (AskStatus). */
function AskHost({ card, unsent }: { card: ExternalCardView; unsent?: Unsent }) {
  const { t } = useI18n();
  // Nobody is thanked for an answer that was refused.
  if (!card.message && unsent) return null;
  return (
    <div className="ask__host">
      <img src="/logo.svg" alt="" width={70} height={70} />
      {card.message ? (
        <p className="ask__bubble" data-testid="ask-message">
          {card.message}
        </p>
      ) : (
        <p className="ask__bubble ask__bubble--greeting" data-testid="ask-greeting">
          {card.state === "open" ? t.ask.greeting : card.state === "taken" ? t.ask.takenGreeting : t.ask.thanks}
        </p>
      )}
    </div>
  );
}

function AskStatus({ state }: { state: ExternalCardView["state"] }) {
  const { t } = useI18n();
  const [Icon, label] =
    state === "open"
      ? [PencilIcon, t.ask.statusOpen]
      : state === "review"
        ? [ClockIcon, t.ask.statusReview]
        : [CircleCheckIcon, state === "taken" ? t.ask.statusTaken : t.ask.statusHandled];
  return (
    <p className="ask__status" role="status" data-testid="ask-status">
      <Icon size={15} />
      {label}
    </p>
  );
}

function AskFooter() {
  const { t } = useI18n();
  return (
    <>
      <hr className="reply-card__divider" />
      <footer className="ask__footer" data-testid="ask-footer">
        <a href={OFFICRAFT_URL} target="_blank" rel="noopener noreferrer">
          <BrandLogo className="ask__footer-logo" label="OffiCraft" />
          <span>{t.ask.footerLink}</span>
        </a>
      </footer>
    </>
  );
}

function AskLoading() {
  const { t } = useI18n();
  return (
    <div className="reply-card">
      <p className="ask__note" role="status" data-testid="ask-loading">
        {t.ask.loading}
      </p>
    </div>
  );
}

function AskCard({
  token,
  card,
  unsent,
  onSent,
  onRefused,
}: {
  token: string;
  card: ExternalCardView;
  unsent?: Unsent;
  onSent: (answer: SentAnswer) => void;
  onRefused: (refusal: Refusal) => Promise<void>;
}) {
  return (
    <article className="reply-card" data-testid="ask-card" data-state={card.state}>
      <AskStatus state={card.state} />
      <div role="heading" aria-level={1}>
        <Markdown source={card.summary} className="reply-card__summary doc-md" stationLinksAsText />
      </div>
      {card.body && (
        <Markdown source={card.body} className="reply-card__body doc-md" stationLinksAsText />
      )}
      <AskAttachments attachments={card.attachments} />
      {card.state === "open" ? (
        <AskForm token={token} card={card} onSent={onSent} onRefused={onRefused} />
      ) : card.state === "taken" ? (
        <ReplyOptionChips card={card} pickable={false} />
      ) : (
        <AskAnswered card={card} />
      )}
      {unsent && <UnsentWords unsent={unsent} />}
      <AskFooter />
    </article>
  );
}

function AskAnswered({ card }: { card: ExternalCardView }) {
  const { t } = useI18n();
  const answer = card.externalAnswer;
  const lines = answer
    ? [
        ...(answer.secretProvided ? [t.replies.secretProvidedTag] : []),
        ...(answer.optionIdxs ?? []).map((i) => card.options[i]?.text ?? ""),
        ...(answer.text ? [answer.text] : []),
      ]
    : [];
  return (
    <section className="ask__answer" data-testid="ask-your-answer">
      <h2 className="ask__answer-label">{t.ask.yourAnswer}</h2>
      {lines.map((line, i) => (
        <div className="ask__answer-line" key={i}>
          <CheckIcon size={18} aria-hidden="true" />
          <span>{line}</span>
        </div>
      ))}
    </section>
  );
}

function UnsentWords({ unsent }: { unsent: Unsent }) {
  const { t } = useI18n();
  const ref = useRef<HTMLDivElement>(null);
  // The form that held the focus is gone.
  useEffect(() => ref.current?.focus(), []);
  return (
    <div className="ask__unsent" role="alert" tabIndex={-1} ref={ref} data-testid="ask-unsent">
      {unsent.why !== "unknown" && (
        <span className="ask__unsent-why">{unsent.why === "taken" ? t.ask.takenNote : t.ask.notSentNote}</span>
      )}
      {unsent.words.length > 0 && <span>{t.ask.unsentWordsLabel}</span>}
      {unsent.words.map((w, i) => (
        <span className="ask__unsent-words" key={i}>
          {w}
        </span>
      ))}
    </div>
  );
}

function AskNotice({
  kind,
  unsent,
  onRetry,
}: {
  kind: DeadEnd;
  unsent?: Unsent;
  onRetry: () => void;
}) {
  const { t } = useI18n();
  const [title, note] = {
    closed: [t.ask.closedTitle, t.ask.closedNote],
    throttled: [t.ask.throttledTitle, t.ask.throttledNote],
    failed: [t.ask.failedTitle, t.ask.failedNote],
  }[kind];
  return (
    <section className="reply-card ask__notice" data-testid={`ask-${kind}`}>
      <h1 className="ask__notice-title">{title}</h1>
      <p className="ask__note">{note}</p>
      {unsent && <UnsentWords unsent={unsent} />}
      {(kind === "throttled" || kind === "failed") && (
        <button
          type="button"
          className="reply-card__redecide reply-card__redecide--primary"
          onClick={onRetry}
        >
          {t.ask.retry}
        </button>
      )}
      <AskFooter />
    </section>
  );
}

type SentAnswer = NonNullable<ExternalCardView["externalAnswer"]>;

interface Refusal {
  /** Whether a stored answer is the one that was refused. */
  sent: (stored: SentAnswer) => boolean;
  words: string[];
  /** An earlier try whose reply was lost may be what the station stored. */
  mayHaveLanded: boolean;
}

const sameAnswer = (a: SentAnswer, b: SentAnswer) =>
  a.text === b.text &&
  a.secretProvided === b.secretProvided &&
  (a.optionIdxs ?? []).join() === (b.optionIdxs ?? []).join();

/** The answer box of an open card: a single card's option answers on the click,
 * as on the owner's pages; a multi card collects and sends with the button. */
function AskForm({
  token,
  card,
  onSent,
  onRefused,
}: {
  token: string;
  card: ExternalCardView;
  onSent: (answer: SentAnswer) => void;
  onRefused: (refusal: Refusal) => Promise<void>;
}) {
  const { t, msg } = useI18n();
  const multi = card.selectMode === "multi";
  const [selected, setSelected] = useState<number[]>(() => initialSelection(card));
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const mayHaveLanded = useRef(false);
  const typed = text.trim();
  const tooLong = [...typed].length > card.textMaxChars;

  /** Rejects when the answer did not go through, with the box left as it was. */
  async function send(post: () => Promise<void>, answer: SentAnswer, words: string[]) {
    setBusy(true);
    setFailed(false);
    try {
      await post();
      onSent(answer);
    } catch (e) {
      console.warn("ExternalAskPage: answer failed", e);
      if (isHttpStatus(e, 409) || isHttpStatus(e, 404)) {
        await onRefused({
          words,
          mayHaveLanded: mayHaveLanded.current,
          sent: (stored) => sameAnswer(stored, answer),
        });
        // Seen only if the card turned out to be open still.
        setFailed(true);
      } else {
        if (!(e instanceof ApiError) || e.status >= 500) mayHaveLanded.current = true;
        setFailed(true);
      }
      throw e;
    } finally {
      setBusy(false);
    }
  }

  function sendAnswer(optionIdxs: number[], words: string) {
    if (busy || tooLong) return;
    const input: ExternalCardAnswerInput = {
      ...(optionIdxs.length > 0 ? { optionIdxs } : {}),
      ...(words ? { text: words } : {}),
    };
    void send(
      () => api.answerExternalCard(token, input),
      { optionIdxs: optionIdxs.length > 0 ? optionIdxs : null, text: words, secretProvided: false },
      [...optionIdxs.map((i) => card.options[i].text), ...(typed ? [typed] : [])],
    ).catch(() => {});
  }

  const canSend = !busy && !tooLong && (typed !== "" || (multi && selected.length > 0));
  return (
    <>
      {card.kind === "secret" ? (
        <ReplyCardSecretBox
          autoFocus={false}
          onProvide={(value) =>
            send(
              () => api.provideExternalCardSecret(token, value),
              { optionIdxs: null, text: "", secretProvided: true },
              // Never the value itself.
              [],
            )
          }
        />
      ) : (
        <>
          <ReplyOptionChips
            card={card}
            pickable={!busy}
            selectedIdxs={selected}
            onToggle={(i) =>
              multi ? setSelected((prev) => toggleSelection(prev, i)) : sendAnswer([i], typed)
            }
          />
          <ReplySelectionBar card={card} selected={selected} onChange={setSelected} />
        </>
      )}
      <AskComposer
        text={text}
        onText={setText}
        invalid={tooLong}
        canSend={canSend}
        onSend={() => canSend && sendAnswer(multi ? selected : [], typed)}
      />
      {tooLong && (
        <div className="reply-card__error" role="alert" data-testid="ask-too-long">
          {msg.askTooLong(card.textMaxChars)}
        </div>
      )}
      {failed && (
        <div className="reply-card__error" role="alert" data-testid="ask-send-error">
          {t.ask.sendError}
        </div>
      )}
    </>
  );
}

/** ReplyComposer's box without what needs a session: files, mentions, suggested
 * replies and the draft store. */
function AskComposer({
  text,
  onText,
  invalid,
  canSend,
  onSend,
}: {
  text: string;
  onText: (text: string) => void;
  invalid: boolean;
  canSend: boolean;
  onSend: () => void;
}) {
  const { t } = useI18n();
  const isMobile = useIsMobile();
  const composing = useRef(false);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  useLayoutEffect(() => {
    if (inputRef.current) autosizeTextarea(inputRef.current);
  }, [text]);
  return (
    <div className="reply-composer">
      <div className="chat__composer-row">
        <textarea
          ref={inputRef}
          className="chat__input"
          rows={1}
          value={text}
          aria-label={t.ask.inputPlaceholder}
          aria-invalid={invalid}
          placeholder={t.ask.inputPlaceholder}
          onChange={(e) => onText(e.target.value)}
          onCompositionStart={() => {
            composing.current = true;
          }}
          onCompositionEnd={() => {
            composing.current = false;
          }}
          onKeyDown={(e) => {
            if (!enterShouldSend(e, { isMobile, composing: composing.current })) return;
            e.preventDefault();
            onSend();
          }}
        />
        <button
          type="button"
          className="chat__send"
          aria-label={t.chat.send}
          disabled={!canSend}
          onClick={onSend}
        >
          <SendIcon size={18} />
        </button>
      </div>
    </div>
  );
}

/** 🔴 Opened from their served address, never from a `blob:` one: the server
 * serves them under a sandbox, and a page read into a blob would run its script
 * on this origin. */
function AskAttachments({ attachments }: { attachments: ExternalCardAttachmentView[] }): ReactNode {
  const { t } = useI18n();
  if (attachments.length === 0) return null;
  return (
    <div className="reply-card__answer-atts" role="group" aria-label={t.ask.attachments}>
      {attachments.map((a) => (
        <a
          key={a.id}
          className={a.isImage ? "ask__image-link" : "ask__file"}
          href={a.url}
          target="_blank"
          rel="noopener noreferrer"
          title={a.filename}
        >
          {a.isImage ? (
            <img className="ask__image" src={a.url} alt={a.filename} />
          ) : (
            <>
              <PaperclipIcon size={15} />
              <span className="ask__file-name">{a.filename}</span>
            </>
          )}
        </a>
      ))}
    </div>
  );
}
