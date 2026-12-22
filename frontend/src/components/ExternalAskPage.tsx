// The page behind an external reply card's link (`/ask#<token>`): the card as the
// owner's own pages draw it, for someone with no account. It holds nothing that
// needs a session (main.tsx mounts it without AuthGate and the channel guard), and
// it never sends the sign-in this browser may hold (api/externalCard.ts).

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
import { autosizeTextarea } from "../lib/autosize";
import { enterShouldSend } from "../lib/composerKeys";
import { formatAbsolute } from "../lib/dateFormat";
import { externalAskToken } from "../lib/externalCard";
import { Markdown } from "./Markdown";
import { PersonBlock } from "./PersonBlock";
import {
  ReplyCardHandledRow,
  ReplyCardSecretBox,
  ReplyOptionChips,
  ReplyOptionsToggle,
  ReplySelectionBar,
  initialSelection,
  toggleSelection,
} from "./ReplyCardBody";
import { PlainAnswerRow } from "./ReplyCardExternal";
import { PaperclipIcon, SendIcon } from "./icons";
import "./office.css"; // the composer's classes
import "./replies.css";
import "./card-meta.css";
import "./external-ask.css";

type DeadEnd = "closed" | "throttled" | "failed";

/** An answer this reader tried to send that was refused. `words` stay on screen:
 * the form they were typed in is gone. */
interface Unsent {
  taken: boolean;
  words: string[];
}

type View =
  | { kind: "loading" }
  | { kind: "card"; card: ExternalCardView; unsent?: Unsent }
  | { kind: DeadEnd; unsent?: Unsent };

/** What a failed read means to the reader. An unknown link and one that stopped
 * working read the same. */
function deadEndOf(e: unknown): DeadEnd {
  if (isHttpStatus(e, 404)) return "closed";
  if (isHttpStatus(e, 429)) return "throttled";
  return "failed";
}

const viewOf = (card: ExternalCardView, unsent?: Unsent): View =>
  card.state === "closed" ? { kind: "closed", unsent } : { kind: "card", card, unsent };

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
      <div className="ask__column">
        <AskCard key={token} token={token} />
      </div>
    </main>
  );
}

function AskCard({ token }: { token: string }) {
  const { t } = useI18n();
  const [view, setView] = useState<View>(() => ({ kind: token ? "loading" : "closed" }));
  const [attempt, setAttempt] = useState(0);
  // Kept across a failed re-read, so that trying again still shows the words.
  const unsentRef = useRef<Unsent | undefined>(undefined);

  useEffect(() => {
    if (!token) return;
    let alive = true;
    setView({ kind: "loading" });
    api.getExternalCard(token).then(
      (card) => {
        if (alive) setView(viewOf(card, unsentRef.current));
      },
      (e: unknown) => {
        console.warn("ExternalAskPage: read failed", e);
        if (alive) setView({ kind: deadEndOf(e), unsent: unsentRef.current });
      },
    );
    return () => {
      alive = false;
    };
  }, [token, attempt]);

  /** The server refused an answer: the card is no longer open. */
  const onRefused = useCallback(
    async ({ sent, words, mayHaveLanded }: Refusal) => {
      try {
        const card = await api.getExternalCard(token);
        const landed = mayHaveLanded && card.externalAnswer !== null && sent(card.externalAnswer);
        unsentRef.current =
          card.state === "open" || landed
            ? undefined
            : { taken: card.state !== "closed", words };
        setView(viewOf(card, unsentRef.current));
      } catch (e) {
        console.warn("ExternalAskPage: re-read after a refusal failed", e);
        unsentRef.current = { taken: false, words };
        setView({ kind: deadEndOf(e), unsent: unsentRef.current });
      }
    },
    [token],
  );

  if (view.kind === "loading") {
    return (
      <div className="reply-card">
        <p className="reply-card__hint ask__note" role="status" data-testid="ask-loading">
          {t.ask.loading}
        </p>
      </div>
    );
  }
  if (view.kind !== "card") {
    return (
      <DeadEndNotice
        kind={view.kind}
        unsent={view.unsent}
        onRetry={() => setAttempt((n) => n + 1)}
      />
    );
  }
  const { card } = view;
  return (
    <article className="reply-card" data-testid="ask-card" data-state={card.state}>
      {/* The link tells the member's name only; the built-in picture stands for
       * any AI member. */}
      <PersonBlock
        name={card.fromName}
        avatar={{ kind: "assistant" }}
        sub={t.ask.memberRole}
        testId="ask-from"
      />
      <div role="heading" aria-level={1}>
        <Markdown source={card.summary} className="reply-card__summary doc-md" stationLinksAsText />
      </div>
      {card.state !== "open" && (
        <div className="card-meta">
          <div className="card-meta__row" data-testid="ask-status">
            <span className="card-meta__label">{t.ask.statusLabel}</span>{" "}
            <span className="reply-card__meta-time">
              {card.state === "review" ? t.ask.statusReview : t.ask.statusConfirmed}
            </span>
          </div>
          {/* A secret card shows no time (owner). */}
          {card.handledTs !== null && card.kind !== "secret" && (
            <ReplyCardHandledRow time={formatAbsolute(card.handledTs, Date.now() / 1000)} />
          )}
        </div>
      )}
      <hr className="reply-card__divider" />
      {card.body && (
        <Markdown source={card.body} className="reply-card__body doc-md" stationLinksAsText />
      )}
      <AskAttachments attachments={card.attachments} />
      {card.state === "open" ? (
        <AskForm
          token={token}
          card={card}
          onSent={(answer) =>
            setView({ kind: "card", card: { ...card, state: "review", externalAnswer: answer } })
          }
          onRefused={onRefused}
        />
      ) : (
        <AskAnswered card={card} />
      )}
      {view.unsent && <UnsentWords unsent={view.unsent} />}
    </article>
  );
}

/** What was answered, the owner's own answer when he gave one, and the options
 * they were picked from. */
function AskAnswered({ card }: { card: ExternalCardView }) {
  const { t } = useI18n();
  const [expanded, setExpanded] = useState(false);
  const { externalAnswer, ownerAnswer } = card;
  return (
    <>
      {externalAnswer && (
        <PlainAnswerRow
          tags={
            !externalAnswer.secretProvided && (
              <span className="reply-tag reply-tag--pick">{t.replies.yourPick}</span>
            )
          }
          options={card.options}
          answer={externalAnswer}
          testId="ask-your-answer"
        />
      )}
      {ownerAnswer && (
        <PlainAnswerRow
          tags={<span className="reply-tag reply-tag--answered">{t.ask.finalDecision}</span>}
          options={card.options}
          answer={ownerAnswer}
          testId="ask-final-answer"
        />
      )}
      {card.options.length > 0 && (
        <ReplyOptionsToggle expanded={expanded} onToggle={() => setExpanded((v) => !v)} />
      )}
      {expanded && <ReplyOptionChips card={card} pickable={false} />}
    </>
  );
}

function UnsentWords({ unsent }: { unsent: Unsent }) {
  const { t } = useI18n();
  const ref = useRef<HTMLDivElement>(null);
  // The form that held the focus is gone.
  useEffect(() => ref.current?.focus(), []);
  return (
    <div className="ask__unsent" role="alert" tabIndex={-1} ref={ref} data-testid="ask-unsent">
      <span className="ask__unsent-why">{unsent.taken ? t.ask.takenNote : t.ask.notSentNote}</span>
      {unsent.words.length > 0 && <span>{t.ask.unsentWordsLabel}</span>}
      {unsent.words.map((w, i) => (
        <span className="ask__unsent-words" key={i}>
          {w}
        </span>
      ))}
    </div>
  );
}

function DeadEndNotice({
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
      {kind !== "closed" && (
        <button
          type="button"
          className="reply-card__redecide reply-card__redecide--primary"
          onClick={onRetry}
        >
          {t.ask.retry}
        </button>
      )}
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
          aria-label={t.replies.inputPlaceholder}
          aria-invalid={invalid}
          placeholder={t.replies.inputPlaceholder}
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
          <SendIcon size={16} />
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
