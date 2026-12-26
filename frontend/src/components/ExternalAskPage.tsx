// The page behind an external reply card's link (`/ask#<token>`): the question for
// someone with no account, in the station's own theme. It holds nothing that needs a
// session (main.tsx mounts it without AuthGate and the channel guard), and it never
// sends the sign-in this browser may hold (api/externalCard.ts).
// 🔴 The owner ruled what the reader may learn: their own answer, never the owner's
// nor whether the owner agreed, and never which member asked.

import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode, type Ref } from "react";
import { useI18n } from "../i18n";
import { api } from "../api";
import type {
  ExternalCardAnswerFileView,
  ExternalCardAnswerInput,
  ExternalCardAnswerView,
  ExternalCardAttachmentView,
  ExternalCardView,
  ReplyCardAnswerPartsView,
} from "../api/adapter";
import { ApiError, isHttpStatus } from "../api/errors";
import {
  ATTACH_ACCEPT,
  STAGING_TARGET_PER_MOUNT,
  useAttachmentStaging,
  type AttachmentStaging,
} from "../hooks/useAttachmentStaging";
import { useIsMobile } from "../hooks/useIsMobile";
import {
  askPageThemeAt,
  loadThemeColours,
  paintAskPageTheme,
  type AskPageTheme,
} from "../lib/askPageTheme";
import { autosizeTextarea } from "../lib/autosize";
import { enterShouldSend } from "../lib/composerKeys";
import { externalAskToken } from "../lib/externalCardLink";
import { paintPastelLook } from "../lib/pastelLook";
import { canvasLayout } from "../lib/themePaint";
import { BrandLogo } from "./BrandLogo";
import { ComposerAttachmentPreview, type PreviewedAttachment } from "./ComposerAttachmentPreview";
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
  /** `taken`: someone gave the first answer; `changed`: someone changed the one
   * this reader was changing; `settled`: the owner settled it first; `unknown`: an
   * earlier try may be stored, and the card did not show whether; `leftOut`: a
   * secret's value went through, without what stood in the text box. */
  why: "taken" | "changed" | "settled" | "notSent" | "unknown" | "leftOut";
  words: string[];
}

/** Whether what the reader pressed 送出 for went through. */
const wentThrough = (unsent?: Unsent) => !unsent || unsent.why === "leftOut";

const besideSecret = (words: string[]): Unsent | undefined =>
  words.length > 0 ? { why: "leftOut", words } : undefined;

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
  const { sent, words, leftOut, mayHaveLanded, replaces } = refused;
  if (card.state === "closed") return unsentUnread(refused);
  const stored = card.externalAnswer;
  // The very answer that was being changed is not the one that was sent, however
  // alike the two are.
  const isNewer = stored !== null && stored.answeredTs !== replaces;
  if (mayHaveLanded && isNewer && sent(stored)) return leftOut ? besideSecret(words) : undefined;
  if (card.state === "open" || (card.state === "review" && !isNewer))
    return formOnScreen ? undefined : { why: "notSent", words };
  if (replaces === undefined) return { why: "taken", words };
  return { why: card.state === "review" ? "changed" : "settled", words };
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
  const [cancelled, setCancelled] = useState(false);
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

  /** The server refused an answer: the card is settled or has another answer. */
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

  /** A try with files whose fate is not known. The station may have refused it
   * before the files arrived, and the browser then loses the reason. */
  const onLost = useCallback(
    async (refusal: Refusal) => {
      try {
        setView(await readView(token, refusal, true));
      } catch (e) {
        // The form stays as it is, to send again.
        console.warn("ExternalAskPage: re-read after a lost try failed", e);
      }
    },
    [token],
  );

  /** The owner may have turned attachments on or off since the page was read. The
   * form is open meanwhile, and a card that has another answer by now is left for
   * the refusal of the next try to say. */
  const onRedecide = useCallback(
    async (answeredTs: number) => {
      try {
        const { state, externalAnswer, attachmentLimits } = await api.getExternalCard(token);
        if (state !== "review" || externalAnswer?.answeredTs !== answeredTs) return;
        setView((now) =>
          now.kind === "card" && now.card.externalAnswer?.answeredTs === answeredTs
            ? { ...now, card: { ...now.card, attachmentLimits } }
            : now,
        );
      } catch (e) {
        console.warn("ExternalAskPage: re-read for a new decision failed", e);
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
            onSent={(answer, unsent) =>
              setView({ ...view, unsent, card: { ...view.card, state: "review", externalAnswer: answer } })
            }
            onRefused={onRefused}
            onLost={onLost}
            onRedecide={(answeredTs) => void onRedecide(answeredTs)}
            focusOnMount={cancelled}
            onReread={() => {
              refusedRef.current = null;
              setCancelled(true);
              setAttempt((n) => n + 1);
            }}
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

/** The octopus greeting the reader, and thanking them after the answer: where the
 * card stands has its own place, on the card (AskStatus). */
function AskHost({ card, unsent }: { card: ExternalCardView; unsent?: Unsent }) {
  const { t } = useI18n();
  // Nobody is thanked for an answer that was refused.
  if (!wentThrough(unsent)) return null;
  return (
    <div className="ask__host">
      <img src="/logo.svg" alt="" width={70} height={70} />
      <p className="ask__bubble" data-testid="ask-greeting">
        {card.state === "open" ? t.ask.greeting : card.state === "taken" ? t.ask.takenGreeting : t.ask.thanks}
      </p>
    </div>
  );
}

/** `changed`: the reader has just replaced an answer, which leaves the state as it was. */
function AskStatus({ state, changed }: { state: ExternalCardView["state"]; changed: boolean }) {
  const { t } = useI18n();
  const [Icon, label] =
    state === "open"
      ? [PencilIcon, t.ask.statusOpen]
      : state === "review"
        ? [ClockIcon, changed ? t.ask.statusChanged : t.ask.statusReview]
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
  onLost,
  onRedecide,
  onReread,
  focusOnMount,
}: {
  token: string;
  card: ExternalCardView;
  unsent?: Unsent;
  /** `unsent`: what the reader entered beside it and that did not go along. */
  onSent: (answer: ExternalCardAnswerView, unsent?: Unsent) => void;
  onRefused: (refusal: Refusal) => Promise<void>;
  onLost: (refusal: Refusal) => Promise<void>;
  /** The form to change the answer of `answeredTs` has opened. */
  onRedecide: (answeredTs: number) => void;
  onReread: () => void;
  /** The card was read again because the reader pressed 取消. */
  focusOnMount: boolean;
}) {
  const { t } = useI18n();
  // Which version of the answer is being changed: another one closes the form.
  const [changingTs, setChangingTs] = useState<number | null>(null);
  const standing = card.state === "review" ? card.externalAnswer : null;
  const changing = standing?.answeredTs === changingTs ? standing : null;
  const [changed, setChanged] = useState(false);

  const answerRef = useRef<HTMLElement>(null);
  const redecideRef = useRef<HTMLButtonElement>(null);
  const focusRedecide = () => (redecideRef.current ?? answerRef.current)?.focus();
  useEffect(() => {
    if (focusOnMount && !unsent) focusRedecide();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- only as it mounts
  }, []);

  // The form and the button that opens it take each other's place, and the focus in
  // them would be lost. The form takes the focus as it opens (AskForm), and so does
  // what was not sent (UnsentWords).
  const form = card.state === "open" ? "first" : (changing?.answeredTs ?? null);
  const formBefore = useRef(form);
  useEffect(() => {
    const before = formBefore.current;
    formBefore.current = form;
    if (form === before || form !== null) return;
    if (before === standing?.answeredTs) focusRedecide();
    else if (wentThrough(unsent)) {
      setChanged(before !== "first");
      if (!unsent) answerRef.current?.focus();
    }
  }, [form, standing, unsent]);
  return (
    <article className="reply-card" data-testid="ask-card" data-state={card.state}>
      <AskStatus state={card.state} changed={changed} />
      <div role="heading" aria-level={1}>
        <Markdown source={card.summary} className="reply-card__summary doc-md" stationLinksAsText />
      </div>
      {card.body && (
        <Markdown source={card.body} className="reply-card__body doc-md" stationLinksAsText />
      )}
      <AskAttachments attachments={card.attachments} />
      {card.state === "open" || changing ? (
        <AskForm
          token={token}
          card={card}
          changing={changing}
          onSent={onSent}
          onRefused={onRefused}
          onLost={onLost}
          onCancel={(mayHaveLanded) => {
            setChangingTs(null);
            if (mayHaveLanded) onReread();
          }}
        />
      ) : card.state === "taken" ? (
        <ReplyOptionChips card={card} pickable={false} />
      ) : (
        <>
          <AskAnswered card={card} sectionRef={answerRef} />
          {standing && (
            <button
              type="button"
              className="reply-card__redecide"
              ref={redecideRef}
              onClick={() => {
                setChanged(false);
                setChangingTs(standing.answeredTs);
                onRedecide(standing.answeredTs);
              }}
            >
              {t.replies.redecide}
            </button>
          )}
        </>
      )}
      {unsent && <UnsentWords unsent={unsent} />}
      <AskFooter />
    </article>
  );
}

function AskAnswered({ card, sectionRef }: { card: ExternalCardView; sectionRef: Ref<HTMLElement> }) {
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
    <section className="ask__answer" tabIndex={-1} ref={sectionRef} data-testid="ask-your-answer">
      <h2 className="ask__answer-label">{t.ask.yourAnswer}</h2>
      {lines.map((line, i) => (
        <div className="ask__answer-line" key={i}>
          <CheckIcon size={18} aria-hidden="true" />
          <span>{line}</span>
        </div>
      ))}
      {(answer?.attachments ?? []).map((file, i) => (
        <div className="ask__answer-line" key={i} data-testid="ask-sent-file">
          <PaperclipIcon size={18} aria-hidden="true" />
          <span>{file.filename}</span>
        </div>
      ))}
    </section>
  );
}

function UnsentWords({ unsent }: { unsent: Unsent }) {
  const { t } = useI18n();
  const ref = useRef<HTMLDivElement>(null);
  // The form that held the focus is gone.
  useEffect(() => ref.current?.focus(), [unsent]);
  const why = {
    taken: t.ask.takenNote,
    changed: t.ask.changedNote,
    settled: t.ask.settledNote,
    notSent: t.ask.notSentNote,
    leftOut: t.ask.leftOutNote,
    unknown: null,
  }[unsent.why];
  return (
    <div className="ask__unsent" role="alert" tabIndex={-1} ref={ref} data-testid="ask-unsent">
      {why && <span className="ask__unsent-why">{why}</span>}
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

/** An answer as this page sends it. */
type SentAnswer = ReplyCardAnswerPartsView & { attachments: ExternalCardAnswerFileView[] };

interface Refusal {
  /** Whether a stored answer is the one that was refused. */
  sent: (stored: ExternalCardAnswerView) => boolean;
  /** `answeredTs` of the answer it was to replace. */
  replaces?: number;
  words: string[];
  /** The words stood beside a secret's value and were no part of what was sent. */
  leftOut: boolean;
  /** An earlier try whose reply was lost may be what the station stored. */
  mayHaveLanded: boolean;
}

/** A name without what the station may have cleaned from it. */
const nameKey = (name: string) => name.replace(/[^\p{L}\p{N}]/gu, "");

/** The size too: phones give many photos one name. */
const fileKeys = (files: ExternalCardAnswerFileView[]) =>
  files.map(({ filename, size }) => `${nameKey(filename)}:${size}`).join("/");

const sameAnswer = (stored: ExternalCardAnswerView, sent: SentAnswer) =>
  stored.text === sent.text &&
  stored.secretProvided === sent.secretProvided &&
  (stored.optionIdxs ?? []).join() === (sent.optionIdxs ?? []).join() &&
  fileKeys(stored.attachments) === fileKeys(sent.attachments);

/** A file of the answer being changed that stays with it. */
interface KeptFile extends ExternalCardAnswerFileView {
  /** Its place in that answer. */
  idx: number;
}

const keptKey = (file: KeptFile) => `kept-${file.idx}`;

const asPreview = (file: KeptFile): PreviewedAttachment => ({
  key: keptKey(file),
  filename: file.filename,
  size: file.size,
  // The page cannot read it back, so a picture is a name here as well.
  previewUri: "",
  isImage: false,
});

/** Why the last try failed, as far as it changes what to do next. */
type SendFailure = "again" | "attachmentsOff" | "attachmentsRefused";

/** Long enough for the second press of a double click. */
const OPENING_PRESS_MS = 500;

/** The answer box of an open card, or of an answer being changed: a single card's
 * option answers on the click, as on the owner's pages; a multi card collects and
 * sends with the button. */
function AskForm({
  token,
  card,
  changing,
  onSent,
  onRefused,
  onLost,
  onCancel,
}: {
  token: string;
  card: ExternalCardView;
  /** The answer this one will replace; null for the first. */
  changing: ExternalCardAnswerView | null;
  onSent: (answer: ExternalCardAnswerView, unsent?: Unsent) => void;
  onRefused: (refusal: Refusal) => Promise<void>;
  onLost: (refusal: Refusal) => Promise<void>;
  /** `mayHaveLanded`: a try whose reply was lost may be what the station stored. */
  onCancel: (mayHaveLanded: boolean) => void;
}) {
  const { t, msg } = useI18n();
  const multi = card.selectMode === "multi";
  const replaces = changing?.answeredTs;
  // Never an option of a single card: those are sent on the click, and the button would
  // send the earlier one along with words meant to take its place.
  const [selected, setSelected] = useState<number[]>(() =>
    changing && multi ? (changing.optionIdxs ?? []) : initialSelection(card),
  );
  const [text, setText] = useState(changing?.text ?? "");
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<SendFailure | null>(null);
  const [kept, setKept] = useState<KeptFile[]>(() =>
    (changing?.attachments ?? []).map((file, idx) => ({ ...file, idx })),
  );
  const staging = useAttachmentStaging(STAGING_TARGET_PER_MOUNT, card.attachmentLimits, kept.length);
  const staged = staging.pendingAttachments;
  const mayHaveLanded = useRef(false);
  // The values of such tries, until the form closes: that the station stored a value
  // does not say which.
  const lostValues = useRef(new Set<string>());
  const typed = text.trim();
  const tooLong = [...typed].length > card.textMaxChars;

  // 🔴 An option of a single card is sent on the click, so what is left of the press
  // on 重新決定 must not reach one: a held Enter lands on the frame around the form,
  // which takes no press, and the second press of a double click comes too soon to count.
  const startRef = useRef<HTMLDivElement>(null);
  useEffect(() => startRef.current?.focus(), []);
  const [openedAt] = useState(() => performance.now());
  const opening = () => performance.now() - openedAt < OPENING_PRESS_MS;
  // A pointer pressed that early stays too early however late it is let go. Not every
  // press ends in a click (a scroll, a disabled button), so a key ends it too.
  const earlyPress = useRef(false);
  useEffect(() => {
    const press = () => void (earlyPress.current = opening());
    const pressDone = () => void (earlyPress.current = false);
    document.addEventListener("pointerdown", press, true);
    document.addEventListener("click", pressDone);
    document.addEventListener("keydown", pressDone, true);
    return () => {
      document.removeEventListener("pointerdown", press, true);
      document.removeEventListener("click", pressDone);
      document.removeEventListener("keydown", pressDone, true);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- reads only when the form opened
  }, []);
  const tooEarly = () => changing !== null && (opening() || earlyPress.current);

  // The owner turned attachments off: a card read again after a failed try says so.
  const { clearAttachments } = staging;
  const attachmentsOff = card.attachmentLimits === null && staged.length > 0;
  useEffect(() => {
    if (!attachmentsOff) return;
    clearAttachments();
    setFailure("attachmentsOff");
    // eslint-disable-next-line react-hooks/exhaustive-deps -- a new function every render
  }, [attachmentsOff]);

  /** Rejects when the answer did not go through, with the box left as it was. */
  async function send(
    post: () => Promise<ExternalCardAnswerView>,
    answer: SentAnswer,
    words: string[],
    value?: string,
  ) {
    const isSecret = value !== undefined;
    const withFiles = staged.length > 0 && !isSecret;
    setBusy(true);
    setFailure(null);
    try {
      onSent(await post(), isSecret ? besideSecret(words) : undefined);
    } catch (e) {
      console.warn("ExternalAskPage: answer failed", e);
      const refused = isHttpStatus(e, 409) || isHttpStatus(e, 404);
      const lost = lostValues.current;
      const landed = value === undefined || (lost.size === 1 && lost.has(value));
      if (!refused && (!(e instanceof ApiError) || e.status >= 500)) {
        mayHaveLanded.current = true;
        if (value !== undefined) lost.add(value);
      }
      // A relay in front of the station refuses a large request with 413.
      setFailure(withFiles && (isHttpStatus(e, 400) || isHttpStatus(e, 413)) ? "attachmentsRefused" : "again");
      const refusal: Refusal = {
        words,
        leftOut: isSecret,
        replaces,
        mayHaveLanded: mayHaveLanded.current,
        sent: (stored) => landed && sameAnswer(stored, answer),
      };
      if (refused) await onRefused(refusal);
      else if (withFiles && !(e instanceof ApiError)) await onLost(refusal);
      throw e;
    } finally {
      setBusy(false);
    }
  }

  function sendAnswer(optionIdxs: number[], words: string) {
    if (busy || tooLong || tooEarly()) return;
    const input: ExternalCardAnswerInput = {
      ...(optionIdxs.length > 0 ? { optionIdxs } : {}),
      ...(words ? { text: words } : {}),
      ...(staged.length > 0 ? { files: staged.map(({ file, filename }) => ({ file, filename })) } : {}),
      ...(changing ? { replaces, keepAttachmentIdxs: kept.map((a) => a.idx) } : {}),
    };
    const attachments = [...kept, ...staged];
    void send(
      () => api.answerExternalCard(token, input),
      { optionIdxs: optionIdxs.length > 0 ? optionIdxs : null, text: words, attachments, secretProvided: false },
      [...optionIdxs.map((i) => card.options[i].text), ...(typed ? [typed] : []), ...attachments.map((a) => a.filename)],
    ).catch(() => {});
  }

  // What was entered in the text box, which a secret's value does not take along.
  const besideValue = [
    ...(typed && typed !== changing?.text ? [typed] : []),
    ...staged.map((a) => a.filename),
  ];
  const canSend =
    !busy && !tooLong && (typed !== "" || kept.length + staged.length > 0 || selected.length > 0);
  const form = (
    <>
      {card.kind === "secret" ? (
        <ReplyCardSecretBox
          autoFocus={false}
          onProvide={(value) =>
            send(
              () => api.provideExternalCardSecret(token, value, replaces),
              { optionIdxs: null, text: "", attachments: [], secretProvided: true },
              // Never the value itself.
              besideValue,
              value,
            )
          }
        />
      ) : (
        <>
          <ReplyOptionChips
            card={card}
            pickable={!busy}
            selectedIdxs={selected}
            currentIdxs={changing?.optionIdxs ?? []}
            tagCurrent={!multi}
            onToggle={(i) => {
              if (!multi) sendAnswer([i], typed);
              else if (!tooEarly()) setSelected((prev) => toggleSelection(prev, i));
            }}
          />
          <ReplySelectionBar
            card={card}
            selected={selected}
            onChange={(next) => {
              if (!tooEarly()) setSelected(next);
            }}
          />
        </>
      )}
      <AskComposer
        text={text}
        onText={setText}
        placeholder={
          changing && card.kind !== "secret" ? t.replies.redecidePlaceholder : t.replies.inputPlaceholder
        }
        invalid={tooLong}
        busy={busy}
        kept={kept}
        onDropKept={(key) => {
          setKept((prev) => prev.filter((a) => keptKey(a) !== key));
          staging.setAttachError(null);
        }}
        staging={card.attachmentLimits ? staging : null}
        canSend={canSend}
        onSend={() => canSend && sendAnswer(selected, typed)}
      />
      {tooLong && (
        <div className="reply-card__error" role="alert" data-testid="ask-too-long">
          {msg.askTooLong(card.textMaxChars)}
        </div>
      )}
      {busy && staged.length > 0 && (
        <p className="ask__note" role="status" data-testid="ask-sending">
          {t.ask.sending}
        </p>
      )}
      {failure && !busy && (
        <div className="reply-card__error" role="alert" data-testid="ask-send-error">
          {
            {
              again: t.ask.sendError,
              attachmentsOff: t.ask.attachmentsOffError,
              attachmentsRefused: t.ask.attachmentsRefusedError,
            }[failure]
          }
        </div>
      )}
      {changing && (
        <button
          type="button"
          className="reply-card__cancel"
          disabled={busy}
          onClick={() => {
            if (!tooEarly()) onCancel(mayHaveLanded.current);
          }}
        >
          {t.common.cancel}
        </button>
      )}
    </>
  );
  if (!changing) return form;
  return (
    <div className="ask__change" role="group" aria-label={t.replies.redecide} tabIndex={-1} ref={startRef}>
      {form}
    </div>
  );
}

/** ReplyComposer's box without what needs a session: mentions, suggested replies
 * and the draft store. */
function AskComposer({
  text,
  onText,
  placeholder,
  invalid,
  busy,
  kept,
  onDropKept,
  staging,
  canSend,
  onSend,
}: {
  text: string;
  onText: (text: string) => void;
  placeholder: string;
  invalid: boolean;
  busy: boolean;
  kept: KeptFile[];
  onDropKept: (key: string) => void;
  /** Null while the card takes no attachments. */
  staging: AttachmentStaging | null;
  canSend: boolean;
  onSend: () => void;
}) {
  const { t } = useI18n();
  const isMobile = useIsMobile();
  const composing = useRef(false);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  // The paperclip takes some of the box's width.
  const withPaperclip = staging !== null;
  useLayoutEffect(() => {
    if (inputRef.current) autosizeTextarea(inputRef.current);
  }, [text, withPaperclip]);
  const previews: PreviewedAttachment[] = [...kept.map(asPreview), ...(staging?.pendingAttachments ?? [])];
  return (
    <div className="reply-composer">
      {(previews.length > 0 || staging?.attachError) && (
        <ComposerAttachmentPreview
          pendingAttachments={previews}
          attachError={staging?.attachError ?? null}
          onRemove={(key) => {
            if (busy) return;
            if (kept.some((a) => keptKey(a) === key)) onDropKept(key);
            else staging?.removeAttachment(key);
          }}
        />
      )}
      <div className="chat__composer-row">
        {staging && (
          <>
            <input
              ref={fileInputRef}
              className="chat__file-input"
              type="file"
              accept={ATTACH_ACCEPT}
              multiple
              hidden
              onChange={staging.onPickFile}
              data-testid="ask-file-input"
            />
            <button
              type="button"
              className="chat__attach"
              aria-label={t.chat.attachLabel}
              title={t.chat.attachLabel}
              disabled={busy}
              onClick={() => fileInputRef.current?.click()}
            >
              <PaperclipIcon size={18} />
            </button>
          </>
        )}
        <textarea
          ref={inputRef}
          className="chat__input"
          rows={1}
          value={text}
          aria-label={placeholder}
          aria-invalid={invalid}
          placeholder={placeholder}
          readOnly={busy}
          onChange={(e) => onText(e.target.value)}
          onPaste={busy ? undefined : staging?.onPaste}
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
