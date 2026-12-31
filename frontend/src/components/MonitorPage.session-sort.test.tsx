// §3 AI 會話 — column sorting over the MERGED member + outsource list (T-135).
//
// Two things this file exists to hold shut:
//
//  1. THE MERGE MUST NOT LOSE A ROW. The table now builds one array out of two
//     lanes, and a merge bug (a filter that eats the other lane, a key
//     collision) removes rows silently — the table simply renders fewer. So the
//     row count is asserted against 正職列數 + 外包列數 in BOTH the default
//     state and a sorted one. Pinning only the sorted state would be useless
//     here: the default screen is deliberately unchanged, which is exactly the
//     state a merge bug can hide in.
//
//  2. THE DEFAULT SCREEN IS NOT THE MERGED ORDER. Owner ruling: until a column
//     is clicked the table reads 正職在前、外包在後 with each lane in the order
//     it already had — including the worker lane's own 依任務建立時間新→舊
//     (useOutsourceWorkers.sortWorkers). Interleaving is what a CLICK buys.

import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent } from "@testing-library/react";
import { I18nProvider } from "../i18n";
import { MonitorPage } from "./MonitorPage";
import type { Member, MonSessionView } from "../types";
import type { OutsourceWorkerView } from "../api/adapter";
import { outsourceRow } from "../test/outsourceRow";

const listMembers = vi.fn(async (): Promise<Member[]> => []);
const getMonitoring = vi.fn(async () => ({
  accounts: [],
  sessions: [] as MonSessionView[],
  machines: [],
}));
const outsourceOnRoster = vi.fn(
  async (): Promise<OutsourceWorkerView[]> => []
);

vi.mock("../api", () => ({
  api: {
    listMembers: async () => [
      ...(await listMembers()),
      ...(await outsourceOnRoster()).map(outsourceRow),
    ],
    listMachines: () => Promise.resolve([]),
    getMonitoring: () => getMonitoring(),
    listTasks: () => Promise.resolve([]),
    listTaskTypes: () => Promise.resolve([]),
    getServerSettings: () => Promise.resolve({ outsourceMaxParallel: 0 }),
    getBackupHealth: () =>
      Promise.resolve({
        status: "healthy",
        code: "",
        detail: "",
        newestBackupTs: 1785600000,
        newestBackupAgeSecs: 3600,
        staleAfterSecs: 43200,
        sinceTs: null,
        checkedTs: 1785603600,
      }),
    subscribeEvents: () => () => {},
  },
}));

const session = (over: Partial<MonSessionView> = {}): MonSessionView => ({
  id: "mem-eva",
  name: "Eva",
  role: "engineer",
  model: "opus-4.8",
  effort: "",
  machine: "mbp5",
  account: "eva@example.test",
  runtime: "claude",
  status: "online",
  contextPct: 42,
  compactionCount: null,
  autoCompactWindow: null,
  cost: 3.5,
  bankedCost: null,
  ...over,
});

const worker = (over: Partial<OutsourceWorkerView> = {}): OutsourceWorkerView => ({
  id: "ow-1",
  codename: "O-7",
  model: "opus-4.8",
  effort: "high",
  taskId: "task-1",
  taskTitle: "Migrate the billing importer",
  taskCreatedTs: 1000,
  machine: "mbp5",
  account: "pool@example.test",
  contextPct: 71,
  cost: 5.25,
  bankedCost: 1.75,
  ...over,
});

function renderMonitor() {
  return render(
    <I18nProvider>
      <MonitorPage />
    </I18nProvider>
  );
}

/** Every row of the §3 table, in the order it is painted, regardless of lane. */
function sessionRows(): HTMLElement[] {
  return Array.from(
    document.querySelectorAll<HTMLElement>("tr[data-session-row]")
  );
}

/** The text of one column of the §3 table, top row to bottom row. */
function column(index: number): string[] {
  return sessionRows().map(
    (r) => r.querySelectorAll("td")[index].textContent?.trim() ?? ""
  );
}

const memberNames = () =>
  sessionRows().map(
    (r) => r.querySelector(".mon-member__name")?.textContent?.trim() ?? ""
  );

/** The 模型 column, top row to bottom. Read off `.mon-model` rather than the
 * whole `<td>`: that cell also carries the EffortBadge, whose text would ride
 * along in `textContent` and blur the assertion. */
const modelCells = () =>
  sessionRows().map(
    (r) => r.querySelector(".mon-model")?.textContent?.trim() ?? ""
  );

/** One fixture for the four per-column checks below. Every column's correct
 * 升冪 is a DIFFERENT permutation of these three rows, and none of them is the
 * feed order:
 *
 *   feed      Eva, Kai, Lin
 *   機器 升   Kai(alpha), Eva(beta),  Lin(gamma)
 *   帳號 升   Kai(abe),   Lin(bea),   Eva(carl)
 *   模型 升   Lin(haiku), Eva(opus),  Kai(sonnet)
 *   估計$ 升  Eva(2.45),  Lin(2.5),   Kai(10.1)
 *
 * So a header wired to the wrong column, a 降冪 that quietly stays 升冪, or a
 * table that is not sorting at all cannot produce any of the asserted orders by
 * coincidence.
 *
 * The 估計 $ figures are picked so the two READINGS of the same values disagree:
 * compared as text they order 2.5 < 2.45 < 10.1 ("$3","$2","$10"), compared as
 * money 2.45 < 2.5 < 10.1 ("$2","$3","$10"). A fixture where both readings
 * agree would assert nothing about which one the column uses. */
const fourColumnSessions = (): MonSessionView[] => [
  session({
    id: "mem-eva",
    name: "Eva",
    machine: "beta",
    account: "carl@example.test",
    model: "opus-4.8",
    cost: 2.45,
    bankedCost: null,
  }),
  session({
    id: "mem-kai",
    name: "Kai",
    machine: "alpha",
    account: "abe@example.test",
    model: "sonnet-4.5",
    cost: 10.1,
    bankedCost: null,
  }),
  session({
    id: "mem-lin",
    name: "Lin",
    machine: "gamma",
    account: "bea@example.test",
    model: "haiku-4.5",
    cost: 2.5,
    bankedCost: null,
  }),
];

describe("MonitorPage AI Sessions — column sort", () => {
  beforeEach(() => {
    listMembers.mockResolvedValue([]);
    getMonitoring.mockResolvedValue({ accounts: [], sessions: [], machines: [] });
    outsourceOnRoster.mockResolvedValue([]);
    window.location.hash = "";
  });

  // ── the row-count guard ──────────────────────────────────────────────────
  // 正職列數 = sessions minus the ow- prefixed ones minus warden/outsource
  // roster kinds; 外包列數 = the whole worker list. Their sum is the merged
  // list, in every sort state.

  it("renders one row per member session plus one per outsource worker", async () => {
    listMembers.mockResolvedValue([
      { id: "mem-eva", name: "Eva", kind: "staff" } as Member,
      { id: "mem-kai", name: "Kai", kind: "staff" } as Member,
      // negative controls: neither of these is an AI session row
      { id: "warden-1", name: "Warden", kind: "warden" } as Member,
      { id: "ow-2", name: "O-9", kind: "outsource" } as Member,
    ]);
    getMonitoring.mockResolvedValue({
      accounts: [],
      machines: [],
      sessions: [
        session({ id: "mem-eva", name: "Eva" }),
        session({ id: "mem-kai", name: "Kai" }),
        session({ id: "warden-1", name: "Warden" }),
        session({ id: "ow-1" }),
        session({ id: "ow-2" }),
      ],
    });
    outsourceOnRoster.mockResolvedValue([
      worker({ id: "ow-1", codename: "O-7", taskCreatedTs: 2000 }),
      worker({ id: "ow-2", codename: "O-9", taskCreatedTs: 1000 }),
    ]);
    renderMonitor();

    await screen.findByText("Eva");
    // 2 member rows (warden and the ow- session are both excluded) + 2 workers
    expect(screen.getAllByTestId("mon-outsource-row")).toHaveLength(2);
    expect(sessionRows()).toHaveLength(4);

    // …and the merge must still hold every one of them once a column reorders
    // the two lanes into each other.
    fireEvent.click(screen.getByTestId("mon-sort-member"));
    expect(sessionRows()).toHaveLength(4);
    expect(screen.getAllByTestId("mon-outsource-row")).toHaveLength(2);
    fireEvent.click(screen.getByTestId("mon-sort-member"));
    expect(sessionRows()).toHaveLength(4);
  });

  // ── B3: the untouched default screen ─────────────────────────────────────

  it("lists members before outsource workers until a column is picked", async () => {
    getMonitoring.mockResolvedValue({
      accounts: [],
      machines: [],
      // Zoe BEFORE Ada: the member lane keeps the order the feed gave it. A
      // default that is secretly "sorted by 成員" would swap these two.
      sessions: [
        session({ id: "mem-zoe", name: "Zoe" }),
        session({ id: "mem-ada", name: "Ada" }),
      ],
    });
    outsourceOnRoster.mockResolvedValue([
      worker({ id: "ow-1", codename: "O-7", taskCreatedTs: 2000 }),
      worker({ id: "ow-2", codename: "O-9", taskCreatedTs: 1000 }),
    ]);
    renderMonitor();

    await screen.findByText("Zoe");
    expect(memberNames()).toEqual([
      "Zoe",
      "Ada",
      "O-7",
      "O-9",
    ]);
  });

  it("keeps the worker lane's own 任務建立時間新→舊 order by default", async () => {
    // O-9 has the NEWER bound task, so useOutsourceWorkers puts it first. The
    // merge must not quietly re-order the lane back into fetch order.
    outsourceOnRoster.mockResolvedValue([
      worker({ id: "ow-1", codename: "O-7", taskCreatedTs: 1000 }),
      worker({ id: "ow-2", codename: "O-9", taskCreatedTs: 5000 }),
    ]);
    renderMonitor();

    await screen.findAllByTestId("mon-outsource-row");
    expect(memberNames()).toEqual(["O-9", "O-7"]);
  });

  // ── A2: two states, and the merge a click produces ───────────────────────

  it("interleaves the two lanes once a column is picked, and only then", async () => {
    getMonitoring.mockResolvedValue({
      accounts: [],
      machines: [],
      sessions: [
        session({ id: "mem-eva", name: "Eva", machine: "beta" }),
        session({ id: "ow-1", machine: "alpha" }),
      ],
    });
    outsourceOnRoster.mockResolvedValue([worker({ id: "ow-1" })]);
    renderMonitor();

    await screen.findByText("Eva");
    expect(column(1)).toEqual(["beta", "alpha"]);

    fireEvent.click(screen.getByTestId("mon-sort-machine"));
    expect(column(1)).toEqual(["alpha", "beta"]);
  });

  it("toggles between 升 and 降 forever, never back to the default order", async () => {
    getMonitoring.mockResolvedValue({
      accounts: [],
      machines: [],
      sessions: [
        session({ id: "mem-eva", name: "Eva", machine: "beta" }),
        session({ id: "ow-1", machine: "alpha" }),
      ],
    });
    outsourceOnRoster.mockResolvedValue([worker({ id: "ow-1" })]);
    renderMonitor();

    await screen.findByText("Eva");
    const header = screen.getByTestId("mon-sort-machine");

    fireEvent.click(header);
    expect(column(1)).toEqual(["alpha", "beta"]);
    fireEvent.click(header);
    expect(column(1)).toEqual(["beta", "alpha"]);
    // a third click is 升 again — NOT the 正職在前 default (which would also
    // read ["beta", "alpha"] here, hence the machine-column check below)
    fireEvent.click(header);
    expect(column(1)).toEqual(["alpha", "beta"]);
  });

  it("switching to another column starts that one ascending", async () => {
    getMonitoring.mockResolvedValue({
      accounts: [],
      machines: [],
      sessions: [
        session({ id: "mem-eva", name: "Eva", machine: "beta", cost: 9, bankedCost: null }),
        session({ id: "ow-1", machine: "alpha", cost: 1, bankedCost: null }),
      ],
    });
    outsourceOnRoster.mockResolvedValue([worker({ id: "ow-1" })]);
    renderMonitor();

    await screen.findByText("Eva");
    const machine = screen.getByTestId("mon-sort-machine");
    fireEvent.click(machine);
    fireEvent.click(machine); // now 降冪 on 機器
    expect(column(1)).toEqual(["beta", "alpha"]);

    fireEvent.click(screen.getByTestId("mon-sort-estCost"));
    expect(column(5)).toEqual(["$1", "$9"]);
  });

  // ── the numeric columns order by magnitude, not by printed text ──────────

  it("orders context by percentage, not by the string the cell prints", async () => {
    getMonitoring.mockResolvedValue({
      accounts: [],
      machines: [],
      sessions: [
        session({ id: "mem-eva", name: "Eva", contextPct: 42 }),
        session({ id: "mem-kai", name: "Kai", contextPct: 100 }),
        session({ id: "mem-lin", name: "Lin", contextPct: 7 }),
      ],
    });
    renderMonitor();

    await screen.findByText("Eva");
    fireEvent.click(screen.getByTestId("mon-sort-context"));
    // lexicographically "100%" < "42%" < "7%"; by magnitude it is the reverse
    expect(column(4)).toEqual(["7%", "42%", "100%"]);
  });

  // ── every column orders by its OWN value, both ways ──────────────────────

  it("orders 機器 by machine name, ascending then descending", async () => {
    getMonitoring.mockResolvedValue({
      accounts: [],
      machines: [],
      sessions: fourColumnSessions(),
    });
    renderMonitor();

    await screen.findByText("Eva");
    const header = screen.getByTestId("mon-sort-machine");

    fireEvent.click(header);
    expect(column(1)).toEqual(["alpha", "beta", "gamma"]);
    fireEvent.click(header);
    expect(column(1)).toEqual(["gamma", "beta", "alpha"]);
  });

  it("orders 帳號 by account, ascending then descending", async () => {
    getMonitoring.mockResolvedValue({
      accounts: [],
      machines: [],
      sessions: fourColumnSessions(),
    });
    renderMonitor();

    await screen.findByText("Eva");
    const header = screen.getByTestId("mon-sort-account");

    fireEvent.click(header);
    expect(column(2)).toEqual([
      "abe@example.test",
      "bea@example.test",
      "carl@example.test",
    ]);
    fireEvent.click(header);
    expect(column(2)).toEqual([
      "carl@example.test",
      "bea@example.test",
      "abe@example.test",
    ]);
  });

  it("orders 模型 by model name, ascending then descending", async () => {
    getMonitoring.mockResolvedValue({
      accounts: [],
      machines: [],
      sessions: fourColumnSessions(),
    });
    renderMonitor();

    await screen.findByText("Eva");
    const header = screen.getByTestId("mon-sort-model");

    fireEvent.click(header);
    expect(modelCells()).toEqual(["haiku-4.5", "opus-4.8", "sonnet-4.5"]);
    fireEvent.click(header);
    expect(modelCells()).toEqual(["sonnet-4.5", "opus-4.8", "haiku-4.5"]);
  });

  it("orders 估計 $ by amount, not by the string the cell prints", async () => {
    getMonitoring.mockResolvedValue({
      accounts: [],
      machines: [],
      sessions: fourColumnSessions(),
    });
    renderMonitor();

    await screen.findByText("Eva");
    const header = screen.getByTestId("mon-sort-estCost");

    // as text the same three values read "$3", "$2", "$10" — the money reading
    // is the one that must win, in both directions
    fireEvent.click(header);
    expect(column(5)).toEqual(["$2", "$3", "$10"]);
    fireEvent.click(header);
    expect(column(5)).toEqual(["$10", "$3", "$2"]);
  });

  // ── the dash rule ────────────────────────────────────────────────────────

  it("sinks rows whose cell shows a dash to the bottom in BOTH directions", async () => {
    getMonitoring.mockResolvedValue({
      accounts: [],
      machines: [],
      sessions: [
        session({ id: "mem-eva", name: "Eva", machine: "beta" }),
        session({ id: "mem-kai", name: "Kai", machine: "" }),
        session({ id: "mem-lin", name: "Lin", machine: "alpha" }),
      ],
    });
    renderMonitor();

    await screen.findByText("Eva");
    const header = screen.getByTestId("mon-sort-machine");

    fireEvent.click(header);
    expect(column(1)).toEqual(["alpha", "beta", "—"]);
    fireEvent.click(header);
    expect(column(1)).toEqual(["beta", "alpha", "—"]);
  });

  it("sinks an outsource row with no session at all to the bottom too", async () => {
    getMonitoring.mockResolvedValue({
      accounts: [],
      machines: [],
      sessions: [session({ id: "mem-eva", name: "Eva", machine: "beta" })],
    });
    // no ow-1 row in `sessions` ⇒ every telemetry column is a dash
    outsourceOnRoster.mockResolvedValue([worker({ id: "ow-1" })]);
    renderMonitor();

    await screen.findByText("Eva");
    const header = screen.getByTestId("mon-sort-machine");

    fireEvent.click(header);
    expect(column(1)).toEqual(["beta", "—"]);
    fireEvent.click(header);
    expect(column(1)).toEqual(["beta", "—"]);
  });

  // ── accessibility ────────────────────────────────────────────────────────

  it("marks the sorted column with aria-sort and leaves the others none", async () => {
    getMonitoring.mockResolvedValue({
      accounts: [],
      machines: [],
      sessions: [session()],
    });
    renderMonitor();

    await screen.findByText("Eva");
    const th = (col: string) =>
      screen.getByTestId(`mon-sort-${col}`).closest("th")!;

    expect(th("machine").getAttribute("aria-sort")).toBe("none");

    fireEvent.click(screen.getByTestId("mon-sort-machine"));
    expect(th("machine").getAttribute("aria-sort")).toBe("ascending");
    expect(th("model").getAttribute("aria-sort")).toBe("none");

    fireEvent.click(screen.getByTestId("mon-sort-machine"));
    expect(th("machine").getAttribute("aria-sort")).toBe("descending");
  });

  it("sorts from the keyboard — the header is a focusable button", async () => {
    getMonitoring.mockResolvedValue({
      accounts: [],
      machines: [],
      sessions: [
        session({ id: "mem-eva", name: "Eva", machine: "beta" }),
        session({ id: "mem-kai", name: "Kai", machine: "alpha" }),
      ],
    });
    renderMonitor();

    await screen.findByText("Eva");
    const header = screen.getByTestId("mon-sort-machine");
    // A real <button> is Tab-reachable and fires on Enter/Space without a
    // hand-rolled key handler; asserting the tag is asserting both.
    expect(header.tagName).toBe("BUTTON");
    header.focus();
    expect(document.activeElement).toBe(header);

    fireEvent.click(header);
    expect(column(1)).toEqual(["alpha", "beta"]);
  });

  // Found by the independent review (Lumi), not by this file: every fixture
  // above gives a member the SAME name in its roster row and its session row,
  // so `roster?.name ?? session.name` collapsing to plain `session.name` left
  // all fifteen checks green. The member column is the one column whose two
  // lanes do not share a source, which is exactly why it needed a fixture that
  // makes the two disagree.
  // TWO rows, and their roster names sort in the OPPOSITE order from their
  // session names, so the sorted assertion below can tell the two sources
  // apart. (With one row it could not: a single row sorts to itself under
  // either key, which is a check that cannot fail — caught in review.)
  //
  //   feed order        Zoe, Ada          (also what a session-name 升冪 gives)
  //   roster-name 升冪   Ada, Zoe
  //   session-name 升冪  Zoe, Ada          ← "Ann" < "Zed"
  it("takes a member's name from the roster, not from the session row", async () => {
    listMembers.mockResolvedValue([
      { id: "mem-zoe", name: "Zoe Renamed", kind: "staff" } as Member,
      { id: "mem-ada", name: "Ada Renamed", kind: "staff" } as Member,
    ]);
    getMonitoring.mockResolvedValue({
      accounts: [],
      machines: [],
      sessions: [
        session({ id: "mem-zoe", name: "Ann Stale" }),
        session({ id: "mem-ada", name: "Zed Stale" }),
      ],
    });
    renderMonitor();

    await screen.findByText("Zoe Renamed");
    // what is PRINTED comes from the roster
    expect(memberNames()).toEqual(["Zoe Renamed", "Ada Renamed"]);
    // and what is SORTED is that same printed value: keyed on the session
    // names this would stay in feed order instead.
    fireEvent.click(screen.getByTestId("mon-sort-member"));
    expect(memberNames()).toEqual(["Ada Renamed", "Zoe Renamed"]);
  });

  it("draws a roster member's presence dot on the avatar corner and none on the role line, and no dot for a session without a roster member", async () => {
    listMembers.mockResolvedValue([
      { id: "mem-eva", name: "Eva", kind: "staff", lifecycle: "stopped" } as Member,
    ]);
    getMonitoring.mockResolvedValue({
      accounts: [],
      machines: [],
      sessions: [session(), session({ id: "mem-ghost", name: "Ghost" })],
    });
    renderMonitor();

    const staffCell = (await screen.findByText("Eva")).closest(".mon-member")!;
    const dots = staffCell.querySelectorAll(".lifecycle-dot");
    expect(dots).toHaveLength(1);
    expect(dots[0].closest(".presence-avatar__dot")).not.toBeNull();
    expect(dots[0].classList.contains("lifecycle-dot--stopped")).toBe(true);
    expect(staffCell.querySelector(".mon-member__sub .lifecycle-dot")).toBeNull();
    const ghostCell = screen.getByText("Ghost").closest(".mon-member")!;
    expect(ghostCell.querySelector(".lifecycle-dot")).toBeNull();
  });

  it("a roster member or outsource worker whose login warnings carry a current Claude pair shows the mark named beta 未登入 Claude, and the rows without one show none", async () => {
    listMembers.mockResolvedValue([
      {
        id: "mem-eva",
        name: "Eva",
        kind: "staff",
        runtimeLoginWarnings: [
          { machineId: "m-beta", machineName: "beta", runtime: "claude", pending: false },
        ],
      } as Member,
      { id: "mem-kai", name: "Kai", kind: "staff" } as Member,
    ]);
    getMonitoring.mockResolvedValue({
      accounts: [],
      machines: [],
      sessions: [
        session({ id: "mem-eva", name: "Eva" }),
        session({ id: "mem-kai", name: "Kai" }),
      ],
    });
    outsourceOnRoster.mockResolvedValue([
      worker({
        runtimeLoginWarnings: [
          { machineId: "m-beta", machineName: "beta", runtime: "claude", pending: false },
        ],
      }),
      worker({ id: "ow-2", codename: "O-9", taskCreatedTs: 500 }),
    ]);
    renderMonitor();

    await screen.findByText("Eva");
    await screen.findAllByTestId("mon-outsource-row");
    const marks = sessionRows().map((r) =>
      Array.from(r.querySelectorAll('[data-testid="runtime-login-warning"]')).map((m) =>
        m.getAttribute("aria-label")
      )
    );
    const loggedOut = "beta 未登入 Claude\n可到「監控」頁的機器資訊，在 Claude 欄按版本號 →「登入」";
    expect(marks).toEqual([[loggedOut], [], [loggedOut], []]);
  });

  it("a roster member or outsource worker with only a model-call warning shows the mark named after that reason, and the rows without one show none", async () => {
    listMembers.mockResolvedValue([
      {
        id: "mem-eva",
        name: "Eva",
        kind: "staff",
        modelCallWarnings: [
          {
            runtime: "claude",
            kind: "server",
            code: "overloaded",
            resetsAt: null,
            sinceTs: 1_790_000_000,
            accountWide: false,
          },
        ],
      } as Member,
      { id: "mem-kai", name: "Kai", kind: "staff" } as Member,
    ]);
    getMonitoring.mockResolvedValue({
      accounts: [],
      machines: [],
      sessions: [
        session({ id: "mem-eva", name: "Eva" }),
        session({ id: "mem-kai", name: "Kai" }),
      ],
    });
    outsourceOnRoster.mockResolvedValue([
      worker({
        modelCallWarnings: [
          {
            runtime: "claude",
            kind: "server",
            code: "overloaded",
            resetsAt: null,
            sinceTs: 1_790_000_000,
            accountWide: false,
          },
        ],
      }),
      worker({ id: "ow-2", codename: "O-9", taskCreatedTs: 500 }),
    ]);
    renderMonitor();

    await screen.findByText("Eva");
    await screen.findAllByTestId("mon-outsource-row");
    const marks = sessionRows().map((r) =>
      Array.from(r.querySelectorAll('[data-testid="runtime-login-warning"]')).map((m) =>
        m.getAttribute("aria-label")
      )
    );
    expect(marks).toEqual([["Claude 伺服器異常"], [], ["Claude 伺服器異常"], []]);
  });

  it("a member or outsource worker whose auto-compact window is more than 10% off 1M shows a mark naming the window beside the context, a window within 10% or none shows the context alone, and a codex session shows its window and compactions as text", async () => {
    listMembers.mockResolvedValue([]);
    getMonitoring.mockResolvedValue({
      accounts: [],
      machines: [],
      sessions: [
        session({ id: "mem-eva", name: "Eva", contextPct: 42, autoCompactWindow: 401_234 }),
        session({ id: "mem-kai", name: "Kai", contextPct: 42, autoCompactWindow: 1_100_000 }),
        session({ id: "mem-lin", name: "Lin", contextPct: 42, autoCompactWindow: null }),
        session({ id: "mem-moe", name: "Moe", runtime: "codex", contextPct: 42, autoCompactWindow: 828_400, compactionCount: 0 }),
        session({ id: "mem-ned", name: "Ned", runtime: "codex", contextPct: 42, autoCompactWindow: null, compactionCount: 1 }),
        session({ id: "ow-1", contextPct: 71, autoCompactWindow: 1_120_000 }),
        session({ id: "ow-2", contextPct: 71, autoCompactWindow: 900_000 }),
      ],
    });
    outsourceOnRoster.mockResolvedValue([
      worker(),
      worker({ id: "ow-2", codename: "O-9", taskCreatedTs: 500 }),
    ]);
    renderMonitor();

    await screen.findByText("Eva");
    await screen.findAllByTestId("mon-outsource-row");
    const contextCells = sessionRows().map((r) => {
      const cell = r.querySelectorAll("td")[4];
      return {
        text: cell.textContent,
        marks: Array.from(
          cell.querySelectorAll('[data-testid="mon-auto-compact-window-warning"]')
        ).map((m) => m.getAttribute("aria-label")),
      };
    });
    expect(contextCells).toEqual([
      { text: "42% ", marks: ["記憶壓縮上限約 40 萬 token，預期 100 萬 token。"] },
      { text: "42%", marks: [] },
      { text: "42%", marks: [] },
      { text: "42% · 上限 83 萬 (記憶壓縮次數：0)", marks: [] },
      { text: "42% (記憶壓縮次數：1)", marks: [] },
      { text: "71% ", marks: ["記憶壓縮上限約 112 萬 token，預期 100 萬 token。"] },
      { text: "71%", marks: [] },
    ]);
  });
});
