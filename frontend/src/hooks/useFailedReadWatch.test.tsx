// A failed read of every live view is sent again by the next return to the page.
// Runs on the real http api: the network refuses everything, so what a view asks
// for on that return is exactly what it could not read. Only starting a login or
// an upgrade succeeds: without one there is nothing to read.

import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { act, cleanup, render, screen } from "@testing-library/react";
import type { ReactElement } from "react";

vi.hoisted(() => {
  vi.stubEnv("VITE_USE_MOCK", "false");
});

import { TOKEN_KEY } from "../api/auth";
import { deferred } from "../test/deferred";
import { __resetSseDownlinkForTests } from "../api/http";
import { I18nProvider } from "../i18n";
import { ChatGalleryPanel } from "../components/ChatGalleryPanel";
import { ChatReplyCard } from "../components/ChatReplyCard";
import { RuntimeLoginDialog } from "../components/RuntimeLoginDialog";
import { RuntimeUpgradeDialog } from "../components/RuntimeUpgradeDialog";
import { TaskArtifactsBadge } from "../components/TaskArtifactsPopover";
import { TaskReplyCard } from "../components/TaskReplyCard";
import type { Member } from "../types";
import { useBootDoc } from "./useBootDoc";
import { useChat } from "./useChat";
import { useChatGroups } from "./useChatGroups";
import { useReminders } from "./useReminders";
import { useChatSuggestedReplies } from "./useChatSuggestedReplies";
import { useChatUnread } from "./useChatUnread";
import { useDocumentHistory } from "./useDocumentHistory";
import { useDueSoonLeadMinutes } from "./useDueSoonLeadMinutes";
import { useGlobalContext } from "./useGlobalContext";
import { useInsight } from "./useInsight";
import { useMachines } from "./useMachines";
import { useMembers } from "./useMembers";
import { useMonitoring } from "./useMonitoring";
import { useOutsourceWorkers } from "./useOutsourceWorkers";
import { useOwnerAvatar } from "./useOwnerAvatar";
import { ReplyCardsProvider, useReplyCards } from "./useReplyCards";
import { useRole, useRoles } from "./useRoles";
import { useSharedDoc, useSharedDocs } from "./useSharedDocs";
import { useSuggestedRepliesChat } from "./useSuggestedReplies";
import { useOwnerName } from "./useOwnerName";
import { useOpenTaskCountsByExecutor, useTaskCount } from "./useTaskCount";
import { useTaskManual, useTaskManuals } from "./useTaskManuals";
import { useTasks } from "./useTasks";
import { useWorkerCodenames } from "./useWorkerCodenames";
import { OPEN_TASK_STATUS_FILTER } from "../lib/taskStatus";

let stream: { onopen?: () => void; onmessage?: (e: { data: string }) => void; readyState: number };
class FakeEventSource {
  readyState = 1;
  constructor() {
    // eslint-disable-next-line @typescript-eslint/no-this-alias
    stream = this;
  }
  addEventListener() {}
  close() {}
}

let requests: string[] = [];
/** What the network answers, in the order it is asked; unset, it refuses. */
let answers: Promise<unknown>[] | null = null;
/** Answers by path, in the order that path is asked; consulted first. */
let routed: Record<string, Promise<unknown>[]> = {};

beforeEach(() => {
  requests = [];
  answers = null;
  routed = {};
  localStorage.setItem(TOKEN_KEY, "owner-jwt");
  vi.stubGlobal("EventSource", FakeEventSource);
  vi.stubGlobal("fetch", async (input: Request) => {
    const url = new URL(input.url);
    requests.push(`${url.pathname}${url.search}`);
    if (input.method === "POST") {
      const started = { login_id: "started", upgrade_id: "started", state: "starting" };
      return new Response(JSON.stringify(started), { headers: { "Content-Type": "application/json" } });
    }
    const answer = routed[url.pathname]?.shift() ?? answers?.shift();
    if (answer === undefined) return new Response("{}", { status: 500 });
    return new Response(JSON.stringify(await answer), { headers: { "Content-Type": "application/json" } });
  });
  vi.spyOn(console, "warn").mockImplementation(() => {});
});

afterEach(() => {
  cleanup();
  __resetSseDownlinkForTests();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  localStorage.clear();
});

const settle = () => act(() => new Promise<void>((r) => setTimeout(r, 20)));

function using(hook: () => unknown): ReactElement {
  const View = () => {
    hook();
    return null;
  };
  return <View />;
}

const translated = (view: ReactElement) => <I18nProvider>{view}</I18nProvider>;

const TASK_QUERY = { statuses: ["in_progress"], groupBy: "none" as const };
const ALL_OPEN = OPEN_TASK_STATUS_FILTER.map((s) => `statuses=${s}`).join("&");
const GONE = ["m-gone"];

const VIEWS: [string, () => ReactElement, string[]][] = [
  ["roster", () => using(useMembers), ["/api/members"]],
  ["outsource panel", () => using(useOutsourceWorkers), ["/api/members", "/api/settings"]],
  [
    "member off the roster",
    () =>
      using(() => {
        useWorkerCodenames(GONE);
        useChatUnread();
      }),
    ["/api/chat/unread-count", "/api/members/m-gone"],
  ],
  ["unread total", () => using(useChatUnread), ["/api/chat/unread-count"]],
  ["task badge", () => using(useTaskCount), ["/api/tasks/count"]],
  [
    "open tasks per member",
    () => using(useOpenTaskCountsByExecutor),
    [`/api/tasks/count?${ALL_OPEN}&group_by=none`],
  ],
  [
    "task list",
    () => using(() => useTasks(TASK_QUERY, [""])),
    [
      "/api/members",
      "/api/task-manuals",
      "/api/tasks/count?statuses=in_progress&group_by=none",
      "/api/tasks?statuses=in_progress&group_by=none&limit=50&offset=0",
    ],
  ],
  [
    "conversation",
    () => using(() => useChat("mira")),
    [
      "/api/chat/reads?with=owner",
      "/api/chat?with=mira&include_deleted=true&hide_delete_notices=true",
    ],
  ],
  ["chat groups", () => using(() => useChatGroups(null)), ["/api/chat/groups"]],
  ["quick replies per member", () => using(useChatSuggestedReplies), ["/api/chat/suggested-replies"]],
  ["reminders", () => using(useReminders), ["/api/reminders"]],
  ["quick replies", () => using(useSuggestedRepliesChat), ["/api/settings"]],
  ["due-soon lead", () => using(useDueSoonLeadMinutes), ["/api/settings"]],
  ["owner picture", () => using(useOwnerAvatar), ["/api/settings"]],
  ["display settings", () => translated(<></>), ["/api/settings", "/api/themes"]],
  [
    "waiting cards",
    () => <ReplyCardsProvider>{null}</ReplyCardsProvider>,
    ["/api/reply-cards/count", "/api/reply-cards?status=waiting"],
  ],
  ["machines", () => using(useMachines), ["/api/machines"]],
  ["monitoring", () => using(useMonitoring), ["/api/monitoring"]],
  ["roles", () => using(useRoles), ["/api/roles"]],
  ["role", () => using(() => useRole("dev")), ["/api/roles/dev"]],
  ["insight", () => using(() => useInsight("dev")), ["/api/insight/dev"]],
  ["task manuals", () => using(useTaskManuals), ["/api/task-manuals"]],
  ["task manual", () => using(() => useTaskManual("tm-1")), ["/api/task-manuals/tm-1"]],
  ["global context", () => using(useGlobalContext), ["/api/global-context"]],
  ["boot document", () => using(() => useBootDoc("offboard", "soft")), ["/api/boot-docs/offboard/soft"]],
  [
    "document history",
    () => using(() => useDocumentHistory("insight", "dev")),
    ["/api/document-history/insight/dev"],
  ],
  ["shared documents", () => using(() => useSharedDocs("failed")), ["/api/shared-docs"]],
  ["shared document", () => using(() => useSharedDoc("sd-1", "failed")), ["/api/shared-docs/sd-1"]],
  [
    "files of a conversation",
    () => translated(<ChatGalleryPanel member={{ id: "mira", name: "Mira" } as Member} onClose={() => {}} />),
    ["/api/chat/attachments?with=mira", "/api/settings", "/api/themes"],
  ],
  [
    "files of a task",
    () => translated(<TaskArtifactsBadge task={{ id: "T-1", artifactCount: 1 }} />),
    ["/api/settings", "/api/tasks/T-1/artifacts", "/api/themes"],
  ],
  [
    "card in a conversation",
    () => translated(<ChatReplyCard replyCardId="rc-1" fallbackSummary="請示" expandWhen />),
    ["/api/reply-cards/rc-1", "/api/settings", "/api/themes"],
  ],
  [
    "card in a task",
    () => translated(<TaskReplyCard replyCardId="rc-1" initialStatus="waiting" />),
    ["/api/reply-cards/rc-1", "/api/settings", "/api/themes"],
  ],
  [
    "login on a machine",
    () =>
      translated(
        <RuntimeLoginDialog machineId="m-1" machineName="M" runtime="claude" loggedIn={false} onClose={() => {}} />,
      ),
    ["/api/machines/m-1/runtime-login/started", "/api/settings", "/api/themes"],
  ],
  [
    "upgrade on a machine",
    () => translated(<RuntimeUpgradeDialog machineId="m-1" machineName="M" runtime="claude" asked="upgrade" onSignIn={() => {}} onClose={() => {}} />),
    ["/api/machines/m-1/runtime-upgrade/started", "/api/settings", "/api/themes"],
  ],
];

it.each(VIEWS)("%s: the failed reads are sent again by the next return to the page", async (_name, view, failed) => {
  render(view());
  await settle();
  // The only view here that reads nothing until it is opened.
  act(() => screen.queryByTestId("task-artifacts-badge")?.click());
  await settle();
  stream.onopen?.();
  await settle();
  // A started login or upgrade is read only when the stream says so.
  stream.onopen?.();
  await settle();

  requests = [];
  act(() => {
    window.dispatchEvent(new Event("blur"));
    document.dispatchEvent(new Event("visibilitychange"));
    window.dispatchEvent(new Event("focus"));
  });
  await settle();
  expect([...requests].sort()).toEqual(failed);
});

it("handled cards: the failed reads are sent again by the next return to the page", async () => {
  let open = () => {};
  const View = () => {
    const { loadHandled } = useReplyCards();
    open = () => void loadHandled().catch(() => {});
    return null;
  };
  render(
    <ReplyCardsProvider>
      <View />
    </ReplyCardsProvider>,
  );
  await settle();
  stream.onopen?.();
  act(() => open());
  await settle();
  requests = [];
  act(() => void window.dispatchEvent(new Event("focus")));
  await settle();
  expect([...requests].sort()).toEqual([
    "/api/reply-cards/count",
    "/api/reply-cards?status=answered",
    "/api/reply-cards?status=expired",
    "/api/reply-cards?status=waiting",
  ]);
});

type Shown = string | number | undefined;
const WORDS = { old: "舊", new: "新" };
const NUMBERS = { old: 4, new: 7 };

/** name, topic that makes it read, what it shows, the answer holding one value, the old and new value. */
const ORDERED: [string, string, () => Shown, (value: never) => unknown, { old: Shown; new: Shown }][] = [
  ["global context", "global_context", () => useGlobalContext().ctx?.text, (text: string) => ({ text }), WORDS],
  ["insight", "insight", () => useInsight("dev").insight?.text, (text: string) => ({ text }), WORDS],
  ["roles", "role_def", () => useRoles().roles[0]?.name, (name: string) => [{ key: "dev", name }], WORDS],
  ["role", "role_def", () => useRole("dev").role?.name, (name: string) => ({ key: "dev", name }), WORDS],
  [
    "task manuals",
    "task_manual",
    () => useTaskManuals().manuals[0]?.displayName,
    (display_name: string) => [{ type_key: "tm-1", display_name }],
    WORDS,
  ],
  [
    "task manual",
    "task_manual",
    () => useTaskManual("tm-1").manual?.displayName,
    (display_name: string) => ({ type_key: "tm-1", display_name }),
    WORDS,
  ],
  [
    "boot document",
    "global_context",
    () => useBootDoc("offboard", "soft").doc?.sizeChars,
    (size_chars: number) => ({ size_chars }),
    NUMBERS,
  ],
  [
    "document history",
    "insight",
    () => useDocumentHistory("insight", "dev").versions.length,
    (n: number) => Array.from({ length: n }, (_, id) => ({ id })),
    NUMBERS,
  ],
  ["shared document", "shared_doc", () => useSharedDoc("sd-1", "failed").doc?.name, (name: string) => ({ id: "sd-1", name }), WORDS],
  [
    "quick replies per member",
    "chat_suggested_reply",
    () => useChatSuggestedReplies().lists["mira"]?.[0],
    (reply: string) => ({ lists: [{ member_id: "mira", replies: [reply] }] }),
    WORDS,
  ],
  [
    "reminders",
    "reminder",
    () => useReminders().reminders?.[0]?.body,
    (body: string) => ({ reminders: [{ id: "rm-1", body }] }),
    WORDS,
  ],
  [
    "quick replies",
    "settings",
    () => useSuggestedRepliesChat()[0],
    (reply: string) => ({ suggested_replies_chat: [reply] }),
    WORDS,
  ],
  [
    "due-soon lead",
    "task",
    () => useDueSoonLeadMinutes(),
    (task_due_soon_lead_minutes: number) => ({ task_due_soon_lead_minutes }),
    NUMBERS,
  ],
];

it.each(ORDERED)("%s: an older answer that arrives last does not replace the newer one", async (_name, topic, use, holding, value) => {
  const answerOf = holding as (v: Shown) => unknown;
  const late = deferred<unknown>();
  answers = [Promise.resolve(answerOf(value.old)), late.promise, Promise.resolve(answerOf(value.new))];
  let shown: Shown;
  render(
    using(() => {
      shown = use();
    }),
  );
  act(() => stream.onopen?.());
  await settle();
  expect(shown).toBe(value.old);

  const event = () => act(() => stream.onmessage?.({ data: JSON.stringify({ topic, data: { payload: null } }) }));
  event();
  await settle();
  event();
  await settle();
  expect(shown).toBe(value.new);
  late.resolve(answerOf(value.old));
  await settle();
  expect(shown).toBe(value.new);
});

it("the re-read after a save, answered after a newer read, does not replace it", async () => {
  const late = deferred<unknown>();
  answers = [Promise.resolve({ text: "舊" }), late.promise, Promise.resolve({ text: "新" })];
  let view!: ReturnType<typeof useGlobalContext>;
  render(
    using(() => {
      view = useGlobalContext();
    }),
  );
  act(() => stream.onopen?.());
  await settle();
  let reread!: Promise<void>;
  act(() => {
    reread = view.refetch();
  });
  await settle();
  act(() => stream.onmessage?.({ data: JSON.stringify({ topic: "global_context", data: { payload: null } }) }));
  await settle();
  expect(view.ctx?.text).toBe("新");
  late.resolve({ text: "舊" });
  await act(() => reread);
  expect(view.ctx?.text).toBe("新");
});

const shownIn = (text: (value: string) => string) => () =>
  [WORDS.old, WORDS.new].find((v) => document.body.textContent?.includes(text(v)));

/** name, the read's path, the event that makes it read, the view, what it shows,
 * the answer holding one value, and whether the view reads before any event. */
const ORDERED_VIEWS: [string, string, Record<string, unknown>, () => ReactElement, () => Shown, (v: string) => unknown, boolean][] = [
  [
    "files of a conversation",
    "/api/chat/attachments",
    { topic: "chat", data: { payload: { id: "c-1", from: "mira", to: "owner" } } },
    () => translated(<ChatGalleryPanel member={{ id: "mira", name: "Mira" } as Member} onClose={() => {}} />),
    () => [WORDS.old, WORDS.new].find((v) => document.querySelector(`img[alt="${v}.png"]`)),
    (v) => [{ id: "a-1", url: "/f/a-1", filename: `${v}.png`, mime: "image/png", is_image: true, message_id: "c-1", from: "mira", to: "owner", ts: 1 }],
    true,
  ],
  [
    "files of a task",
    "/api/tasks/T-1/artifacts",
    { topic: "task", data: { payload: { id: "T-1" } } },
    () => translated(<TaskArtifactsBadge task={{ id: "T-1", artifactCount: 1 }} />),
    shownIn((v) => `${v}的交付`),
    (v) => ({ artifacts: [{ id: "ta-1", kind: "link", url: "https://example.com", name: `${v}的交付` }] }),
    true,
  ],
  [
    "login on a machine",
    "/api/machines/m-1/runtime-login/started",
    { topic: "runtime_login", data: { payload: null } },
    () =>
      translated(
        <RuntimeLoginDialog machineId="m-1" machineName="M" runtime="claude" loggedIn={false} onClose={() => {}} />,
      ),
    shownIn((v) => `${v}@example.com`),
    (v) => ({ login_id: "started", machine_id: "m-1", runtime: "claude", state: "succeeded", account: { email: `${v}@example.com` }, updated_ts: 1 }),
    false,
  ],
  [
    "upgrade on a machine",
    "/api/machines/m-1/runtime-upgrade/started",
    { topic: "runtime_upgrade", data: { payload: null } },
    () => translated(<RuntimeUpgradeDialog machineId="m-1" machineName="M" runtime="claude" asked="upgrade" onSignIn={() => {}} onClose={() => {}} />),
    shownIn((v) => `${v}版`),
    (v) => ({ upgrade_id: "started", machine_id: "m-1", runtime: "claude", state: "succeeded", from_version: "1.0", to_version: `${v}版`, started_ts: 1, updated_ts: 1 }),
    false,
  ],
];

it.each(ORDERED_VIEWS)("%s: an older answer that arrives last does not replace the newer one", async (_name, path, event, view, shown, holding, readsAtOnce) => {
  const late = deferred<unknown>();
  routed[path] = [
    ...(readsAtOnce ? [Promise.resolve(holding(WORDS.old))] : []),
    late.promise,
    Promise.resolve(holding(WORDS.new)),
  ];
  render(view());
  await settle();
  act(() => screen.queryByTestId("task-artifacts-badge")?.click());
  act(() => stream.onopen?.());
  await settle();
  if (readsAtOnce) expect(shown()).toBe(WORDS.old);

  const send = () => act(() => stream.onmessage?.({ data: JSON.stringify(event) }));
  send();
  await settle();
  send();
  await settle();
  expect(shown()).toBe(WORDS.new);
  late.resolve(holding(WORDS.old));
  await settle();
  expect(shown()).toBe(WORDS.new);
});

it("task types of the task list: an older answer that arrives last does not replace the newer one", async () => {
  const late = deferred<unknown>();
  const types = (display_name: string) => [{ type_key: "tm-1", display_name }];
  routed["/api/task-manuals"] = [Promise.resolve(types(WORDS.old)), late.promise, Promise.resolve(types(WORDS.new))];
  let shown: Shown;
  render(
    using(() => {
      shown = useTasks(TASK_QUERY, [""]).taskTypes[0]?.displayName;
    }),
  );
  act(() => stream.onopen?.());
  await settle();
  expect(shown).toBe(WORDS.old);
  const event = () => act(() => stream.onmessage?.({ data: JSON.stringify({ topic: "task_manual", data: { payload: null } }) }));
  event();
  await settle();
  event();
  await settle();
  expect(shown).toBe(WORDS.new);
  late.resolve(types(WORDS.old));
  await settle();
  expect(shown).toBe(WORDS.new);
});

// The shared settings copy already drops an older answer, unless this tab saved a
// setting in between: then the older read is handed back as it was.
it.each([
  [
    "due-soon lead",
    "task",
    () => useDueSoonLeadMinutes(),
    (v: number) => ({ task_due_soon_lead_minutes: v }),
    NUMBERS,
  ],
  ["quick replies", "settings", () => useSuggestedRepliesChat()[0], (v: string) => ({ suggested_replies_chat: [v] }), WORDS],
] as [string, string, () => Shown, (v: never) => Record<string, unknown>, { old: Shown; new: Shown }][])(
  "%s: a read sent before this tab saved a setting, answered last, does not replace the newer one",
  async (_name, topic, use, holding, value) => {
    const answerOf = holding as (v: Shown) => Record<string, unknown>;
    const late = deferred<unknown>();
    routed["/api/settings"] = [
      Promise.resolve(answerOf(value.old)),
      late.promise,
      Promise.resolve({ ...answerOf(value.new), owner_name: "Eva" }),
      Promise.resolve(answerOf(value.new)),
    ];
    let shown: Shown;
    let rename = (_: string) => {};
    render(
      using(() => {
        shown = use();
        rename = useOwnerName("").setOwnerName;
      }),
    );
    act(() => stream.onopen?.());
    await settle();
    expect(shown).toBe(value.old);

    const event = () => act(() => stream.onmessage?.({ data: JSON.stringify({ topic, data: { payload: null } }) }));
    event();
    await settle();
    act(() => rename("Eva"));
    await settle();
    event();
    await settle();
    expect(shown).toBe(value.new);
    late.resolve(answerOf(value.old));
    await settle();
    expect(shown).toBe(value.new);
  },
);
