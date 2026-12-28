import type { Dict } from "./zh";
import type { Effort } from "../../types";

// Day-divider label pieces (chat.dateOn / dateOnYear): index 0 = Sunday /
// January, matching Date#getDay() and 1-based month - 1.
const WEEKDAYS_EN = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const MONTHS_EN = [
  "Jan", "Feb", "Mar", "Apr", "May", "Jun",
  "Jul", "Aug", "Sep", "Oct", "Nov", "Dec",
];

export const en: Dict = {
  user: "CEO (You)",
  common: {
    emptyValue: "-",
    apply: "Apply",
    cancel: "Cancel",
    filterButton: "Filters",
    filterDone: "Done",
    filterAppliedLead: "",
    filterAppliedTailOne: "filter applied",
    filterAppliedTailMany: "filters applied",
    textShowAll: "Show all",
    infoAboutLead: "About ",
    infoAboutTail: "",
    textShowLess: "Show less",
  },
  aiTools: {
    title: "Connect to OffiCraft via MCP",
    group: "Integrations",
    connected: "Connected tools",
    read: "Read",
    kinds: { chat: "conversations", reply_cards: "reply cards", files: "files members sent", tasks: "task progress" },
    write: "Write",
    covers: (things: string[]) => things.join(", "),
    canTalkTo: "May talk to",
    allMembers: "All members, including later ones",
    noMembers: "No member chosen",
    allOutsource: "All outsource members",
    saveError: "Not saved. Try again.",
    address: "Connection URL",
    addressHint: "Add it as a connector in an AI tool such as Claude, choose OAuth as the sign-in method, then press Allow in OffiCraft. The URL holds no key.",
    copy: "Copy URL",
    copied: "Copied",
    copyError: "Could not copy. Select the URL by hand.",
    empty: "No tool is connected yet.",
    lastUsed: (at: string | null) => (at === null ? "Not used yet" : `Last used ${at}`),
    disconnect: "Disconnect",
    disconnectError: "Could not disconnect. Try again.",
    loadError: "Could not read the list. Try again.",
  },
  viaMcp: {
    message: (tool: string) => `via MCP (${tool})`,
    answer: (tool: string) => `Answered through ${tool} (MCP)`,
  },
  mcpConsent: {
    pageTitle: "Allow a connection",
    unnamedTool: "Unnamed tool",
    title: (tool: string) => `Allow "${tool}" to talk to members as you?`,
    read: "Read",
    write: "Write",
    members: "Members",
    allMembers: "All, including outsource members",
    noteLead: "What it reads passes through its servers. After you allow it, you go back to ",
    noteTail: ". You can change this later in Settings.",
    allow: "Allow",
    deny: "Don't allow",
    failedTitle: "Not connected",
    badRequest: "This request is incomplete or no longer valid. Go back to the tool and connect again.",
    failed: "Something went wrong. Try again.",
    retry: "Try again",
  },
  diff: {
    ariaLabel: "Line-by-line comparison",
    beforeLabel: "Previous version",
    afterLabel: "Current content",
    addedLine: "Added line",
    removedLine: "Removed line",
    contextLine: "Unchanged line",
    noChanges: "These two versions are identical",
    viewLabel: "Comparison layout",
    viewUnified: "Single column",
    viewSplit: "Side by side",
    wholeDocNote: "Whole document (nothing folded)",
    // The heading over one side, when the host can show that side on its own.
    openSide: (label: string) => `Open "${label}" on its own`,
    tooLargeLead: "Too long to compare line by line (",
    tooLargeTail: " lines).",
  },
  share: {
    button: "Share",
    titleLead: "Share \"",
    titleTail: "\"",
    hint: "Anyone with this link can view it. No sign-in required.",
    hintThisComputer: "This link only opens on this computer.",
    linkLabel: "Share link",
    copy: "Copy link",
    copied: "Copied",
    mintFailed: "Couldn't create the link",
    copyFailed: "Couldn't copy the link",
    qr: "QR Code",
    back: "Back",
    close: "Close",
  },
  connection: {
    lostTitle: "Live updates disconnected",
    lostBody:
      "Reconnecting automatically — what you see may be out of date.",
    reload: "Reload",
    ariaLabel: "Live connection status",
  },
  buildUpdate: {
    title: "A new version of the console is available",
    body: "The server was updated. Reload to use it.",
    reload: "Reload",
    ariaLabel: "Console version status",
  },
  nav: {
    office: "Office",
    officeUnread: "Unread messages",
    replies: "Ask",
    tasks: "Task",
    // 傳承 (T-33) — between Task and Monitor. What it lists is what the last
    // round learned, which sits closest to the tasks that produced it.
    lore: "Lore",
    sharedDocs: "Collection",
    secrets: "Secret",
    monitor: "Monitor",
    // Title of the top-left OffiCraft wordmark (the home button).
    home: "Home",
  },
  // ── User guide (the embedded product docs) ──
  guide: {
    title: "User guide",
    loadError: "Failed to load the user guide. Please try again.",
    empty: "No guide pages yet",
  },
  // ── 傳承 / Lore ──
  // Sentences with numbers are assembled in i18n/compose.ts from the fragments
  // here; a function leaf is out of a theme pack's reach.
  lore: {
    title: "Lore",
    loadError: "Failed to load lore. Please try again.",
    // Another open theme pack overrides these four keys; do not delete or
    // rename them even when unused.
    empty: "No lore yet",
    groupPinned: "Pinned",
    entryIdCopied: "Copied",
    messageSent: "Sent",
    emptyFiltered: "No lore matches these filters",
    stateMenuLabel: "Change state",
    typeMenuLabel: "Change type",
    backToDirectory: "Lore directory",
    directoryIdLabel: "Entry ID",
    directoryIdOnly: "Search here by entry ID (e.g. L-212); to search titles, open a section first",
    dirNotFoundLead: "No entry ",
    dirNotFoundTail: "",
    highlightMissingLead: "",
    highlightMissingTail: " is not in the current results (tick Retired to list retired entries)",
    sectionMissing: "This section was not found",
    dirSectionGoneLead: "",
    dirSectionGoneTail: "'s section is gone (the member left or the manual was deleted)",
    highlightFailedLead: "Loading more entries failed before ",
    highlightFailedTail: " was found; scroll down to try again",
    statePinned: "Pinned",
    stateActive: "Active",
    stateRetired: "Retired",
    actionRetire: "Retire",
    actionActivate: "Activate",
    actionPin: "Pin",
    scopeUnknown: "Unknown scope",
    openManualLabel: "Open task manual",
    copyEntryIdLabel: "Copy entry id",
    authorLabel: "Author",
    messageAuthor: "Message the author",
    effectiveLabel: "Effective",
    retireReasonLabel: "Retired",
    scopeChangedMid: " now applies to ",
    scopeChangedTail: "",
    scopeMenuLabel: "Scope",
    scopeManualLead: "Task: ",
    scopeAgentLead: "Author: ",
    scopeEveryone: "Everyone",
    scopeTagDefault: "Default",
    scopeTagCurrent: "Current",
    cleanup: "Tidy up lore",
    cleanupAboutLead: "Moves the lore that has piled up into the documents members always read, and retires what is no longer needed. ",
    cleanupAboutTail: " asks for your approval before changing anything.",
    cleanupNoLore: "There is no lore yet, so there is nothing to tidy up",
    cleanupNoAssistant: "There is no assistant on the roster, so the lore cannot be tidied up",
    cleanupAction: "tidy up the lore",
    cleanupNextTail: " will first ask you which lore to cover, and will ask for your approval before changing anything.",
    cleanupUnchanged: "The lore has not changed since",
    stagedBarLabel: "Unsaved changes",
    stagedChangesTailOne: " unsaved change",
    stagedChangesTailMany: " unsaved changes",
    stagedDiscard: "Discard all",
    stagedSave: "Save changes",
    stagedRevertToLead: "Revert to “",
    stagedRevertToTail: "”",
    stagedSaving: "Saving…",
    stagedLeaveConfirm: "You have unsaved changes; leaving discards them. Leave anyway?",
    stagedLeaveBlocked: "Saving — you can leave once it is done",
    stagedFailedLead: "Did not go through: ",
    stagedReasonOpen: " (",
    stagedReasonClose: ")",
    stagedSavedRereadFailed: "Saved, but the section could not be reloaded. Please refresh the page.",
    clearFilters: "Clear filters",
    filterDialogTitle: "Filter lore",
    idSearchLabel: "ID or title",
    loreTypeInstructionConflict: "Instruction conflict",
    loreTypeInstructionSupplement: "Instruction supplement",
    loreTypeOwnerDecision: "Owner decision",
    loreTypeOwnerPreference: "Owner preference",
    loreTypeOther: "Other",
    filterTypeNoun: "Type",
    filterTypeAll: "All types",
    filterStateNoun: "State",
    filterStateAll: "All states",
    kindEveryone: "Everyone",
    kindStaff: "Staff members",
    kindOutsource: "Outsource members",
    kindManual: "Task manual",
    entryCountTailOne: " entry",
    entryCountTailMany: " entries",
    listedCountOne: "entry",
    listedCountMany: "entries",
    charsTail: " chars",
    everyoneReadByAll: " · read by every member",
    droppedTail: " not read",
    allFit: "All read",
    sectionLoadError: "This section failed to load. Collapse and reopen it to retry.",
    sectionEmpty: "Nothing to show in this section",
    droppedTag: "Not read",
    collapseEntry: "Collapse",
    expandEntry: "Expand",
    actionEdit: "Edit",
    editTitleLabel: "Title",
    editBodyLabel: "Body",
    editCancel: "Cancel",
    editSave: "Save",
    editSaving: "Saving…",
    editTitleBlank: "The title cannot be blank",
    editOverCap: "Over the character limit",
    loadingMore: "Loading…",
    actionFailed: "That action did not go through. Please try again.",
    forbidden: "You do not have permission to do that.",
  },
  sharedDocs: {
    loadFailed: "Could not load the collection. Please try again later.",
    empty: "No items yet",
    listedCountOne: "item",
    listedCountMany: "items",
    add: "Add",
    uploadFile: "Upload file",
    addLink: "Add link",
    linkUrlPlaceholder: "https://",
    linkNamePlaceholder: "Name (blank: taken from the URL)",
    copyIdLabel: "Copy the full file ID",
    idCopied: "Copied",
    delete: "Delete permanently",
    deleteConfirmLead: "Permanently delete \u201c",
    deleteConfirmTail: "\u201d? The file and every version are deleted. This cannot be undone.",
    cancel: "Cancel",
    actionFailed: "That did not work. Please try again later.",
    back: "Collection",
    notFound: "This file was not found",
    updatedLead: "Last modified: ",
    editContent: "Edit content",
    uploadVersion: "Upload new version",
    editUnavailable: "This kind of file cannot be edited on the web",
    editInfo: "Edit name and description",
    editLink: "Edit link",
    nameLabel: "Name",
    descriptionLabel: "Description",
    editHintLead: "Download it, edit it on your computer, then put it back with \u201c",
    editHintTail: "\u201d.",
    uploadVersionUnavailable: "To change a link's URL, use Edit link",
    createdByLabel: "Created by",
    updatedLabel: "Updated",
    kindMismatchImage: "This is an image, so the new version must be an image too",
    kindMismatchFile: "This is not an image, so it cannot become one. Upload the image as a new file instead.",
    versions: "Versions",
    download: "Download",
    tooLarge: "This text file is too large to show here.",
    tooLargeToEdit: "This file is too large to edit on the web",
    binary: "This file cannot be shown here.",
    fileLabel: "File",
    urlLabel: "URL",
    save: "Save",
    replaceTitle: "Upload new version",
    versionsNote: "The 3 most recent previous versions are kept. Restoring brings an old version back, and the current content is kept as a new entry.",
    versionsCurrentUrl: "Current URL",
    versionsEmpty: "No earlier versions",
    versionsLoading: "Loading…",
    versionsLoadError: "Could not load the versions. Please try again later.",
    rename: "Rename",
    editDescription: "Edit description",
    descriptionPlaceholder: "Add a description",
  },
  secrets: {
    loadFailed: "Could not load secrets. Please try again later.",
    empty: "No secrets yet",
    colNote: "Note",
    colUpdated: "Updated",
    colLastAccessed: "Accessed",
    copyIdLabel: "Copy secret ID",
    idCopied: "Copied",
    add: "Add",
    listedCountOne: "secret",
    listedCountMany: "secrets",
    createTitle: "Add secret",
    editTitle: "Edit secret",
    nameLabel: "Name",
    valueLabel: "Value",
    showValue: "Show value",
    hideValue: "Hide value",
    noteLabel: "Note",
    notePlaceholder: "What the AI should know when using it (optional)",
    valueKeepPlaceholder: "Leave blank to keep the current value",
    save: "Save",
    cancel: "Cancel",
    edit: "Edit",
    delete: "Delete",
    deleteConfirmLead: "Delete \u201c",
    deleteConfirmTail: "\u201d? This cannot be undone.",
    deleteConfirm: "Delete",
  },
  notifications: {
    dismiss: "Dismiss notification",
    title: "Turn on notifications",
    description: "This device will notify you about new messages and asks that need your decision.",
    enable: "Turn on notifications",
    enabled: "Notifications are on for this device",
    disable: "Turn off notifications",
    unsupported: "This browser does not support push notifications.",
    denied: "Notifications are blocked. Allow OffiCraft notifications in your browser settings.",
    failed: "Could not set up notifications. Please try again.",
    contactRequired: "Add a notification email from the Profile menu first.",
  },
  // ── Tasks page (M3 task cards) ──
  // ── Reminders: the alarm list above a chat, the task card's Reminders row ──
  reminders: {
    title: "Reminders",
    openLabel: "See this member's reminders",
    add: "Add a reminder",
    close: "Close reminders",
    empty: "No reminders yet",
    openTaskLabel: "See this task's reminders",
    bodyLabel: "Text",
    bodyPlaceholder: "What should the reminder say?",
    dateLabel: "Date",
    create: "Add",
    save: "Save",
    delete: "Delete",
    saveError: "This was not saved. Try again later.",
    pastError: "Choose a time that has not passed yet",
    edit: "Edit reminder",
    deleteConfirm: "Delete this reminder? It will not be sent, and this cannot be undone.",
    deleteError: "This was not deleted. Try again later.",
    leftLead: "in ",
    leftTail: "",
    leftDayOne: "day",
    leftDayMany: "days",
    leftHourOne: "hr",
    leftHourMany: "hr",
    leftMinute: "min",
    leftMinuteAfterHour: "min",
    leftSoon: "Due now",
    countLead: " · ",
    countTail: " in total",
  },
  tasks: {
    openTitle: "Open",
    closedTitle: "Closed",
    emptyNone: "No tasks yet",
    emptyFiltered: "No tasks match the current filters",
    listedCountOne: "task",
    listedCountMany: "tasks",
    loadError: "Failed to load tasks. Please try again.",
    loadingMore: "Loading…",
    filterIdLabel: "Task ID",
    clearFilters: "Clear filters",
    filterDialogTitle: "Filter tasks",
    filterExecutorAll: "Everyone",
    filterTypeAll: "All manuals",
    filterStatusAll: "All statuses",
    filterDueAll: "All",
    // Multi-select summary nouns — the "· N" form when 2+ are picked (T-be18).
    filterExecutorNoun: "Assignees",
    filterTypeNoun: "Manuals",
    filterStatusNoun: "Statuses",
    // The accessible name of the head row's 到期 single choice (radiogroup), not a multi-select noun.
    filterDueNoun: "Due",
    filterDueOverdue: "Overdue",
    filterDueSoon: "Due soon",
    // The chip's own word for the id axis — short, because the value sits right
    // next to it. The FIELD keeps the longer "Task ID" placeholder.
    // A non-404 failure: the question never got an answer, so "not found" would
    // be a lie.
    idUnreached: (id: string) =>
      `Could not confirm whether "${id}" exists right now. Please try again shortly.`,
    outsource: "Outsource",
    unassigned: "Unassigned",
    adhoc: "Ad-hoc",
    builtinTypeName: {
      roleDesign: "Create / edit role",
      taskManualDesign: "Create / edit task manual",
      remoteAccess: "Allow remote connections",
      diskCleanup: "Clean up disk space",
      loreCleanup: "Tidy up lore",
    },
    // Card-head label column (T-705e): equal-width labels, chip values. The
    // ☑ #<task id> badge sits on the badge row (v2) — no field label.
    assigneeLabel: "Assignee",
    creatorLabel: "Creator",
    keyLabel: "Key",
    // A pre-column task has no creator → render "—", not clickable.
    typeSettingsLink: "Open task manual settings",
    messageAssignee: "Message the assignee",
    messageCreator: "Message the creator",
    previousAssigneeLabel: "Previous",
    messagePreviousAssignee: "Message the predecessor",
    status: {
      not_started: "Not started",
      in_progress: "In progress",
      waiting_owner: "Awaiting my reply",
      waiting_external: "Waiting on external",
      ready_for_done: "Ready to close",
      done: "Done",
      terminated: "Dropped",
      duplicated: "Duplicate",
    } as Record<string, string>,
    // 轉派中 LOCK overlay badge (T-9ca5): orthogonal to status — a reassigned
    // task keeps its derived status and carries this until the new executor
    // claims it. `reassigning` is no longer a status value.
    lockReassigning: "Reassigning",
    priority: {
      high: "High",
      mid: "Mid",
      low: "Low",
      frozen: "Frozen",
    } as Record<string, string>,
    stepStatus: {
      pending: "To do",
      in_progress: "In progress",
      done: "Done",
      waiting_owner: "Awaiting my reply",
      // Same wording as task-level status.waiting_external.
      waiting_external: "Waiting on external",
      superseded: "Superseded",
    } as Record<string, string>,
    progressLabel: "Step",
    elapsedLabel: "Elapsed",
    stepWaitedLead: "Waited",
    stepWaitedTail: "before starting",
    stepWorkedLead: "Worked",
    stepWorkedTail: "",
    expandCard: "Expand workflow",
    collapseCard: "Collapse workflow",
    workflow: "Workflow",
    workflowDone: (done: number, total: number) => `${done}/${total} done`,
    descTitle: "Task description",
    parallel: (n: number) => `In parallel · ${n} items`,
    waitingAssign: "Awaiting assignment",
    planningByLead: "Waiting for",
    planningByTail: "to create steps",
    stepsLoading: "Loading…",
    stepsLoadError: "Couldn't load the workflow.",
    stepsRetry: "Retry",
    waitingLabel: "Waiting",
    // T-cc3e: the step's working note — where this step got to and what comes
    // next. Label only; the note itself is agent-written free text and renders
    // through <Markdown>, same as the waiting reason above.
    stepNoteLabel: "Note",
    // T-e5b1: the note is COLLAPSED by default (owner: the timeline got too
    // long). These two label the per-step disclosure. The word "note" stays in
    // the collapsed label on purpose — it is the only thing that tells a step
    // WITH a note apart from one without while both are closed.
    stepNoteExpand: "Show note",
    // T-66: the note text is fetched ON OPEN (owner rc-4c8065fb30a5). The card
    // carries only its size, so there is a real gap between the click and the
    // text — and the fetch can fail. Without these two the failed overlay is
    // blank, which reads as "this step's note is empty" — exactly what the
    // entry control already denied by being there at all.
    stepNoteLoading: "Loading note…",
    stepNoteFailed: "Could not load the note. Close and try again.",
    blockedByLabel: "Waiting on",
    // T-1d82: a dep row whose task cannot be resolved (deleted / bad id). Keeps
    // the raw id — it is the only handle left — but says plainly that there is
    // nothing to open, so the row is not mistaken for a broken link.
    blockedByMissingSuffix: "(task not found)",
    depJump: (taskNo: string) => `Open ${taskNo}`,
    openKeyLink: "Open link",
    messagePlaceholder: (name: string) => `Message ${name}…`,
    send: "Send",
    messageError: "Failed to send the message. Please try again.",
    metaTypeLabel: "Manual",
    statusMenuLabel: "Status actions",
    priorityLabel: "Priority",
    dueLabel: "Due",
    dueSoonHint: "Due soon",
    dueLeadLabel: "Due soon from",
    dueLeadWorkspaceLead: "Workspace ",
    dueLeadUnitLabel: "Due-soon unit",
    dueLeadBefore: "before",
    dueLeadDayOne: "day",
    dueLeadDayMany: "days",
    dueLeadHourOne: "hour",
    dueLeadHourMany: "hours",
    dueLeadMinuteOne: "minute",
    dueLeadMinuteMany: "minutes",
    dueLeadRangeError: "Due soon must be a whole number from 1 minute to 30 days; it was not changed.",
    overdueDaysLead: "Overdue",
    overdueDaysTailOne: "day",
    overdueDaysTailMany: "days",
    dueRemainingLead: "",
    dueRemainingTail: "left",
    dueEditLabel: "Set due date",
    dueUnset: "Not set",
    duePickerLabel: "Due date",
    dueTimeLabel: "Due time",
    dueTimeUnset: "No time",
    dueClearLabel: "Clear due date",
    dueTimeClearLabel: "Clear time",
    groupByLabel: "Group by",
    groupByDue: "Due state",
    groupByExecutor: "Assignee",
    groupByType: "Manual",
    groupByStatus: "Status",
    groupByPriority: "Priority",
    groupByNone: "None",
    displayOptions: "Display",
    displayOptionsChangedLead: "Display: changed to",
    laneExecutorLead: "Assignee: ",
    laneTypeLead: "Manual: ",
    laneStatusLead: "Status: ",
    lanePriorityLead: "Priority: ",
    laneOverdue: "Overdue",
    laneDueSoon: "Due soon",
    laneDueLater: "Due later",
    laneNoDue: "No due date",
    countOverdueLead: "",
    countOverdueTail: "overdue",
    countDueSoonLead: "",
    countDueSoonTail: "due soon",
    countOpenLead: "",
    countOpenTail: "open",
    countSep: " · ",
    // T-e5b1 (owner 2026-08-15): the in-place title / description editors were
    // removed from the task UI, and their whole label family went with them.
    // The capability is untouched — this is the screen's vocabulary, not the
    // capability's. (T-646a folded both tools into `update_task`.)
    descEmpty: "No description yet",
    // Click-to-copy task-no chip (owner 2026-07-19).
    copyTaskNoLabel: "Copy task number",
    taskNoCopied: "Copied",
    terminate: "Drop",
    terminateConfirmTitleLead: 'Drop "',
    terminateConfirmTitleTail: '"?',
    terminateConfirmBody: "This can't be undone.",
    terminateConfirm: "Drop",
    // Mark duplicate (T-02c9): the executor points at the original and closes it
    markDuplicate: "Mark duplicate",
    markDuplicateBodyLead: "Mark “",
    markDuplicateBodyTail:
      "” a duplicate of another task? It moves to Duplicate and cannot be resumed. Pick the original:",
    markDuplicatePick: "Select the original task",
    markDuplicateSearch: "Search by task number or title",
    markDuplicateNoMatch: "No task matches",
    markDuplicateConfirm: "Mark duplicate",
    duplicateOfLabel: "Duplicate of",
    duplicateJump: "Jump to the original",
    actionError: "The action failed. Please try again.",
    // ── ready_for_done: the window nobody could see (T-192) ──────────────────
    // A finished plan lands in ready_for_done and STAYS there until somebody
    // closes it — the server has no timer and chases nobody. The card used to
    // render that as just another status word, so a task parked waiting for a
    // human read exactly like a task being worked on. This line is what says
    // "the work is done, the close has not happened".
    //
    // 🔴 IT SAYS THE STATE AND NOTHING ELSE. This line was sent back twice for
    // describing an operation that does not exist, or for handing the way out
    // to the one principal the server refuses. The owner read the surviving
    // draft on 2026-09-14 and ruled it out for a third reason: the clauses that
    // fixed those defects were explaining how the permission split works —
    // developer-facing justification on a user's card. So the line now carries
    // two facts and no mechanism: every step is done, and the assignee is who
    // it is waiting on. Nothing about who may call the ordinary close, nothing
    // about whether a button is on this screen, no pointer to Mark complete.
    //
    // THE ONE SURVIVING CONSTRAINT is that the waited-for party is the task's
    // ASSIGNEE, in the card's own word. `callerMayMarkTaskDone` is literally
    // `t.ExecutorID != "" && currentActor(r) == t.ExecutorID` — no admin
    // exemption, the owner included — so "waiting for its assignee" is true and
    // any phrasing that hands the wrap-up to "you" would be false. The word this
    // UI already uses for that person is the one on the card's own field row
    // (`assigneeLabel`), so the line uses it rather than minting a second noun
    // for the same human. (The zh side had exactly that bug: it invented
    // 「執行者」, which appeared in no other user-visible string, while the card
    // printed 「負責人」 for the same person two rows below.)
    //
    // DROPPING THE BUTTON SENTENCE DID NOT ADD A BUTTON. The out-of-scope 結案
    // control is still absent and nothing in the frontend product code calls
    // `api.markTaskDone` (the port method survives only so a reverse guard can
    // spy on it). That fact is now held by the DOM assertions in
    // TaskCard.force-done.test.tsx alone, instead of being restated in prose.
    readyForDoneHint:
      "Every step is done — this task is waiting for its assignee to wrap it up.",
    // ── force close (T-192) ─────────────────────────────────────────────────
    // The way out for a task whose executor is never coming back. Owner and
    // admin assistant only — the server's route floor is the real gate; this
    // menu item only stops offering a button that could not work.
    forceDone: "Mark complete",
    // The owner's ruling rc-bdfd2fc07305 replaced the long consequence list
    // (worker dismissal, record freeze, expired reply cards, a downstream that
    // may mint a new worker) with one sentence: irreversible, then the question.
    forceDoneConfirmBody:
      "Marking complete cannot be undone. Mark this task complete anyway?",
    // Optional since the owner's ruling rc-a92a6252c3bd. The label says so, so
    // that leaving it empty is a visible choice rather than a stuck form.
    forceDoneReasonLabel: "Reason (optional)",
    forceDoneReasonPlaceholder: "Why is this being marked complete?",
    forceDoneConfirm: "Mark complete",
    // How a forced close reads back afterwards. A task closed by force always
    // says so; the reason may be absent, and absent is shown as absent.
    forcedDoneLabel: "Marked complete",
    messageForcedDoneBy: "Message who marked it complete",
    // Shown when a close is refused: the card says which status the task is
    // ACTUALLY in, because "the action failed" alone does not tell the owner
    // whether to retry, expand the card, or do nothing.
    //
    // 🔴 NAMING A STATUS IS NOT THE SAME AS ANSWERING THE REFUSAL, and this
    // cell was sent back once for the difference. `HandleForceTaskDone` refuses
    // in exactly three ways: 422 (decode / unknown field), 404, and 409 (the
    // task is ALREADY terminal). 409's necessary-and-sufficient condition is
    // "this task has already ended" — so on that path the line below contradicts
    // itself end to end ("was not closed … status is now: Done"), and 409 is the
    // only refusal this screen can actually produce. Each code answers its own
    // reason now:
    closeStateError: "The task was not closed. Its status is now: ",
    // 409: it HAS ended, so "was not closed" is the wrong sentence — the useful
    // one is "there is nothing left to close". The status sits in the middle
    // because the three terminal states imply different next moves.
    closeAlreadyClosedLead: "This task has already ended (",
    closeAlreadyClosedTail: "), so there is nothing left to close.",
    // 404: the task is gone; its status cannot be read, so this one names none.
    closeGoneError: "This task no longer exists — it may have been deleted.",
    // 422: only when the page and the server versions disagree; retrying in place
    // cannot help, reloading the page to pick up the new version can.
    closeBadRequestError:
      "The task could not be closed and was not changed. The page and the server may be on different versions — reload the page and try again; if it still fails, please report it.",
    // Reassign: hand the task to another staff member, or to an outsource
    // worker the server mints (the same model / effort / machine knobs the task
    // type's assignee carries). The task enters Reassigning; the successor takes
    // over with claim_task, and until then the predecessor keeps writing.
    reassign: "Reassign…",
    reassignTitleLabel: "Reassign",
    reassignBody:
      "The task moves to Reassigning and both sides are notified to hand over.",
    reassignToMember: "To a member",
    reassignToOutsource: "To outsource",
    reassignPickMember: "Pick who takes it over",
    reassignPickMachine: "Pick a machine to run it on",
    reassignNoMembers: "No member is available to take this over",
    reassignNote: "Handover note (optional)",
    reassignNotePlaceholder: "Anything the new executor should know…",
    reassignConfirm: "Reassign",
    reassignError: "The reassign failed. Please try again.",
    needsApproval: "Needs your approval",
    replyAnsweredTag: "Answered",
    replyWaitingTag: "Awaiting my reply",
    replySnoozedTag: "Snoozed",
    expandReply: "Expand reply card",
    collapseReply: "Collapse reply card",
    // Artifact set (T-3dc5): the deliverables (file/image/link) pinned onto a
    // task card. The expanded card has an 「Artifacts」 row with the count;
    // clicking opens a popover with ONE gallery-style list, grouped
    // file → image → link. 0 ⇒ the row is hidden.
    artifacts: {
      label: "Artifacts",
      count: (n: number) => `${n}`,
      open: "View artifacts",
      panelTitle: "Artifacts",
      imageName: "Image",
      empty: "No artifacts yet",
      close: "Close artifacts",
      remove: "Remove artifact",
      removeConfirm:
        "Remove this artifact from the task card? The current file is kept, but all of its earlier versions are deleted for good, files included.",
      loading: "Loading artifacts…",
      loadFailed: "Could not load artifacts — close and reopen to retry",
      downloadHint: "Download",
      openLinkHint: "Open link",
      versionsCountTail: "versions",
      versionsTitle: "Artifact versions",
      versionsClose: "Close versions",
      versionsPaneLabel: "View",
      versionsPaneContent: "Content",
      versionsPaneDiff: "Diff",
      versionsCurrent: "Current version",
      versionsVersionLabel: "Version",
      versionsByLabel: "by",
      versionsEmpty: "No earlier versions",
      versionsLoading: "Loading…",
      versionsLoadError: "The version history could not be read",
      versionsContentError: "This version's content could not be read",
      versionsContentGone: "This version has no content",
      versionsUnnamed: "Untitled",
      versionsUnpinned: "This artifact is no longer on the task",
      versionsOpaqueLead: "Not a text file (",
      versionsOpaqueTail: ") — look at the two versions one at a time instead.",
    },
  },
  // ── Filter row (T-118) ──
  // The whole `filterPanel` group is GONE, and it is not a tidy-up: owner
  // 2026-09-06 (c-c3d681fe05da) removed every control that carried a word.
  // Filter / Cancel / Apply filters went with the funnel and its two buttons;
  // "N results" / "Filtered by:" / "Clear all" / "Remove filter" went with the
  // summary strip. The row that replaced them is fields and nothing else, so it
  // has no copy of its own — the field labels live under `tasks.*` / `replies.*`
  // because each page words its own.
  replies: {
    // The list labels. tabSnoozed is the same word as the snooze action.
    tabsLabel: "Reply cards",
    tabWaiting: "Awaiting my reply",
    tabExternal: "Awaiting external reply",
    tabSnoozed: "Snoozed",
    tabAnswered: "Answered",
    tabWaitingShort: "Waiting",
    tabExternalShort: "External",
    tabSnoozedShort: "Snoozed",
    tabAnsweredShort: "Answered",
    tabAnsweredHint: "last 24h",
    listedCountOne: "card",
    listedCountMany: "cards",
    empty: "✓ No pending asks",
    emptyFiltered: "No asks match the current filter",
    emptyExternal: "No reply cards are waiting for someone outside",
    emptySnoozed: "No snoozed reply cards",
    emptyAnswered: "No reply cards answered in the last 24 hours",
    // The 開卡人 axis (T-118). Wording mirrors the 任務頁 executor dropdown:
    // "all <noun>" when NOTHING is ticked, that one name for a single tick,
    // "<noun> · N" for any other set. ⚠️ A FULL set no longer says "all <noun>"
    // (owner 2026-09-06 rc-33dfe1ff14cb 「完全沒勾跟有勾的情況本來就是不同的」) —
    // an empty set is a standing no-constraint that covers whoever turns up
    // later, a full set is only a snapshot of the names that existed at ticking
    // time. The earlier wording here said "for a partial pick", which is the
    // overturned rule; zh.ts carried the correction and en.ts did not.
    filterOpenerNoun: "Opener",
    filterOpenerAll: "All openers",
    filterAnswererNoun: "Answered by",
    filterAnswererAll: "Anyone",
    filterAnswererMe: "Me",
    filterAnswererExternal: "External",
    filterIdLabel: "Reply-card id",
    clearFilters: "Clear filters",
    filterDialogTitle: "Filter reply cards",
    // ── Filter panel (T-93 round 2) ──
    // 🔴 Three outcomes, three sentences — never merged. Round 1 had one, so
    // "this card does not exist" and "this card was simply never loaded" read
    // identically; that collapse is the defect this ticket removes.
    lookupLoading: "Looking up…",
    // ⚠️ This one must NOT say "not found": without an answer from the server
    // we have no standing to say whether the id exists.
    lookupFailed:
      "Could not confirm whether this id exists right now. Please try again.",
    loadError: "Failed to load your asks. Please try again.",
    waitedLabel: "Waiting",
    // The full duration in the desktop pill's tooltip and accessible name:
    // "Waiting 23 hours 59 minutes".
    waitedDayOne: "day",
    waitedDayMany: "days",
    waitedHourOne: "hour",
    waitedHourMany: "hours",
    waitedMinuteOne: "minute",
    waitedMinuteMany: "minutes",
    // Opened/answered stamps are always absolute with the date (e.g. 7/13
    // 09:05) — no relative time, no "Today" special case.
    openedAtLabel: "Opened",
    handledAtLabel: "Handled at",
    // Void (terminal; not an answer; no undo) — the button opens a double-confirm.
    // A card its own author voided shows here too and carries no presser field, so
    // the note does not say who did it.
    expire: "Void",
    expireConfirmTitleLead: 'Void "',
    expireConfirmTitleTail: '"?',
    expireError: "Voiding failed. Please try again.",
    expiredTag: "Voided",
    expiredNote: "Voided without an answer; the member will ask again if it still matters",
    secretInputLabel: "What to hand to the member",
    secretPlaceholder: "Paste the secret",
    secretSend: "Send secret",
    secretProvideError: "Sending failed. What you entered is still in the box; please send it again.",
    secretProvidedTag: "Provided",
    secretRetrievedTag: "Retrieved",
    // The secret was not retrieved in time; nobody voided the card.
    secretLapsedTag: "Expired",
    secretExpiredTag: "No longer valid",
    secretExpiredNote: "There is nothing to retrieve; the member opens a new card if it is still needed",
    aiPick: "AI pick",
    // The line above the options: what KIND of card this is and, more
    // importantly, what a click DOES. A single-select click answers the card on
    // the spot, and a reply card is one-shot — "I tapped it to see" cannot be
    // undone. The tick box / radio says single-or-several; this says consequence.
    selectedCountLead: "Selected",
    selectedCountTailOne: "option",
    selectedCountTailMany: "options",
    selectAll: "Select all",
    clearSelection: "Clear",
    yourPick: "Your choice",
    jumpToChat: "View in chat",
    inputPlaceholder: "Another reply or details…",
    answerError: "Reply failed. Please try again.",
    answerStale:
      "This card can no longer be answered — its task has closed, or the card was already handled. If it is still listed, close it with “Void” on the card.",
    viewOptions: "View original options",
    collapseOptions: "Collapse options",
    currentTag: "current",
    redecide: "Change my decision",
    redecidePlaceholder: "Or type a new reply…",
    quoteLabel: "Quoted",
    quoteCancel: "Remove the quote",
    copyIdLabel: "Copy the full reply card ID",
    idCopied: "Copied",
    copyWholeCard: "Copy the whole card",
    taskDueAtLead: "Due",
    taskDueAtTail: "",
    taskLabel: "Task",
    openerLabel: "Asked by",
    messageOpener: "Message the asker",
    openTask: "View task",
    expandCard: "Expand this ask",
    collapseCard: "Collapse this ask",
    sortLabel: "Sort by",
    sortCreatedDesc: "Opened (newest first)",
    sortCreatedAsc: "Opened (oldest first)",
    sortPriority: "Task priority (high to low)",
    sortDue: "Task due date (soonest first)",
    filterPriorityNoun: "Task priority",
    filterPriorityAll: "All task priorities",
    filterPriorityNoTask: "No task",
    filterDueNoun: "Task due",
    filterDueAll: "Any task due date",
    snooze: "Snooze",
    snoozeInLead: "In",
    snoozeHourOne: "hour",
    snoozeHourMany: "hours",
    snoozeDayOne: "day",
    snoozeDayMany: "days",
    snoozeBackLead: "Back",
    snoozeBackTail: "",
    snoozeApply: "Snooze",
    snoozeAmountLabel: "How long",
    snoozeUnitLabel: "Unit",
    snoozeInvalid: "Enter a whole number, 1 or more",
    snoozeTooFar: "90 days at most",
    snoozeError: "Couldn't snooze. Please try again.",
    snoozeStale: "This card was already answered or voided, so it can't be snoozed.",
    unsnooze: "Bring back now",
    unsnoozeError: "Couldn't bring it back. Please try again.",
    unsnoozeStale: "This card was already answered or voided, so there is nothing to bring back.",
    // External reply cards: someone outside OffiCraft answers through a link.
    makeExternal: "Turn into an external reply card",
    makeExternalApply: "Confirm",
    makeExternalError: "Couldn't turn this into an external reply card. Please try again.",
    makeExternalNeedsAddress:
      "This station has no address other people can open yet. Open the console on its public https address, then try again.",
    externalWaitingForLabel: "Waiting for (external)",
    externalWaitingForPlaceholder: "Name",
    externalAllowAttachments: "Allow external attachments",
    externalWaitingForEdit: "Edit whom the card waits for",
    externalSettingsError: "Saving failed. Please try again.",
    externalLink: "Link of the external reply card",
    externalLinkHint: "Anyone with this link can answer, without signing in.",
    externalLinkHintSettled: "Anyone with this link can view this card, without signing in.",
    turnBack: "Turn back into an ordinary reply card",
    turnBackTitleLead: 'Turn "',
    turnBackTitleTail: '" back into an ordinary reply card?',
    turnBackBody: "The external link and its attachments stop working at once.",
    turnBackError: "Couldn't turn this back into an ordinary reply card. Please try again.",
    revokeLink: "Disable the link",
    revokeLinkTitleLead: 'Disable the link of "',
    revokeLinkTitleTail: '"?',
    revokeLinkBody: "The other person can no longer open the link. This cannot be undone.",
    revokeLinkError: "The link still works. Please try disabling it again.",
    externalCardName: "External reply card",
    externalToConfirm: "Awaiting my review",
    externalAnswerTag: "External reply",
    externalAnswerChanged: "The external reply has just changed. Please check it again.",
    confirmExternal: "Approve",
    overrideExternal: "Decide differently",
    additionPlaceholder: "Add a note (optional)…",
    additionTag: "Your note",
    confirmExternalError: "Sending failed. Please try again.",
    secretRevealError: "Couldn't show the value. Please try again.",
    externalStale: "This card has just changed. Check what it says now.",
  },
  // The page someone outside opens from a link. The reader has no account and
  // does not know OffiCraft's own words.
  ask: {
    pageTitle: "Answer a question",
    greeting: "Could you answer a question?",
    thanks: "Thank you for your answer!",
    attachments: "Attachments",
    yourAnswer: "Your answer",
    statusOpen: "Awaiting your reply",
    statusReview: "Under review",
    statusChanged: "Updated, under review",
    statusHandled: "Handled",
    statusTaken: "Answered by the owner",
    statusReplaced: "The owner decided differently",
    takenGreeting: "This question already has an answer. Thank you!",
    tooLongLead: "At most",
    tooLongTail: "characters",
    sendError: "Sending failed. What you entered is still here; please send it again.",
    sending: "Sending… Please keep this page open.",
    attachmentsOffError:
      "This question no longer accepts attachments, so yours were not sent. Everything else you entered is still here; please send it again.",
    attachmentsRefusedError:
      "Your attachments couldn't be sent: a file may be empty, its name too long, or all of them together too large. Remove or replace some, then send again.",
    loading: "Loading…",
    closedTitle: "This link no longer works",
    closedNote: "If a reply is still needed, contact the person who sent you the link.",
    throttledTitle: "Opened too often",
    throttledNote: "Please wait a minute and try again.",
    failedTitle: "This page can't load right now",
    failedNote: "Check your connection and try again.",
    retry: "Try again",
    takenNote: "Your reply was not sent, because someone replied before you did.",
    changedNote: "Your reply was not sent, because someone changed this answer in the meantime.",
    settledNote: "Your reply was not sent, because this question has already been handled.",
    notSentNote: "Your reply was not sent.",
    leftOutNote:
      "Your secret was sent, but what you entered in the text box was not. Sending it will replace the secret.",
    unsentWordsLabel: "What you entered:",
    footerLink: "Craft your own AI office",
  },
  office: {
    membersTitle: "Office members",
    // Top 正職/外包 text tabs (T-66a8): staffTitle doubles as the tab label.
    staffTitle: "Staff",
    // The small count line under each tab: Staff "N people".
    staffSub: (n: number) => `${n} ${n === 1 ? "person" : "people"}`,
    // The recruit button pinned at the sidebar bottom (routes by active tab).
    recruit: "Recruit a member",
    // T-3451: roster row / chat header current-task empty state (no open task).
    noCurrentTask: "No active task",
    role: {
      assistant: "Assistant",
    },
    // Accessible labels for the presence dot — one per lifecycle visual state.
    presence: {
      offline: "Offline",
      waking: "Waking",
      "online-awake": "Online",
      stopping: "Stopping",
      stopped: "Stopped",
    },
    viewProfile: "Member details",
    backToMembers: "Back to members",
    groups: {
      ungrouped: "Ungrouped",
      loadError: "Couldn't load the groups. Your next change will try again.",
      saveError: "Couldn't save the groups. Please try again.",
      countSep: " · ",
      newGroup: "New group",
      newGroupName: "Group name",
      create: "Create",
      cancel: "Cancel",
      nameBlank: "Enter a group name",
      nameTooLong: "Group names are at most 40 characters",
      nameTaken: "This tab already has a group with that name",
      rename: "Rename",
      delete: "Delete group",
      deleteConfirmLead: "Delete “",
      deleteConfirmTail: "”? Its members go back to Ungrouped.",
      deleteConfirm: "Delete",
      autoJoin: "Auto-join",
      autoJoinOpen: "Auto-join…",
      autoJoinHint: "Outsource members on the ticked task manuals join this group automatically.",
      done: "Done",
      autoJoinNone: "No task manuals",
      currentlyInLead: "Now in “",
      currentlyInTail: "”",
      moveTo: "Move to group",
      dropHere: "Drag members here",
      moveToNew: "New group…",
      bringInTitleLead: "Move the current “",
      bringInTitleMid: "” outsource members into “",
      bringInTitleTail: "”?",
      bringInMoveTicked: "Move the ticked ones",
      bringInDecline: "Apply to new outsource members only",
      roleDescription: "draggable chat",
      groupRoleDescription: "draggable group",
      optionsLead: "Group options: ",
      collapseAll: "Collapse all",
      expandAll: "Expand all",
      instructions:
        "With a mouse, press a row or a group heading and move to drag it; on a touch screen, hold it for about a quarter of a second until it lifts, then drag. Members go into another group or Ungrouped, group headings reorder groups. Keyboard: press Space to pick up, move with the up and down arrow keys, press Space again to drop, or Escape to cancel. The menu key or Shift+F10 opens options.",
      pickedUpLead: "Picked up ",
      pickedUpTail: ".",
      overGroupMid: " will move to “",
      overGroupTail: "”.",
      droppedGroupMid: " moved to “",
      droppedGroupTail: "”.",
      overPositionMid: " will move to group position ",
      overPositionTail: ".",
      droppedPositionMid: " moved to group position ",
      droppedPositionTail: ".",
      cancelledLead: "Drag cancelled. ",
      cancelledTail: " is back in place.",
    },
    loadError: "Failed to load office members. Please try again.",
    chatUnavailableTitle: "This conversation partner is no longer listed",
    chatUnavailableSub:
      "This member is no longer in the office; the history below is read-only.",
    outsource: {
      title: "Outsource",
      // The tab's count line: Outsource "N people" + a "· cap M" suffix
      // (omitted when settings are not loaded).
      workerSub: (n: number) => `${n} ${n === 1 ? "person" : "people"}`,
      capSuffix: (cap: string) => ` · cap ${cap}`,
      paused: "Assignment paused",
      capTitle: "Outsource cap",
      capMaxLabel: "Max hires",
      capUnlimited: "Unlimited",
      capDecrease: "Decrease",
      capIncrease: "Increase",
      capSave: "Done",
      capError: "Didn't save. Please try again.",
      loadError: "Failed to load outsource members. Please try again.",
      viewDetail: "Outsource details",
      openTask: "Open task details",
      // The ONE home for the "released" sentence — read by BOTH entries (chat
      // and the detail panel). Deliberately entry-neutral; see zh.ts.
      releasedTitle: "Outsource · released",
      releasedSub:
        "This outsource member was released when its task closed; what you see here is a read-only record.",
    },
  },
  activity: {
    state: {
      busy: "Working",
      waiting: "Waiting",
      idle: "Idle",
    },
    mainBusy: "Main agent working",
    elapsedLead: "for",
    elapsedSeconds: "sec",
    elapsedMinutes: "min",
    subagentsAlsoLead: ", plus",
    subagentsAlsoTailOne: "sub-agent working",
    subagentsAlsoTailMany: "sub-agents working",
    waitsLead: ", waiting on",
    waitsOnlyLead: "Waiting on",
    waitsTailOne: "background check or schedule",
    waitsTailMany: "background checks or schedules",
    unknownHint: "Status unknown",
    dialogTitleSep: " · ",
    currentState: "Current status",
    openLabelSep: ", ",
    openLabel: "see runtime details",
    close: "Close",
    mainAgent: "Main agent",
    nextLead: "next",
    recurring: "repeats",
    waitKind: {
      schedule: "schedule",
    },
  },
  workerDetail: {
    back: "Back",
    codename: "Codename",
    model: "Model",
    effort: "Effort",
    // T-7526: the 狀態 cell and its statusOf lookup are retired — see zh.ts.
    // ── T-f190: fields aligned with the member detail panel ───────────────
    machine: "Machine",
    claudeAccount: "Claude Account",
    runtime: "Runtime",
    context: "Memory used",
    estimatedCost: "est. $",
    // T-7526: the four presence words retired with the 狀態 cell — see zh.ts.
    // ── T-32e1/T-f190 lifecycle ops (aligned with the member detail panel) ──
    refocusSubmittedNote: "Refocus sent · member tidying up its memory…",
    // ⚠️ No `restart` leaf: the wake word is the member panel's
    // `lifecycle.action.spawn` on both panels — see zh.ts.
    stop: "Stop",
    stopping: "Stopping…",
    modelSave: "Save",
    modelCancel: "Cancel",
    modelError: "Save failed, please retry",
    relocateTitle: "Choose a machine to move to",
    relocateConfirm: "Move to this machine",
    noOnlineMachine: "No online machine",
    lastOp: "Last operation",
    lastOpStart: "Wake",
    lastOpStop: "Stop",
    lastOpOk: "OK",
    lastOpFail: "Failed",
    lastOpLogLabel: "View log",
    terminal: "Terminal · TMUX",
    copyCommand: "Copy command",
    copied: "Copied",
    terminalHint:
      "Paste this in your own terminal to attach to this outsource member's session.",
    terminalUnavailable:
      "This server version does not support the attach command — please update the server.",
    // Initial-prompt preview (boot-context): a worker never stores its verbatim
    // dispatch-time persona, so the server re-runs the same assembly — the hint
    // and note both flag that it is today's version. Since T-4595 that assembly
    // is the STAFF boot context minus the whole persona — the role definition
    // (Duty) and its insight (a worker has no role, so it has neither);
    // it contains neither the task nor the manual, so the old
    // "re-assembled from the current task and manual" wording was simply false.
    initialPromptHint: "current version preview",
    initialPromptNote:
      "A preview built from the current settings — it may differ from what was sent at dispatch time.",
  },
  lifecycle: {
    action: {
      // "Spawn" → "Wake" (owner acceptance): the action wakes an existing
      // member, it does not create a new one.
      spawn: "Wake",
      stop: "Stop",
      // The middle rung of the owner's escalation (2026-08-21, 停止 → 加速停止
      // → 強制停止): put the close-out already under way on a clock and tell
      // the member the instant. Not a kill, so no confirm.
      // 🔴 owner 2026-08-22: these three words are ONE button's label at three
      // stages, not three buttons side by side (「同一個按鈕 升級的概念」). Same
      // keys, same words — what changed is that one slot now carries them all.
      "accelerated-stop": "Accelerated stop",
      "force-stop": "Force stop",
    },
    // The one ladder slot has exactly two unpressable presentations, and both
    // say why.
    reason: {
      alreadyStopping: "Already winding down — Accelerated stop will be available shortly.",
      justAppeared: "Please wait a moment before pressing again.",
    },
    message: {
      windDown: "Winding down…",
      dump: "Compacting context (dump)…",
      resumeReport: "Resume report · what's next and what's in hand",
      degraded: "Degraded · circuit breaker tripped",
    },
    // Follows the machine name: "host-m1 signed out of Claude".
    loginWarning: {
      claude: "signed out of Claude",
      codex: "signed out of Codex",
    },
    modelCallWarning: {
      runtime: {
        claude: "Claude",
        codex: "Codex",
      },
      auth: "sign-in expired",
      otherLead: "model call failed (",
      otherTail: ")",
      rateLimit: "usage limit reached",
      resetsLead: "resets",
      resetsTail: "",
      resetsToday: "today",
      resetsTomorrow: "tomorrow",
      server: "server error",
    },
    // "To sign in: Monitor → Machines, click the version in the Claude column → Sign in";
    // the names in between come from the monitor's own leaves.
    signInHint: {
      lead: "To sign in: ",
      pageTail: " → ",
      sectionTail: ", click the version in the ",
      columnTail: " column → ",
      tail: "",
    },
  },
  login: {
    passwordPlaceholder: "Password",
    submit: "Sign in",
    submitting: "Signing in…",
    error: "Incorrect password, try again",
    // Named BOTH fields on purpose. The server answers one indistinguishable
    // 401 for a wrong password and a wrong code, because saying which failed
    // would confirm a correct password to someone who guessed only that half.
    // So the wall cannot know either — and must not pretend it does.
    errorWithCode: "Incorrect password or code, try again",
    codePlaceholder: "6-digit code",
    codeHint: "From your authenticator app",
    // 429 + Retry-After: the pool of concurrent verifications is full — not a
    // wrong password, and not an attempt count; that counter no longer exists.
    //
    // LEAD/TAIL static leaves, assembled by i18n/compose.ts — NOT an
    // interpolation function in the dictionary. theming-and-i18n.md forbids the
    // latter, and the reason is invisible rather than cosmetic: the message-key
    // whitelist admits STRING leaves only, so every word inside a template
    // function is unreachable by a theme's wording overlay AND absent from the
    // generated key list, which leaves the drift gate green while the sentence
    // is silently un-overridable.
    throttledLead: "Too many logins in flight. Try again in",
    throttledTail: "s.",
    // Shown when a refused sign-in turns out to be a MISSING code rather than a
    // wrong password — i.e. this wall was out of date and has just grown its
    // code field. It must explain why the field appeared, or the owner reads it
    // as the password having been wrong.
    codeNowRequired:
      "This server now asks for a code as well. Enter the one in your authenticator app.",
    loginLinkInvalid:
      "This login link no longer works (already used, more than 10 minutes old, or not enabled on this station). Sign in with the password, or ask for a new link.",
    passkeySubmit: "Sign in with a passkey",
    passkeyWaiting: "Waiting for the passkey…",
    passkeyCancelled: "Passkey sign-in was cancelled. Try again, or use the password.",
    passkeyFailed: "Passkey sign-in failed. Try again, or use the password.",
    passkeyUnsupported: "This browser version does not support passkey sign-in; please update the browser",
    passkeyNoToJSON: "This browser or extension can't use passkeys. Update it and try again, or sign in with the password.",
    passkeyIpHintLead: "To use a passkey, open",
    passkeyIpHintTail: "instead",
  },
  firstRun: {
    // The first step runs before a language is chosen, so these three read the
    // same in both locales: one bilingual heading and each language in itself.
    chooseLanguage: "選擇語言 · Choose your language",
    languageZh: "繁體中文",
    languageEn: "English",
    changeLanguage: "Use another language",
    intro: "First time here — pick the password you will sign in with.",
    claimPlaceholder: "Claim code",
    passwordPlaceholder: "New password (at least 8 characters)",
    confirmPlaceholder: "Repeat the new password",
    submit: "Get started",
    submitting: "Setting up…",
    errorClaim: "That claim code doesn't match — check it again",
    errorTooShort: "The password needs at least 8 characters",
    errorMismatch: "The two passwords don't match",
    errorTaken: "A password is already set — use it to sign in, or to join this browser when the station asks",
    gotoLogin: "Go to sign in",
  },
  // T-ba62 first-run automation result banner. Shown ONLY when something did
  // not succeed: on success a live assistant in the cockpit IS the signal, and
  // on failure this is the only place the owner can read WHY.
  onboarding: {
    titleFailed: "Automatic setup did not finish",
    intro:
      "After you set your password the server installs this machine and wakes your assistant automatically. One step did not pass:",
    stepInstallWarden: "Install this machine",
    stepWakeAssistant: "Wake the assistant",
    // Failure reasons (T-0648), keyed by the server's `code` — see zh.ts for
    // WHY these live here instead of being shipped as the server's `reason`,
    // and for why only the codes whose sentence is entirely fixed text are
    // listed (the four that embed a Go error string keep the server's own
    // wording, which IS the diagnosis).
    reasons: {
      install_failed:
        "This machine could not be installed, so the assistant was not woken. The details below are the installer's full output.",
      roster_missing:
        "The initial setup did not finish. Restart the server and try again.",
      assistant_missing:
        "The initial setup did not finish. Restart the server and try again.",
      interrupted:
        "Automatic setup was interrupted partway through (the server restarted while it was running), so it never finished. Install this machine yourself from Monitor › Machines › Install, then bring the assistant online.",
      faulted:
        "Automatic setup stopped with an internal error. The server log has the details.",
    },
    detailShow: "Show details",
    detailHide: "Hide details",
    dismiss: "Don't show again",
  },
  // ── Undelivered-dispatch notice (T-7fa1) ─────────────────────────────────
  // 🔴 The copy's scope must equal the BOOL's scope (review r1 BLOCKER-1). The
  // first version named a cause the server never reports; see zh.ts for the full
  // reasoning and the two server probes that disproved it.
  dispatchAlert: {
    wakeTitle: "No wake command went out this time",
    wakeBody:
      "This wake was not sent; the system will keep retrying in the background.",
    wakeStep1:
      "The target machine may not be connected — check whether it is online under Monitor.",
    wakeStep2:
      "Or an earlier wake may still be retrying — check this member's Last operation.",
    relocateTitle: "No move command went out this time",
    relocateBody:
      "The new machine is pinned, but nothing was dispatched on this attempt — the machine that had to take the command is not connected. The server keeps retrying in the background.",
    relocateStep1:
      "Check under Monitor which machines are offline — this command could not go out because the one that had to take it is not connected.",
    relocateStep2:
      "Once that machine connects, the background retry sends this move out — no need to press again, the new machine is already saved.",
  },
  // ── Theme IDENTITY names (T-081b §6) ─────────────────────────────────────
  // Every leaf in this subtree is some theme's own `name`: the row in the theme
  // picker, the `name` written into the file when a theme is exported, the
  // default name a newly created theme gets. A theme bundle's wording overlay
  // must NOT be able to touch them — while it could, importing a 「精靈村」 pack
  // renamed the BUILT-IN theme to 「精靈村」 too and the owner lost the way back
  // (owner report 2026-07-27).
  //
  // So the whitelist generator (scripts/gen-message-keys.mjs) skips this whole
  // subtree — a STRUCTURAL rule, not a second hand-kept key list: add another
  // built-in theme later, put its name here, and it is non-overridable for free.
  //
  // ⚠️ The place name is NOT here: the nav tab's 「辦公室」 is nav.office and
  // stays overridable — a theme pack may rename the PLACE, never a THEME.
  themeIdentity: {
    office: "Office · Dark (no background)",
    officeLight: "Office · Light (no background)",
    officeShort: "Dark",
    officeLightShort: "Light",
    deskDay: "Office · Morning light",
    deskDayShort: "Morning light",
    deskDusk: "Office · Dusk",
    deskDuskShort: "Dusk",
    deskNight: "Office · Night lamp",
    deskNightShort: "Night lamp",
    illustratedMorning: "OffiCraft Illustrated · Morning",
    illustratedMorningShort: "Morning",
    illustratedNoon: "OffiCraft Illustrated · Noon",
    illustratedNoonShort: "Noon",
    illustratedDusk: "OffiCraft Illustrated · Afternoon",
    illustratedDuskShort: "Afternoon",
    illustratedNight: "OffiCraft Illustrated · Night",
    illustratedNightShort: "Night",
    newTheme: "New theme",
  },
  // ── The 內建 / 自訂 labels ─────────────────────────────────────────────────
  // Not any theme's name: the labels the Settings › Theme list groups rows
  // under. ONE semantic source, shared by every surface that says 內建 / 自訂.
  //
  // Rounds 3–4 held them non-overridable so a pack could not swap 內建 and 自訂.
  // Round 8 gave them back — owner: 「這是大家自己用的,自己要怎麼搞我們不用特別管,
  // 我們只要確定主題名稱不會隨著主題改變就好」. They are ordinary overridable wording;
  // themeIdentity above is the only subtree a pack cannot reach.
  themeMarkers: {
    builtinGroup: "Built-in",
    customGroup: "Custom",
  },
  assistantAsk: {
    sentLead: "Handed over to ",
    sentMid: ": ",
    sentEnd: ". ",
    alreadySentLead: " is already handling this: ",
    alreadySentMid: ". ",
    alreadySentTail: ", so nothing more was sent.",
    failedLead: "Not sent: ",
    close: "Got it",
  },
  channel: {
    menuTitle: "Channel encryption",
    askToJoin: "Help them join",
    askAction: "help them join the encrypted channel",
    askNextLead: "When all of them have joined, ",
    askNextTail: " will tell you in chat.",
    askUnchanged: "The list has not changed since",
    askNotNeeded: "Everything is already on the encrypted channel; no help is needed.",
    askNoAssistant: "There is no assistant on the roster, so nothing was sent.",
    noAssistantOnRoster: "There is no assistant on the roster.",
    channelDisabled: "The encrypted channel is disabled on this server (no identity key).",
    notViaChannelCannotEnforce: "Enforce encryption from a browser that uses the encrypted channel.",
    enforcePasswordPrompt: "Enter your password again to turn on enforced encryption.",
    passwordJoinDisabled: "New browsers can't join with the password right now, so encryption can't be enforced yet. Fix it on the server host; the server's startup log says why.",
    about: "Your connection may pass through a relay service such as Cloudflare or Tailscale. Data sent through the encrypted channel is encrypted between your devices and the OffiCraft server, so the relay service can't read it. Machines join by themselves once they're online and up to date; members join when you refocus them. When all have joined, press Enforce encryption.",
    summary: "Data sent through the encrypted channel is encrypted between your devices and the OffiCraft server. Relay services such as Cloudflare and Tailscale can't read it.",
    browserProtected: "This browser uses the encrypted channel",
    browserLabel: "This browser",
    browserNeedsReload: "Needs reload",
    waitingFor: "Waiting for:",
    enforced: "Encryption enforced",
    notEnforced: "Not enforced",
    cancel: "Cancel",
    loadFailed: "Could not load",
    retry: "Retry",
    enforceButton: "Enforce encryption",
    enforceFailed: "Could not enforce encryption",
    legacyMemberHint: "Refocus this member to move it to the encrypted channel",
    legacyMemberWaitHint: "Wait for the machine to join the encrypted channel",
    machineNotJoinedHint: "Wait for this machine's warden to upgrade and join the encrypted channel",
    machineOfflineNotJoinedHint: "It joins the encrypted channel automatically once it is switched on",
    machineNotJoinedEnforceHint: "Encryption is enforced, so this machine cannot join by itself; install it with a new install command (Install in its menu, Reinstall while it is online)",
    browserCannotUse: "This browser can't use the encrypted channel. Use another browser.",
    browserCannotUseKeyStoreHint: "Private browsing windows often can't store the key.",
    blockedTitle: "The console did not load",
    blockedNoControl: "This browser has joined the encrypted channel, but the background worker that encrypts its traffic does not control this page. The console did not load, so nothing is sent unencrypted.",
    blockedLayerFailed: "This browser has joined the encrypted channel, but the program that encrypts its traffic did not start, or this browser's join record could not be read. The console did not load, so nothing is sent unencrypted.",
    blockedEnforce: "This station only accepts the encrypted channel, and this browser has not joined it. Use a browser that has already joined. If none has: on the server host, run ocserverd channel-enforce off with this station's configuration, sign in once in this browser (that joins it), then press Enforce encryption again under Channel encryption in the Profile menu.",
    blockedDetail: "Reason: ",
    blockedReload: "Reload",
    reloadBannerTitle: "This page needs to reload",
    reloadBannerBody: "This browser just joined the encrypted channel in another tab. Nothing you do on this page is sent until it reloads; anything not yet sent is lost when it reloads, so copy it first, then press \"Reload\".",
    reloadBannerBodyNotCarried: "This page's requests stopped going through the encrypted channel. Nothing you do on this page is sent until it reloads; anything not yet sent is lost when it reloads, so copy it first, then press \"Reload\".",
    reloadBannerAria: "Encrypted channel status",
    sendHeldForReload: 'This page has to reload before it can send. Copy this text first, then press "Reload" above.',
    blockedForget: "Remove this browser from the encrypted channel",
    blockedForgetConfirm: "After this, while the station does not enforce encryption, your sign-ins and data are sent without the encrypted channel; while it only accepts the encrypted channel, this browser shows the sign-in page instead, and signing in there with the password or a passkey joins it again. The encrypted channel may also be failing because someone cut the connection on purpose, so that you switch to a connection without it; if you are not sure why, press Reload to try again, or check on the server host.",
    blockedForgetNote: "This browser then connects directly again; while the station only accepts the encrypted channel, it shows the sign-in page instead, and signing in there with the password or a passkey joins it again.",
    blockedKeyRemoved: "The station no longer accepts this browser's encrypted-channel key (for example, it was reset on the server host), so the console did not load. Press Join again: this browser forgets the old key and reloads; if its sign-in is still valid, it joins again with a new key by itself, otherwise when you sign in. While the station only accepts the encrypted channel, it joins with the password or a passkey instead, which also signs it in.",
    blockedRejoin: "Join again",
    blockedServerKeyChanged: "The station presented a key different from the one this browser remembers. Someone between you and the station may be intercepting the connection, or the station's identity key was replaced. The console did not load and nothing was sent. If you are not sure why, do not continue; check on the server host first.",
    blockedRememberedKey: "Server key fingerprint this browser remembers: ",
    blockedForgetKeyChanged: "I am sure the station's key was replaced: remove this browser from the encrypted channel",
    blockedForgetKeyChangedConfirm: "After this, the next join trusts whatever key the station presents then. Only do this if you are sure the station's identity key was really replaced; if someone is intercepting the connection, your next sign-in goes through them unencrypted.",
    blockedUnreachable: "This browser has joined the encrypted channel, but the station's encrypted channel cannot be reached right now. The console did not load, so nothing is sent unencrypted. This is usually a temporary network or station outage; press Reload to try again.",
    requestChannelUnavailable: "The encrypted channel could not be reached; this request was not sent.",
    requestChannelKeyRefused: "The station no longer accepts this browser's encrypted-channel key; this request was not sent.",
    requestChannelServerKeyChanged: "The station presented a key different from the one this browser remembers; this request was not sent.",
    // Follows a full sentence; zh's full stop needs no space after it, so the
    // space belongs to this language's text.
    requestTechnicalDetail: " Technical details: ",
    machineConflictHint: "Reinstall this machine with the install command",
    machineRevokedHint: "This machine's keys were revoked; reinstall it with a new install command",
    machineJoinedHint: "This machine has joined the encrypted channel",
  },
  profile: {
    title: "Profile",
    rename: "Rename",
    renamePlaceholder: "Enter name",
    preferences: "Preferences",
    logout: "Log out",
    back: "Preferences",
    theme: "Theme",
    themeEntryLabelLead: "Theme: ",
    themeEntryLabelTail: ", open theme settings",
    themeEntryLabelTagLead: " (",
    themeEntryLabelTagTail: ")",
    themeEntryScheduled: "Scheduled",
    themeEntrySeasonal: "Seasonal",
    themeAdd: "New",
    themeImport: "Import",
    themeExport: "Export",
    themeEdit: "Edit",
    themeDelete: "Delete",
    themeImportTitle: "Import theme",
    themeImportPlaceholder: "Paste theme JSON here…",
    themeChooseFile: "Choose .json file",
    themeConfirmImport: "Import",
    themeImportLinkLabel: "…or import from a link",
    themeImportLinkPlaceholder: "https://…/theme.json",
    themeImportFromLink: "Fetch and import",
    themeImportLinkWorking: "Fetching…",
    themeImportLinkFailed: "Could not fetch that link",
    themeImportLinkShareNote:
      "Anyone who has this link can see the theme, including any private images inside it. The link never expires and cannot be withdrawn on its own.",
    themeImportDup: "This custom theme already exists",
    themeImportSeasonalId: "This id is reserved for a built-in seasonal theme. Change the theme's id and import again.",
    themeImportReadFailed: "Could not read that file",
    themeLimitReached: "You've reached the custom-theme limit",
    themeImportSkippedLead: "Imported, but",
    themeImportSkippedMid: "wording code(s) were not recognised and were skipped:",
    themeImportSkippedMore: "…",
    themeEditTitle: "Edit theme",
    themeNameLabel: "Name",
    language: "Language",
    langZh: "中文",
    langEn: "English",
    languageSub: "Also the language members use with you (from their next start).",
    pushContactEmail: "Notification email",
    pushContactEmailPrivacy: "A notification email is required to send notifications. The address is shared with the browser's push service, so use one that can be public.",
    pushContactEmailPlaceholder: "name@company.com",
    pushContactEmailError: "Enter a public email address.",
    layout: "Layout",
    layoutNarrow: "Narrow",
    layoutWide: "Wide",
    seasonalTheme: "Show seasonal theme",
    changePassword: "Change password",
    currentPasswordPlaceholder: "Current password",
    newPasswordPlaceholder: "New password (at least 8 characters)",
    confirmPasswordPlaceholder: "Repeat the new password",
    save: "Save",
    saving: "Saving…",
    pwdChanged: "Password updated",
    pwdErrorCurrent: "That current password is wrong",
    pwdErrorTooShort: "The new password needs at least 8 characters",
    pwdErrorMismatch: "The two new passwords don't match",
    // 429 from the shared in-flight cap on concurrent credential verifications —
    // never from a failure count, which no longer exists. Without its own branch
    // this renders as "that current password is wrong", which would tell an owner
    // their CORRECT password is wrong. The wait is a moment, not minutes.
    pwdErrorThrottled: "Too many verifications in flight — wait a moment and retry",
    // ── second factor (TOTP) ──
    mfa: "Two-factor authentication",
    mfaSubOff: "Off — your password is the only key",
    // The ship-dark rollout flag. Its own sentence because "the feature is not
    // switched on for this server" and "you have not set it up" are different
    // facts, and conflating them sends an owner looking for a button that is
    // deliberately not there.
    mfaSubUnavailable: "Not enabled on this server",
    mfaOfferIntro:
      "Two-factor is off for this server. Turn it on to let it be set up — this only makes the option available, it does not switch anything on for anyone.",
    mfaOfferOn: "Enable two-factor for this server",
    mfaOfferOff: "Disable the feature for this server",
    // Said out loud because it is the whole safety property of the flag.
    mfaOfferOffHint:
      "This only hides the set-up option. A second factor that is already switched on keeps being required at sign-in, and can still be turned off above.",
    mfaErrorOffer: "Could not change that setting",
    mfaSubOn: "On — an authenticator code is required to sign in",
    mfaIntro:
      "Add a code from your phone's authenticator app to every sign-in. Recommended if this server is reachable from outside your machine.",
    mfaEnrollStart: "Set up two-factor",
    mfaEnrollStarting: "Preparing…",
    mfaScanQrHint:
      "Scan this with your authenticator app, or enter the setup key by hand.",
    mfaQrAlt: "Setup QR code for two-factor authentication",
    mfaScanHint:
      "Add this to your authenticator app, then enter the code it shows to confirm.",
    mfaSecretLabel: "Setup key",
    mfaOpenInApp: "Open in authenticator app",
    mfaCodePlaceholder: "6-digit code",
    // Activating now re-proves the password, because arming a factor is as
    // destructive as removing one — a stolen session must not be able to do it.
    mfaActivateHint:
      "Confirm with your password and the code from your authenticator.",
    mfaErrorActivate: "That password or code is wrong",
    // A 401 that is really a dead session, not a bad credential. These forms
    // deliberately do not bounce to the login wall on 401 (a wrong credential
    // must stay an inline error), so an expired token needs saying out loud.
    mfaErrorSession: "Your session expired — sign in again",
    mfaActivate: "Confirm and turn on",
    mfaActivating: "Confirming…",
    mfaActivated: "Two-factor is on",
    mfaDisable: "Turn off two-factor",
    mfaDisableHint:
      "Confirm with your password and a current code. If you have lost your authenticator, run `ocserverd mfa-disable` on this machine instead.",
    mfaDisabling: "Turning off…",
    mfaDisabled: "Two-factor is off",
    mfaErrorDisable: "That password or code is wrong",
    // A DIFFERENT failure from a wrong code: the view could not read the
    // current state at all, so it does not know what to offer. Saying "that
    // code is wrong" here would name a code the owner never submitted.
    mfaErrorLoad: "Could not read the two-factor status",
    mfaRetry: "Try again",
    accountSecurity: "Account security",
    passkeys: "Passkeys",
    passkeysLoading: "Loading…",
    passkeysEmpty: "No passkeys registered yet",
    passkeysErrorLoad: "Could not read the passkey list",
    passkeyRpLabel: "Bound to",
    passkeyCreatedLabel: "Created",
    passkeyLastUsedLabel: "Last used",
    passkeyNeverUsed: "Not used yet",
    passkeyNotUsableHere: "Not usable at this address",
    passkeyCloneWarning: "May have been copied; deleting it is advised",
    passkeyDelete: "Delete",
    passkeyDeleteConfirmTitle: "Delete this passkey?",
    passkeyDeleteConfirmBody:
      "It cannot sign in again once deleted. Tabs already signed in with it stay signed in until the session expires or the password changes.",
    passkeyDeleteCancel: "Cancel",
    passkeyDeleteFailed: "Could not delete it; try again",
    passkeyAddTitle: "Add a passkey",
    passkeyNamePlaceholder: "Device name (e.g. Eva's MacBook)",
    passkeyAdd: "Add passkey",
    passkeyAdding: "Waiting for the browser…",
    passkeyAdded: "Passkey added",
    passkeyCancelled: "Cancelled; no passkey was added. You can try again any time.",
    passkeyDuplicate: "This device already holds a passkey for this server",
    passkeyBrowserFailed: "The browser could not create a passkey",
    passkeyUnsupported: "This browser version does not support passkeys; please update the browser",
    passkeyNoToJSON: "This browser or extension can't create a passkey. Update it and try again.",
    passkeyErrorLead: "Could not finish: ",
  },
  chat: {
    offlineTitleSuffix: "is offline",
    offlineHint: "This member is offline. Wake them to start a conversation.",
    // T-94c1: offline/stopped can now be messaged (queues until wake).
    offlineQueueHintLead: "You can still leave a message —",
    offlineQueueHintTail: "will read it once back online.",
    // T-94c1 wake row (offline/stopped composer): queue notice + in-place wake.
    wakeQueueHintSuffix: "is offline — your message will queue, or wake them now",
    stoppingQueueHintSuffix: "is stopping — your message will queue",
    wakeButton: "Wake",
    wakePending: "Waking…",
    emptyRange: "No messages in this range yet",
    threadLoading: "Loading conversation…",
    inputPlaceholder: (name: string) => `Reply to ${name}…`,
    composerPeerLeft: "This member has left; messages can no longer be sent.",
    me: "Me",
    systemSender: "System",
    send: "Send",
    imageTooLarge: "Image is too large (20 MB max)",
    pastedImageAlt: "Pasted screenshot",
    imageAlt: "Chat image",
    viewImageLabel: "View full size",
    attachLabel: "Attach a file",
    mentionListLabel: "Mention a member",
    attachTooLarge: (maxMb: number) => `File is too large (${maxMb} MB max)`,
    attachTooMany: (max: number) => `At most ${max} attachments per message`,
    outgoingSending: "Sending…",
    outgoingUnsent: (size: string) => `Not sent · ${size}`,
    outgoingUnsentNote: "Not sent",
    outgoingResend: "Resend",
    removeAttachmentLabel: "Remove attachment",
    downloadAttachment: "Download",
    read: "Read",
    // T-48: the round arrow that surfaces whenever the NEWEST message is not in
    // the viewport, and the x on the new-message preview strip that replaces it
    // while unseen arrivals are waiting. (`newMessages`, the old 「有新訊息」
    // pill's label, went with the pill — the strip names the sender and quotes
    // the line instead, so a fixed sentence has nothing left to say.)
    jumpToLatest: "Jump to the latest message",
    newMsgPreviewDismiss: "Dismiss the new-message preview",
    // M2 batch 19 unread jump: the thin divider above the first unread message
    // on entry.
    unreadBelow: "Unread messages below",
    // T-bf82 scrollback: the top-of-thread marker once the history is
    // exhausted (hasMore=false).
    historyStart: "Beginning of conversation",
    // 🔴 T-b0bb: a refetched newest page did not join onto the loaded thread
    // and the backfill could not close the seam, so messages are missing from
    // the MIDDLE — count and identity unknown. This string exists because the
    // server has already marked those messages read: the unread count will not
    // betray it and nothing else on screen looks wrong.
    gapSuspected: "Some messages may be missing from this conversation (could not be recovered)",
    // 🔴 T-48: the jump (跳到原訊息 / a kept link) asked for a message the
    // server has no record of — a 404 on the anchor-window fetch, not an empty
    // page. The thread falls back to the bottom, which on its own is EXACTLY
    // the silent lie this ticket removed: indistinguishable from a jump that
    // worked. So it is said out loud, on screen, in the reader's language.
    jumpTargetMissing: "Couldn't find that message — it may have been cleared already.",
    // 🔴 T-48 F3: a DIFFERENT fact, and it must not borrow the sentence above.
    // The anchor fetch was overtaken by a newer load often enough to give up
    // retrying; the message is still there and claiming it was cleared would be
    // a lie with a dead end behind it. Say what happened — and let the RETRY
    // BUTTON beside it be the next step. It used to say "open the link again",
    // which cannot work: the jump latch is spent and the hash has not changed,
    // so the same link fires no hashchange and no re-render (T-48, R3-5).
    jumpTargetInterrupted:
      "The jump was interrupted by newer messages — the message is still there.",
    // 🔴 T-48: the read FAILED — a 5xx, a dropped connection, a timeout. The
    // message is almost certainly still there, so this may not borrow either
    // sentence above: "cleared already" ends the matter and nobody retries a
    // message that is gone. Say what happened, and offer the retry.
    jumpTargetUnreachable:
      "Couldn't load that message just now — the connection to the office had a hiccup.",
    jumpTargetRetry: "Try again",
    jumpTargetMissingDismiss: "Dismiss this notice",
    // LINE-style day dividers in the message stream (centered pill at each day
    // crossing; sticky at the top while scrolling). weekday 0=Sun … 6=Sat; the
    // year only appears when it isn't the current year (LINE convention).
    dateToday: "Today",
    dateYesterday: "Yesterday",
    dateOn: (month: number, day: number, weekday: number) =>
      `${WEEKDAYS_EN[weekday]}, ${MONTHS_EN[month - 1]} ${day}`,
    dateOnYear: (year: number, month: number, day: number, weekday: number) =>
      `${WEEKDAYS_EN[weekday]}, ${MONTHS_EN[month - 1]} ${day}, ${year}`,
    // English carries an inline plural rule (message / messages) that a static
    // fragment cannot express, so the singular and the plural are two separate
    // overridable strings and only the BRANCH stays in code (compose.ts).
    interAgentExpandOne: "message between agents · expand",
    interAgentExpandMany: "messages between agents · expand",
    interAgentCollapse: "Collapse agent-to-agent messages",
    // M2-3 conversation file/image gallery (header icon → panel).
    waitingRepliesLink: "Asks from this member still waiting on you",
    tasksLink: "See this member's unfinished tasks",
    roleSettingsLink: "Open this role's definition settings",
    galleryLabel: "Files & images",
    suggestedRepliesLabel: "Suggested replies",
    suggestedRepliesSub: "Sentences you can drop in with one tap when chatting with this member or answering their reply cards.",
    suggestedRepliesEmpty: "No sentences just for this member yet.",
    suggestedRepliesEditGlyph: "+",
    suggestedRepliesEditChip: "Suggested replies",
    suggestedRepliesLoadError: "Couldn't load the suggested replies. Press “+ Suggested replies” below the message box to try again.",
    suggestedRepliesSaveError: "Suggested replies did not save. The list now shows what the server holds.",
    suggestedRepliesClose: "Close",
    galleryTabImages: "Images",
    galleryTabFiles: "Files",
    galleryEmptyImages: "No images yet",
    galleryEmptyFiles: "No files yet",
    // M2 batch 18: the uploader filter (options derived from the actual
    // attachment senders, stacking with the Images/Files tabs). Reshaped from a
    // chip row into the checkbox dropdown below by T-51 ②.
    gallerySenderFilterLabel: "Filter by uploader",
    gallerySenderAll: "All",
    // T-51 ②: the chip row became a Jira-style checkbox dropdown, one line
    // collapsed. There is deliberately NO search box — an early version had one
    // and the owner removed it (2026-09-02): the whole objection that shaped
    // this control was 「我怎麼會知道有誰，沒辦法打字」, and the list is sorted by
    // how much each person sent, so the names worth finding are already on top.
    gallerySenderSelected: (n: number) => `${n} selected`,
    gallerySenderClear: "Clear selection",
    // The empty state WITH a filter on. Distinct from galleryEmptyImages /
    // galleryEmptyFiles on purpose: those describe the gallery, this one
    // describes the filter, and saying the first while the second is true tells
    // the reader their files are gone.
    galleryEmptyFiltered: "No files from the uploaders you picked",
    galleryClose: "Close gallery",
    searchOpen: "Search this conversation",
    searchPlaceholder: "Search this conversation",
    searchPrev: "Previous (older) match",
    searchNext: "Next (newer) match",
    searchList: "Search results list",
    searchExit: "Exit search",
    searchResultsTitle: "Search results",
    searchClose: "Close the results list",
    searchCountSep: "/",
    searchLoading: "Searching…",
    searchFailed: "Search failed — please try again",
    searchOrderHint: "Newest first",
    searchLoadOlder: "Load earlier results",
    searchEmptyLead: "No messages containing “",
    searchEmptyTail: "”",
    galleryPreviewHint: "Preview in a new tab",
    galleryDownloadHint: "Download",
    // In-cockpit preview of a .md attachment (T-a1c4): a separate action from
    // download; the overlay renders via Markdown.tsx (not the raw-source new tab).
    // T-7bc2: the chip itself is the trigger now — no separate "action" label.
    mdPreview: {
      // 壞掉的 JSON 不給一片空白、也不給錯誤畫面：讀者是來看內容的，而內容
      // 就算不是合法 JSON 也還是讀得懂。原文照顯示，另外用一行講明為什麼沒
      // 有縮排。（owner rc-38132b95dcf7 圈 [1]）
      jsonUnparseable: "This JSON is malformed. The file is shown as stored.",
      xmlUnparseable: "This XML is malformed. The file is shown as stored.",
      yamlUnparseable: "This YAML is malformed. The file is shown as stored.",
      csvUnparseable: "This CSV is malformed and cannot be laid out as a table. The file is shown as stored.",
      csvTooLarge: "This CSV is too large to lay out as a table. The file is shown as stored.",
      unavailableHere: "This file cannot be previewed here.",
      playbackSpeed: "Playback speed",
      download: "Download",
      edit: "Edit",
      close: "Close preview",
      loading: "Loading preview…",
      error: "Could not load the preview",
      // T-59 — a comparison whose side names a document. The default
      // column headings for a side that carried no label of its own, plus the
      // marker that says a side is LIVE: the same link opened next month
      // shows a different comparison, and the reader has to be able to see that
      // from the screen rather than infer it.
      diffSideCurrent: "Current saved content",
      diffSideSeed: "Default content",
      diffSideRevision: (id: string) => `Revision #${id}`,
      diffSideLive: (label: string, at: string) => `${label} (read ${at} — changes over time)`,
      // The compare could not be drawn because ONE SIDE is no longer there: a
      // reclaimed blob, or a revision pruned out of the retention window. Said
      // plainly, because the alternative — drawing the surviving side alone —
      // marks every one of its lines as deleted, which is a confident wrong
      // answer rather than a missing one.
      diffSideGone: "One side of this comparison is no longer there, so it cannot be drawn.",
      // Shown while ONE side is open on its own; takes the reader back to the
      // comparison rather than closing the overlay, because they got here from
      // inside it.
      diffSideBack: "Back to comparison",
      unavailable: "This file cannot be previewed. Please download it.",
      // T-36 — same "cannot be drawn here", but when the header's new-tab
      // button is present the line must point at THAT, not back at Download:
      // not having to copy the file elsewhere is the whole request.
      unavailableOpenInNewTab:
        "This file cannot be previewed here. Use “Open in a new tab” above.",
      // T-36 — open the attachment in a tab of its own (the share link), for
      // files the browser shows rather than downloads.
      openInNewTab: "Open in a new tab",
      // T-51 ① — the two paging chevrons. They are the ONLY control for a
      // zoomed image or a text file, where the arrow keys stay with the pan and
      // the scroll, so the accessible name has to stand on its own.
      previous: "Previous item",
      next: "Next item",
      zoomControls: "Zoom image",
      zoomIn: "Zoom in",
      zoomOut: "Zoom out",
      resetZoom: "Reset zoom",
      // The percentage button's accessible name: it starts with the visible
      // number, so a voice command saying what is on screen still finds it.
      resetZoomLabel: (percent: number) => `${percent}%, Reset zoom`,
      pan: "Drag the image to move it, or scroll with the arrow keys",
      comments: {
        toggle: "Comments",
        panelTitle: "Document comments",
        add: "Add comment",
        inputLabel: "Comment",
        inputPlaceholder: "Write what you think about this passage",
        save: "Save",
        cancel: "Cancel",
        edit: "Edit comment",
        remove: "Delete comment",
        empty: "Select some text or tap an image in the document, then press “Add comment”.",
        imageExcerpt: (name: string) => `Image: ${name}`,
        emptyTextOnly: "Select some text in the document, then press “Add comment”.",
        emptyFrame: "Select some text on the page and press “Add comment”, click a place that can take comments (it is outlined on hover), or press “Comment on the whole document”.",
        emptyFrameWholeOnly: "This page can only take a comment on the whole document: press “Comment on the whole document”.",
        addWholeDocument: "Comment on the whole document",
        wholeDocument: "Whole document",
        anchorExcerpt: (label: string, id: string) => `Place: ${label} (#${id})`,
        excerptNotFound: "This passage was not found in the document; the comment is still sent.",
        imageNotFound: "This image was not found in the document; the comment is still sent.",
        recipientLabel: "To: ",
        recipientUnknown: "There is no one to send this document's comments to.",
        recipientGone: "The recipient is no longer on the roster (removed or released), so this cannot be sent.",
        recipientNotMember: "This document was not sent by a member, so its comments cannot be sent directly.",
        send: "Send to AI",
        sendFailed: "Sending failed; your comments are kept",
        bubble: (excerpt: string) => `Go to comment: ${excerpt}`,
        bubbleCount: (n: number) => `${n} comments`,
        showInDocument: "Show this passage in the document",
        collapseList: "Collapse comment list",
        expandList: "Expand comment list",
      },
    },
    // Corner button on an incoming bubble: reopen this message body in the same
    // full-view overlay (a long answer is hard to read in the thread column).
    // Own messages do not carry it.
    expandMessage: "Open full view",
    // Delete: only in the corner of the owner's own ordinary messages younger
    // than 24 hours; it cannot be undone, so it asks first. deletedPlaceholder is
    // the deleted row itself (click to open the original), deletedQuote the
    // quote line of a reply to a deleted message. deleteFailed is used only
    // when the server gave no reason.
    deleteAction: "Delete",
    copyMessage: "Copy message",
    messageCopied: "Copied",
    messageCopyFailed: "Copy failed",
    selectText: "Select text",
    messageActions: "Message actions",
    selectionMode: "Selection mode",
    copySelection: "Copy",
    selectionReply: "Reply",
    selectionCancel: "Cancel",
    deleteConfirmTitle: "Delete this message?",
    deleteConfirmBody: "This can't be undone.",
    deleteConfirm: "Delete",
    deleteFailed: "Couldn't delete the message. Try again later.",
    deletedPlaceholder: "This message was deleted",
    deletedQuote: "Deleted message",
    // T-4e95 reply-to-a-message: the per-row reply entry, the "replying to"
    // banner above the composer and its x, and the quote line that points a
    // message back at the one it answers.
    //
    // replyQuoteGone is the QUOTE ROW's miss sentence, and it is FIXED. Since
    // 2026-08-21 the server ships the quoted message alongside every reply on
    // every read, so the browser never waits for one: the only way this line
    // appears is that the original is genuinely gone (cleared, or its sender
    // removed). It is not retried and never re-resolves into something else.
    replyAction: "Reply",
    replyExcerptAction: "Reply to this part",
    replyExcerptTooLong: (max: number) => `Selection is over ${max} characters`,
    replyingTo: (name: string) => `Replying to ${name}`,
    replyCancel: "Cancel reply",
    // 🔴 THE LABEL CHANGED WITH THE BEHAVIOUR (owner ruling 2026-08-21). It was
    // "Go to the original message" while the control scrolled the thread. It no
    // longer scrolls anything: it reads that one message back and opens it in
    // the full-view overlay. A button that says "go to" and opens a dialog is a
    // small lie told on every reply row, so the words moved with the mechanism.
    replyQuoteJump: "View the original message",
    replyQuoteGone: "This message no longer exists",
    // The read behind replyQuoteJump failed. NOT a claim about whether the
    // original exists — that is replyQuoteGone's job and it lives on the quote
    // line itself. This one only says the fetch did not come back, and it is
    // said once, beside the button that was pressed.
    replyQuoteOpenFailed: "Could not load that message",
    // 🔴 THE BANNER'S MISS LINE IS NOT THE ROW'S, and the two must never be
    // swapped. The ROW asks "did this read build a quote?" — a no there means
    // the original really is gone, so that line is entitled to assert it.
    // The BANNER asks something else entirely: it resolves the target from the
    // LOADED WINDOW alone (messageById). Scroll back, aim at an old message,
    // switch peers and come back to a freshly-loaded newest page, and the
    // message is still there and the send still succeeds — the stored
    // `reply_to` is right and the quote comes back whole — while the banner
    // cannot see it. Printing the row's assertion here tells the owner
    // something he can disprove himself.
    // So the banner says the state-independent true thing instead.
    replyingToEarlier: "Replying to an earlier message",
    // The quote row's own accessible name. This repo has no sr-only utility
    // (see MemberCard.presence-a11y.test.tsx), so the "this is a quotation, not
    // what this person is saying now" fact travels as an aria-label on the row.
    // Without it the accessibility tree linearises a reply as
    // "Mira. Mira. what they said. View the original message. what I said" —
    // the one thing this feature exists to convey is the thing a screen reader
    // could not hear. replyQuoteRole is the version for a quote whose original
    // is gone, so there is no sender to name; replyQuoteRoleWho names them when
    // there is one.
    replyQuoteRole: "Quoted message",
    replyQuoteRoleWho: (name: string) => `Quoted message from ${name}`,
  },
  mp: {
    back: "Back",
    roleLink: (role: string) => `Role definition: ${role}`,
    backToReplies: "Back to Ask",
    backToTasks: "Back to Task",
    avatarUpload: "Change avatar",
    avatarsTitle: "Avatar",
    avatarsOpen: "Set avatar",
    avatarsClose: "Close",
    avatarSlotDefault: "Default",
    avatarSlotUpload: "Upload",
    avatarSlotReplace: "Replace",
    avatarSlotRemove: "Remove",
    avatarSlotThemeHint: "Theme avatar",
    avatarSlotDefaultHint: "Uses default",
    avatarBusy: "Working…",
    avatarTypeError: "Use a PNG, JPEG, WEBP or GIF image",
    avatarTooLarge: "Image must be 256 KiB or smaller",
    avatarSaveError: "Could not save the avatar. Please try again.",
    rename: "Rename",
    renamePlaceholder: "Enter name",
    wake: "Wake",
    change: "Change",
    modelReportedTag: "reported at last boot",
    settingsNoteOnline:
      "Once confirmed, it wraps up what it is doing, then starts again with the new settings.",
    settingsNoteAfterStop:
      "Once confirmed, the new settings are saved, and it starts again with them after it has stopped.",
    settingsNoteWake: "Once confirmed, it starts with these settings.",
    settingsNoteWaking:
      "Once confirmed, the new settings are saved: a new machine moves it there and restarts it with the new settings; a new model, runtime or effort alone takes effect the next time it starts.",
    settingsIntentNoteReported: "The model shown above is the one actually in use now, which can differ from what is set here.",
    wakeManual: "Wake manually",
    // Instant feedback after clicking Wake, before server presence catches up.
    forceStopConfirmTitle: "Force stop?",
    forceStopConfirmBodyLead: "Force-stop",
    forceStopConfirmBodyTail:
      "immediately — skipping the graceful shutdown. Any unsaved work in progress is lost.",
    forceStopConfirmAction: "Force stop",
    forceStopBusy: "Stopping…",
    model: "Model",
    agentRuntime: "AI runtime",
    effort: "Effort · Thinking",
    effortOf: {
      low: "Low",
      medium: "Medium",
      high: "High",
      xhigh: "X-High",
      max: "Max",
    } as Record<Effort, string>,
    modelEffortSave: "Save",
    modelEffortCancel: "Cancel",
    modelPlaceholder: "Custom model string (blank = default)",
    modelMachineDefault: "Use this machine's Codex default model",
    claudeAccount: "Claude Account",
    codexAccount: "Codex Account",
    modelCallLastSuccess: "Last successful model call",
    modelCallLastSuccessAgoTail: "ago",
    modelEffortError: "Save failed. Please try again.",
    stopError: "Action failed, please retry",
    runtime: "Runtime",
    machine: "Machine",
    machineMovingToLabel: "→ Moving to",
    pendingChangeLabel: "→ Changing to",
    windDownForChangeLabel: "Winding down to apply your change",
    // 加速停止 / the second context threshold (T-ed79): the ONLY two causes that
    // put the member on a clock. Saying "winding down" without the time would
    // leave the owner blind to the deadline he just started.
    windDownDeadlineLabel: "Winding down on a deadline",
    windDownByLabel: "by",
    windDownEffectSuffix: "at the latest",
    standby: "On standby",
    context: "Memory used",
    compactionCount: (n: number) => `Memory compactions: ${n}`,
    refocus: "Refocus",
    refocusOfflineHint: "Refocus is available only when online",
    refocusing: "Refocusing…",
    refocusDone: "Sent",
    refocusError: "Refocus failed",
    refocusSubmittedNote: "Refocus sent · member tidying up its memory…",
    refocusSinceLabel: "Last refocus",
    // fleet remote-ops stage 1 — last warden op receipt
    lastOp: "Last operation",
    lastOpStart: "Wake",
    lastOpStop: "Stop",
    lastOpOk: "succeeded",
    lastOpFail: "failed",
    lastOpLogLabel: "View log",
    lastOpCodexFamilyMissing: (version: string | null, family: string, available: string) =>
      `This machine's Codex (${version ? `version ${version}` : "version unknown"}) has no ${family} model. Available: ${available}`,
    lastOpCodexFamilyUnreadable: (version: string | null, family: string) =>
      `Could not read the model list of this machine's Codex (${version ? `version ${version}` : "version unknown"}), so no ${family} model could be picked`,
    lastOpCodexFamilyOldWarden: (machine: string, family: string, noSubstitute: boolean) =>
      `Machine '${machine}' runs an OffiCraft program too old to resolve the Codex model family ${family}. Upgrade the OffiCraft program on that machine, or set a full model id${noSubstitute ? ". No other machine is substituted" : ""}`,
    lastOpNotLoggedIn: (machine: string, runtime: string) =>
      `${machine} is not logged in to ${runtime}`,
    estimatedCost: "est. $",
    costReset: "Reset",
    costResetHint: "Reset this member's accumulated estimated spend to zero. This cannot be undone.",
    costResetConfirm: "Reset to zero",
    costResetError: "Reset failed — the figure was not cleared.",
    costResetConfirmBodyLead: "This resets the accumulated ",
    costResetConfirmBodyTail:
      " to zero and starts counting again from 0. The figure is not kept anywhere else, so it cannot be recovered.",
    terminal: "Terminal · TMUX",
    copyCommand: "Copy command",
    copied: "Copied",
    terminalHint:
      "Paste this in your own terminal to attach to this member's session.",
    terminalUnavailable:
      "This server version does not support the attach command — please update the server.",
    initialPrompt: "Initial prompt",
    promptLoading: "Loading…",
    promptError: "Failed to load initial prompt",
    promptRetry: "Retry",
    initialPromptNote:
      "A preview assembled from the current settings; it may differ from what this member receives at boot.",
    // ── Insight (T-3809) — the role journal's SECOND block. ──
    insight: "Insight (judgement calls)",
    insightLoading: "Loading…",
    insightError: "Failed to load insight",
    insightEmpty:
      "This role has no Insight yet.",
    insightShared:
      "Judgement principles this role keeps for its own work. Only this role's members read them at boot; other members don't read them by default.",
    insightSaveError: "Failed to save insight",
    // ── Webhook endpoints (M4) ──
    webhook: {
      title: "Webhook endpoints",
      enabled: "Enabled",
      disabled: "Disabled",
      add: "Add webhook",
      endpointIdLabel: "Endpoint ID",
      endpointIdPlaceholder: "e.g. pr-events, immutable once created",
      purposeLabel: "Purpose",
      purposePlaceholder: "What this endpoint is for (optional)",
      create: "Create",
      cancel: "Cancel",
      copy: "Copy",
      copied: "Copied",
      deleteLabel: "Delete",
      deleteConfirm:
        "Delete this webhook endpoint? Its token is revoked permanently and cannot be restored.",
      createError:
        "Failed to create webhook (endpoint ID must be alphanumeric / _ / - and unique)",
      loadError: "Failed to load webhook endpoints",
      empty: "No webhook endpoints yet",
      // ── platform / signing-secret (M4 §2) ──
      platformLabel: "Platform type",
      platformGeneric: "Generic (URL token only)",
      platformSlack: "Slack",
      platformGithub: "GitHub",
      signingSecretLabel: "Signing Secret",
      signingSecretPlaceholder: "Shared secret for HMAC verification",
      signingSecretRequired: "A signing secret is required for Slack / GitHub",
      helperSlack:
        "Slack: use the Signing Secret from your app's Basic Information page.",
      helperGithub:
        "GitHub: use the secret you set when creating the webhook.",
      rotateSecret: "Rotate secret",
      rotateSecretSave: "Save secret",
      // ── observability counters (per-row "Event stats" entry → window) ──
      statsTitle: "Event stats",
      statsClose: "Close",
      statsNever: "No calls received yet",
      statsNeverHint:
        "This endpoint hasn't received any calls. Send a test event from the external service and it will show up here.",
      statsLastReceivedLabel: "Last received",
      statsDroppedLabel: "Dropped",
      statsAgo: (ago: string) => `${ago} ago`,
      dropReasonSigFailed: "signature failed",
      dropReasonDisabled: "hit while disabled",
      dropReasonMemberGone: "member gone",
      requestsTitle: "Recent requests",
      requestsLoading: "Loading…",
      requestsError: "Failed to load recent requests",
      requestsEmpty: "No requests recorded yet",
      outcomeDelivered: "Delivered",
      outcomeDropped: "Dropped",
      outcomeChallenge: "Challenge",
      outcomePing: "Ping",
      requestHeaders: "Headers",
      requestBody: "Body",
      requestBodyEmpty: "(empty)",
      requestTruncated: "truncated",
    },
    // ── scheduled messages (T-f059 — the webhook's twin, triggered by the
    // clock instead of an inbound call) ──
    schedmsg: {
      title: "Scheduled messages",
      enabled: "Enabled",
      disabled: "Disabled",
      add: "Add scheduled message",
      empty: "No scheduled messages yet",
      loadError: "Failed to load scheduled messages",
      createError:
        "Failed to create the scheduled message (check the text, the time and the timezone)",
      updateError:
        "Failed to save the changes (check the text, the time and the timezone). Nothing has been changed.",
      unlabeled: "(unnamed)",
      create: "Create",
      save: "Save",
      cancel: "Cancel",
      editLabel: "Edit",
      deleteLabel: "Delete",
      deleteConfirm:
        "Delete this scheduled message? It will never be sent again and this cannot be undone.",
      labelLabel: "Name",
      labelPlaceholder: "A human-facing name, e.g. “Daily check” (optional)",
      bodyLabel: "Message",
      bodyPlaceholder:
        "The message to send when the time comes — delivered to this member verbatim",
      // The row shows the first few lines and offers these. Both words describe
      // what the ROW is showing — the stored message is untouched either way.
      bodyExpand: "Show the whole message",
      bodyCollapse: "Show less",
      cadenceLabel: "Repeats",
      cadenceDaily: "Daily",
      cadenceWeekly: "Weekly",
      cadenceMonthly: "Monthly",
      cadenceCustom: "Custom",
      // ── Custom cadence (T-49e7). The schedule is the INTERSECTION of four
      // sets — which months × which days × which hours × which minutes — and
      // each is listed explicitly: an empty set is a 422, because "fires every
      // time" and "never fires" must not be one keystroke apart.
      // The four headings answer "which <unit>", matching the zh set the owner
      // picked (幾月 / 幾號 / 幾點 / 幾分). ──
      customMonthsLabel: "Which months",
      customDaysLabel: "Which days",
      customHoursLabel: "Which hours",
      customMinutesLabel: "Which minutes",
      customSelectAll: "Select all",
      customClear: "Clear",
      customEmptyHint:
        "Each of the four needs at least one pick, or this schedule will never send.",
      customNone: "Nothing selected",
      // Summary phrases: each stands on its own under its group heading, and the
      // row summary joins the four with a middle dot.
      customEveryMonth: "Every month",
      customMonthsLead: "Months ",
      customMonthsTail: " of the year",
      customDaysLead: "Days ",
      customDaysTail: " of the month",
      customEveryHour: "Every hour",
      customHoursLead: "Hours ",
      customHoursTail: " of the day",
      customEveryMinute: "Every minute",
      customMinutesLead: "Minutes ",
      customMinutesTail: " of the hour",
      // Evenly spaced minutes collapse to this (ticking only 0, 20, 40 reads as
      // "Every 20 minutes").
      customStepLead: "Every ",
      customStepTail: " minutes",
      // A scattered pick lists the first few and lets this carry the REST —
      // N is how many were not printed.
      customMoreLead: "and ",
      customMoreTail: " more",
      // Row-summary phrases: the word order differs per language, so these are
      // interpolated rather than glued together from fragments in the component.
      weeklyOn: (weekday: string) => `Every ${weekday}`,
      monthlyOn: (day: number) => `Day ${day} of every month`,
      dayOfWeekLabel: "Day of week",
      weekdaySun: "Sunday",
      weekdayMon: "Monday",
      weekdayTue: "Tuesday",
      weekdayWed: "Wednesday",
      weekdayThu: "Thursday",
      weekdayFri: "Friday",
      weekdaySat: "Saturday",
      dayOfMonthLabel: "Day of month",
      // 🔴 Owner ruling 2026-08-10 (card rc-aeef15360ab5): the range stays
      // 1-31, and the price is that a month without that day is skipped whole.
      // This line puts that price in front of whoever is choosing, instead of
      // leaving them to infer it from "why has February been silent".
      dayOfMonthSkipHint:
        "A month that doesn't have this day is skipped entirely — it is not moved to the month's end. Pick 31 and February never fires.",
      hourLabel: "Hour",
      minuteLabel: "Minute",
      timezoneLabel: "Timezone",
      timezonePlaceholder: "IANA timezone name, e.g. Asia/Taipei",
      lastFiredLabel: "Last sent",
      lastFiredNever: "Not sent yet",
    },
    // ── Resume summary (T-8b0d — the same wake snapshot resume_summary
    // returns, here for the owner to view) ──
    resumeSummary: {
      title: "Resume summary",
      loading: "Loading…",
      error: "Failed to load the wake snapshot",
      retry: "Retry",
      chatCount: "Recent messages",
      // Sizes the WHOLE chat block, not the bodies. Deliberately NOT itemised
      // here: the server's resumeSnapshotParts is the only place that says what
      // goes into it, and every prose copy that listed the ingredients listed
      // an incomplete set (all of them dropped the same one, the cut hint — a
      // fixed block of several hundred runes). "Message chars" was not wrong, but the owner reads these numbers
      // to budget context and would take it for body length — i.e. under-read
      // the real cost.
      chatChars: "Chat block chars",
      tasksReturned: "Tasks returned",
      tasksOpenTotal: "Open tasks total",
      tasksDetailChars: "Task detail chars",
      cardsWaiting: "Waiting reply cards",
      cardsAnsweredRecent: "Recently answered cards",
      stepsOnAnsweredCard: "Steps on answered cards",
      answeredCardStepChars: "Answered-card step chars",
      chatSection: "Recent chat",
      chatEmpty: "No chat messages",
      tasksSection: "Open tasks",
      tasksEmpty: "No open tasks",
      // This is a pointer from the server, not a completion marker; the
      // owner's answer may require a change.
      answeredCardSteps: "Steps on answered cards (read the card; not done)",
      // T-91 — the label for the REVERSE dependency edge the wake snapshot's
      // task row gained. There is deliberately no second key beside it for the
      // handover hold: the cockpit already words that badge once, as
      // `tasks.lockReassigning`, and the resume panel reuses it rather than
      // minting a synonym that could later disagree with it.
      blockingLabel: "Tasks waiting on this one:",
      generatedAtLabel: "This snapshot was taken at",
      // 🔴 THE PER-MESSAGE MARK IS A MARK, NOT A SENTENCE. It used to be
      // "This message is folded — 46 characters kept on the server (re-read it
      // with get_chat)", repeated under EVERY folded message. On a snapshot with
      // hundreds of rows that template outweighed what the folds saved, and the
      // owner called it (2026-08-13). The recovery convention is stated ONCE, in
      // `bodyOmittedNote` at the top of the chat block; each message then carries
      // only the count.
      //
      // 🔴 It still may not share a word with `chatCutLabel` — folded and absent
      // are different failures and the two-way vocabulary guard in the
      // payload-parity test holds them apart. "folded" is this side's word.
      bodyOmittedMark: "folded",
      // Stated once per chat block, so no message has to repeat it.
      bodyOmittedNote: "folded = only part of the content is shown here",
      // 🔴 "may", not "were": the server raises this marker as soon as a line
      // was cut at its read window, and it never looks past the cut — so it is
      // raised even when nothing older exists (see resumeChatCutHint).
      // 🔴 This NAMES the block; the hint below it states the case. It used to
      // restate the hint's own first sentence, so the reader was told the same
      // thing twice, back to back. The hint is the half that cannot change: an
      // agent receives that string alone and never sees this label, so the hint
      // must stand on its own — this label is cockpit-only wording.
      chatCutLabel: "This line was cut:",
      cardOptionsLabel: "Options offered",
      cardAiPickTag: "AI pick",
      cardPickedTag: "Picked",
      cardAnswerTextLabel: "Free text",
      cardAnswerExcerptLabel: "Quoted passage",
      cardExternalTextCharsLabel: "Characters written (the member's snapshot leaves out the text)",
      cardExternalAttachmentsLabel: "Files attached",
      cardAnsweredAtLabel: "Answered at",
      cardUnanswered: "Not answered yet",
      cardAttachmentsLabel: "Attachments",
      replyCardStatusLabel: "Reply card",
      rosterSection: "Roster",
      rosterEmpty: "This snapshot carries no roster section",
      rosterDutyLabel: "Duty",
      rosterCurrentTaskLabel: "Bound task",
      machinesSection: "Machines",
      machinesEmpty: "This snapshot carries no machine section",
      machinesYouAreOnLabel: "Standing on",
      machinesYouAreOnNone: "No machine binding",
      machineOnline: "online",
      machineOffline: "offline",
      rosterChars: "Roster chars",
      machinesChars: "Machine chars",
      collapse: "Collapse",
      expand: "Expand",
    },
    dash: "—",
  },
  machine: {
    noOnlineMachine: "No online machine",
    relocating: "Moving…",
    relocateTimeout: "No completion report yet — press again to retry.",
    relocateFailed: "The move could not be sent — press again to retry.",
    relocateSent: "Move request sent",
    picker: {
      label: "Choose a machine",
      offlineOptionSuffix: "(offline)",
      relocateTitle: "Choose a machine to move to",
      relocateConfirm: "Move to this machine",
    },
  },
  monitor: {
    dash: "—",
    accountsTitle: "Accounts",
    machinesTitle: "Machines",
    sessionsTitle: "AI Sessions",
    renameMachine: "Rename machine",
    renameAccount: "Rename account",
    renamePlaceholder: "Enter display name",
    renameError: "Rename failed",
    accountsEmpty: "No account usage data yet",
    // 帳號歸零 (T-53, owner ruling rc-5c5d7c7c6dcd) — the ACCOUNT's own figure,
    // cleared without touching any member's.
    costReset: "Reset",
    costResetHint: "Reset this account's accumulated spend to zero. No member's figure is touched. This cannot be undone.",
    costResetConfirm: "Reset to zero",
    costResetError: "Reset failed — the figure was not cleared.",
    costResetConfirmBodyLead: "This resets the account's accumulated ",
    costResetConfirmBodyTail:
      " to zero and starts counting again from 0. No member's own figure is touched. The figure is not kept anywhere else, so it cannot be recovered.",
    estimate: "est.",
    fiveHour: "5-hour window",
    sevenDay: "7-day window",
    usage: "usage",
    time: "time",
    overheated: "overheated",
    // T-3b90: usage% is a snapshot from the last report; time% is recomputed
    // now. Without this the two read as if taken together.
    measuredAgoLead: "measured",
    measuredAgoTail: "ago",
    autoCompactWindowLead: "Memory compaction limit is about",
    autoCompactWindowMid: "tokens; expected",
    autoCompactWindowTail: "tokens.",
    limitReached: "Limit reached",
    diskUsage: {
      column: "Disk",
      notMeasured: "Not measured",
      open: "Details",
      clean: "Clean up",
      cleanOffline: "The machine is offline, so it cannot be cleaned up",
      cleanNotMeasured: "The usage has not been measured yet, so it cannot be cleaned up",
      cleanNoAssistant: "There is no assistant on the roster, so it cannot be cleaned up",
      cleanActionLead: "clean up ",
      cleanNextTail: " will first list what can be deleted for you to approve.",
      cleanUnchanged: "The usage has not been measured again since",
      database: "Database",
      backups: "Automatic database backups",
      workspaces: "Member workspaces",
      logs: "Logs",
      oldVersionBackups: "Upgrade leftovers",
      oldDatabaseCopies: "Old database copies",
      memberLeft: "Left",
      othersLead: "Remaining ",
      othersTailOne: " member",
      othersTailMany: " members",
      other: "Other",
      desc: {
        oldVersionBackups: "Old programs and database copies left by upgrades; never deleted automatically",
        oldDatabaseCopies: "Old copies left beside the database; never deleted automatically",
        other: "The current programs, settings, and files put here by hand",
      },
      disk: "Disk free / total",
      total: "OffiCraft disk usage",
      barLabel: "OffiCraft disk usage by category: ",
      listSep: ", ",
    },
    detail: {
      open: "Account details",
      title: "Account details",
      close: "Close",
      accountKey: "Account key",
      accountIdentifier: "Account identifier",
      orgUuid: "Org UUID",
      email: "Email",
      org: "Organization",
      labelRaw: "Reported label",
      machines: "Machines",
      estCost: "Est. cost",
    },
    machineCol: {
      machine: "Machine",
      status: "Status",
      claude: "Claude",
      account: "Account",
      cpu: "CPU",
      ram: "RAM",
      battery: "Battery",
      power: "Power",
      codex: "Codex",
    },
    runtimeLogin: {
      menuLabel: "Actions",
      login: "Sign in",
      title: "Sign in to Claude",
      subtitleLead: "Authorize Claude Code on ",
      subtitleTail: " with your Claude account",
      preparingLead: "Asking ",
      preparingTail: " to prepare the sign-in…",
      replaceHint: "When this finishes, the machine switches to the newly signed-in account",
      step1Title: "Open the Claude sign-in page",
      step1Desc: "Sign in to Claude in a new tab and authorize",
      step2Title: "Paste the code",
      step2Desc: "Paste the code the sign-in page shows here",
      codePlaceholder: "Paste the code…",
      step3Title: "Finish signing in",
      step3Desc: "This updates by itself after you submit",
      openUrl: "Open the sign-in page",
      copyUrl: "Copy URL",
      copied: "Copied",
      codeLabel: "Code",
      submit: "Submit",
      codeIncomplete: "The code is incomplete; copy the whole code",
      codeConflict: "This sign-in can no longer take a code (the machine may be offline, or the sign-in has ended); start again",
      startRefused: "The sign-in could not start; start again",
      verifying: "Signing in…",
      succeededLead: "Signed in: ",
      orgLead: " (",
      orgTail: ")",
      failedLead: "Sign-in failed: ",
      failedHeading: "Sign-in failed",
      codeRejected: "The code is wrong or has expired; press “Start again” to get a new sign-in URL",
      cliSaidLead: "Claude said: ",
      noLoginUrl: "Claude Code printed no sign-in URL",
      titleCodex: "Sign in to Codex",
      codexSubtitleLead: "Authorize Codex on ",
      codexSubtitleTail: " with your ChatGPT account",
      codexStep1Title: "Open the OpenAI sign-in page",
      codexStep1Desc: "Sign in to your ChatGPT account in a new tab",
      codexStep2Title: "Enter the one-time code",
      codexStep2Desc: "Enter this code on the sign-in page and continue",
      codexStep3Title: "Wait for it to finish",
      codexWaiting: "Waiting for authorization",
      codexWaitingTail: " · this updates by itself when you are done",
      userCodeLabel: "One-time code",
      copyCode: "Copy code",
      remainingLead: "Valid for ",
      codexPhishing: "Only enter this code if you started this sign-in yourself; if a website or someone else gave you the code, close this",
      codexSaidLead: "Codex said: ",
      codexExpired: "The one-time code has expired; press “Start again”",
      codexUnsupported: "This machine's OffiCraft version cannot sign in to Codex",
      codexCodeUnreadable: "Could not read the one-time code from Codex's output",
      expired: "The sign-in timed out; start again",
      cancelled: "The sign-in was cancelled",
      restart: "Start again",
      noResponseTail: " did not answer the sign-in request",
      noResponseCauses: "Possible causes: the machine is offline, or its warden is too old to sign in from here.",
      close: "Close",
    },
    runtimeUpgrade: {
      upgrade: "Upgrade Claude Code",
      title: "Upgrade Claude Code",
      preparingLead: "Asking ",
      preparingTail: " to start the upgrade…",
      running: "Upgrading…",
      fromLead: "Current version: ",
      succeededLead: "Upgraded: ",
      arrow: " → ",
      latestLead: "Already the latest version (",
      latestTail: "); no upgrade needed",
      runningMembersHint: "Members already running keep their version; members started from now on run the new one",
      failedHeading: "Upgrade failed",
      failedLead: "Upgrade failed: ",
      reasonLead: "Reason: ",
      expired: "The machine stopped reporting, so the result is unknown. Upgrade again",
      startRefused: "The upgrade could not start",
      offlineTail: " is offline and cannot upgrade",
      noResponseTail: " did not answer the upgrade request",
      noResponseCauses: "This machine's warden is too old to upgrade Claude Code from here; update its warden first.",
      codexUpgrade: "Upgrade Codex",
      codexTitle: "Upgrade Codex",
      codexNoResponseCauses: "This machine's warden is too old to upgrade Codex from here; update its warden first.",
      restart: "Upgrade again",
      close: "Close",
    },
    runtimeInstall: {
      title: "Install Claude Code",
      preparingLead: "Asking ",
      preparingTail: " to start the install…",
      running: "Installing… this can take a few minutes",
      runningHint: "Closing this window does not stop the install",
      succeededLead: "Installed: ",
      signInHint: "Members can use Claude Code on this machine once it is signed in",
      signIn: "Sign in to Claude Code",
      failedHeading: "Install failed",
      failedLead: "Install failed: ",
      expired: "The machine stopped reporting, so the result is unknown. Install again",
      startRefused: "The install could not start",
      offlineTail: " is offline and cannot install",
      noResponseTail: " did not answer the install request",
      noResponseCauses: "This machine's warden is too old to install Claude Code from here; update its warden first.",
      codexTitle: "Install Codex",
      codexSignInHint: "Members can use Codex on this machine once it is signed in",
      codexSignIn: "Sign in to Codex",
      codexNoResponseCauses: "This machine's warden is too old to install Codex from here; update its warden first.",
      restart: "Install again",
    },
    sessionCol: {
      member: "Member",
      machine: "Machine",
      account: "Account",
      model: "Model",
      context: "Memory used",
      estCost: "est. $",
    },
    machine: {
      actionsMenu: (name: string) => `Machine actions (${name})`,
      copy: "Copy",
      copied: "Copied",
      close: "Close",
      machinesEmpty: "No machines yet — add a machine / onboard first",
      online: "Online",
      offline: "Offline",
      // onboard — the dashed button grows an inline row: type the machine
      // name, Enter/confirm creates, Esc/cancel collapses
      onboardEntry: "Add machine / onboard",
      onboardNamePlaceholder: "Machine name",
      onboardConfirm: "Create",
      onboardBusy: "Adding…",
      onboardError: "Failed to add machine",
      detail: "Details",
      detailTitle: "Machine details",
      machineId: "Machine ID",
      rename: "Rename",
      install: "Install",
      reinstall: "Reinstall",
      uninstall: "Uninstall",
      deleteMachine: "Delete",
      // offline machine has no warden to uninstall (disabled-button tooltip)
      uninstallOfflineHint: "Machine is offline — cannot uninstall",
      deleteSelfHint: "This machine runs the station — cannot delete",
      installUninstallingHint: "Uninstalling — install becomes available when it finishes",
      // uninstall intent armed, warden not yet disconnected — the same
      // in-progress treatment as "Installing…"
      uninstallInProgress: "Uninstalling…",
      // install dialog (non-server machines): per-OS steps + the command shown on screen
      installTitle: "Install machine",
      installOsLabel: "Operating system",
      installOsMac: "macOS",
      installOsLinux: "Linux",
      installOsWindows: "Windows (WSL2)",
      installRequirements: "Requires tmux and a signed-in Claude Code or Codex.",
      installWslTitle: "Prepare WSL2",
      installWslInstall: "Open PowerShell as administrator and run:",
      installWslReboot: "A restart is required the first time WSL is installed. Then open \"Ubuntu\" from the Start menu and set the Ubuntu user name and password when prompted.",
      installPasteMac: "Paste and run in Terminal:",
      installPasteLinux: "Paste and run in a terminal:",
      installPasteWindows: "Paste and run in the \"Ubuntu\" window (not PowerShell):",
      installCmdLoading: "Generating the install command…",
      installCmdRegenerate: "Regenerate command",
      installCmdOneTime: "The command works once and is valid for 10 minutes.",
      installCmdPinned:
        "This command joins the encrypted channel and trusts only this station's key. The script and warden it downloads are not protected by the channel during the install: a compromised relay such as Cloudflare could replace them. Once the machine has joined, its connection is protected.",
      copyCmdError: "Copy failed",
      installCmdExpired: "This command has expired. Regenerate it.",
      copyBootCmdError: "Failed to fetch command",
      copyBootCmdCopyError: "Copy failed — select the install command above instead",
      // install-on-server result (POST /bootstrap-here): failure-only (success
      // shows nothing — the row flips online)
      bootstrapBusy: "Installing…",
      bootstrapError: "Install request failed",
      // When the server returned an error detail (e.g. the 503 missing-ocwarden
      // reason), compose.ts appends it to bootstrapError above — the same
      // sentence no longer lives under a second key.
      bootstrapFailedLead: "Install failed (exit code ",
      bootstrapFailedTail: "). Reason:",
      // T-ba62: the log is kept on SUCCESS too. The success branch used to
      // throw it away, so "installed" and "installed with warnings inside"
      // looked identical.
      bootstrapSucceeded: "Install finished. Log:",
      // Reinstall-over-a-live-warden confirm (server-self row, machine ONLINE).
      // The wording is deliberately NOT shared with the remote-machine install:
      // that one only renders a command to copy, this one overwrites a warden
      // that is serving right now.
      bootstrapConfirmTitle: "Confirm reinstall on the server",
      bootstrapConfirmBodyLead: "“",
      bootstrapConfirmBodyTail:
        "” is online. Installing again overwrites the warden installed on this machine, which CANNOT be undone, and restarts it, so members on this machine can lose their connection for a moment. Members that should be online come back by themselves shortly: they reconnect, or the server starts them again.",
      bootstrapConfirm: "Overwrite and reinstall",
      // uninstall (POST /uninstall): drive the uninstall RPC to the warden
      // (online-only)
      uninstallConfirmTitle: "Confirm uninstall",
      uninstallConfirmBodyLead: "Uninstall “",
      uninstallConfirmBodyTail:
        "”? On success the machine goes offline, but its record is kept and it can be installed again.",
      uninstallConfirm: "Confirm uninstall",
      uninstallBusy: "Working…",
      uninstallError: "Uninstall failed",
      uninstallResultTitle: "Uninstall result",
      uninstallDispatched:
        "Uninstall sent — the machine will go offline once it reports back. The record is kept and it can be installed again.",
      uninstallAlreadyOffline:
        "The machine is already offline and treated as already uninstalled — nothing was dispatched. The record is kept (re-installable).",
      // uninstall guard: warn first when members are still ACTUALLY ONLINE on
      // this machine (offline members merely bound here never count — same
      // criterion as the server's 409 gate)
      uninstallWarnTitle: "Members still on this machine",
      // Two parameters with the number wedged mid-sentence (English pseudo-plural
      // "member(s)", Chinese measure word 「位」), so each language gets THREE
      // fragments and the key names carry the join order: 1 + name + 2 + count + 3.
      uninstallWarnBody1: "“",
      uninstallWarnBody2: "” still has ",
      uninstallWarnBody3:
        " member(s) online on it. Uninstalling now disconnects them — take the related members offline first. Proceed anyway?",
      uninstallWarnProceed: "Proceed anyway",
      // delete (DELETE /machines/{id}): no warden command is sent, but this is
      // NOT the cheap bookkeeping edit the old copy described. T-9cf8 made the
      // roster the authority over credentials: taking the machine off the
      // roster revokes its token on the very next request, and every agent
      // still pinned to it goes with it. The old copy ("this only removes the
      // machine's record from the list") would now be buying consent with an
      // inaccurate description of the consequence — the same defect this repo
      // already booked once, when an install gate promised it would not
      // interrupt service and then did. Consent obtained from a wrong
      // description is not consent, so the copy states the real cost.
      deleteConfirmTitle: "Confirm delete machine",
      deleteConfirmBodyLead: "Delete “",
      deleteConfirmBodyTail:
        "”? The machine can no longer connect, effective immediately, and any member still on it is disconnected too. Nothing installed on the machine is removed (that is “Uninstall”), and this cannot be undone — bringing it back means installing it again.",
      deleteConfirm: "Confirm delete",
      deleteBusy: "Deleting…",
      deleteError: "Delete failed",
      // ── runtime readiness (T-90be ⑤ + T-b36a): rendered WITH its age. The
      // server keeps stale capability values on the wire on purpose (they are
      // the only explanation for a worker parked on machine_unavailable), so
      // the UI's job is to show them without claiming they are current.
      runtimeStale: "stale",
      runtimeStaleHint:
        "This machine has not reported in a while, so this status may be out of date.",
      runtimeUnknown: "No status yet; if this persists, the OffiCraft software on this machine may be outdated and needs updating.",
      // ── per-runtime version columns (T-674d). The Runtimes column's ✓/✗
      // digest is gone; Claude and Codex each print their probed version. The
      // ✗ states it used to carry still have to be sayable, because for Codex
      // they are the reason placement refuses the machine — so "not installed"
      // and "signed out" are WORDS in the cell, never a silently missing version.
      runtimeNotInstalled: "not installed",
      runtimeNotInstalledHint:
        "This AI runtime is not installed on this machine, so members cannot be woken here.",
      runtimeNoVersion: "installed",
      runtimeNoVersionHint:
        "Installed, but its version could not be read.",
      runtimeLoggedOut: "signed out",
      runtimeTooOld: "too old",
      // ── hardware sample age (T-b36a). The server WITHHOLDS the numbers of an
      // expired sample, so cpu/ram/power fall back to a dash — the same dash a
      // machine that has never reported hardware shows. These two labels are
      // what keep those worlds apart on screen; only the second one is
      // actionable ("this box went dark", not "this box never spoke").
      hardwareStale: "stale",
      hardwareStaleHint:
        "This machine has not reported in a while, so the numbers are not shown.",
      // ── wrongly-typed hardware value (T-aad2). A THIRD reason this cell
      // is blank, and the one that used to be indistinguishable from "never
      // measured": the probe DID report, with a value the server cannot read
      // (a string where a number belongs). Kept separate from the stale mark
      // on purpose — stale means nobody has looked lately, this means the
      // reporter itself is broken, and they send you to different places.
      hardwareBad: "bad value",
      hardwareBadHint:
        "This machine reported values that cannot be shown. Make sure it is running the latest version.",
      // The machine-cell exclamation's hint, shown only on a proven failure.
      // "Stop all, then wake", never "restart": restarting members one at a
      // time keeps the old process that carries them running, so nothing changes.
      cutoverNotInEffectHint:
        "Not in effect: the members on this machine are still running in an environment started before the update. Stop every member on this machine, then wake those members again; nothing on the machine itself needs to change.",
    },
  },
  // ── Backup health (T-da06) — is the scheduled backup still producing
  // retreat points? Shared by BOTH surfaces: the always-mounted topbar
  // indicator and the monitor page's card. The PRIMARY sentence is always
  // derived from `code` (the reason* keys below); the server's `detail` is
  // shown only as secondary diagnostic text.
  // Signing-key rotation (T-62)
  signingKeys: {
    title: "Signing keys",
    intro:
      "Manage the keys used to issue logins, share links and external reply card links. Replacing a key does not affect anyone already logged in.",
    loading: "Loading…",
    signingBadge: "In use",
    retiredBadge: "Old key (still valid)",
    createdLabel: "Created",
    createdUnknown: "In use since before this was recorded",
    countLabel: (n: number) => `${n} key${n === 1 ? "" : "s"} in the ring`,
    rotateButton: "Create a new key",
    rotateHint:
      "Creates a new key and switches to it. Nobody is logged out, and it takes effect immediately.",
    removeButton: "Remove",
    removeConfirmTitle: "Remove this key?",
    removeConfirmBody:
      "Everything this key signed stops working the moment you confirm, with no grace period and no notice to anyone: credentials signed by it are refused, and the share links produced under it — file links and comparison links alike — and external reply card links break too.",
    removeConfirmWarden:
      "⚠️ Any machine that has not moved to the new key disconnects the moment you remove this one; an offline machine can only move once it comes back online. Make sure every machine has moved to the new key before removing.",
    removeConfirmCancel: "Cancel",
    removeConfirmOk: "Remove it",
    actionFailed: "That action did not go through, and the server gave no reason.",
    emptyState: "The keys could not be read.",
  },
  backupHealth: {
    title: "Backup health",
    // `unknown` is not a quieter `healthy` — it means "we cannot tell", and
    // the point of this ticket is that a missing retreat point must never look
    // like a present one.
    statusHealthy: "Backups are healthy",
    statusUnhealthy: "Backups are failing",
    statusUnknown: "Cannot tell",
    reasonNeverRan: "No scheduled backup has ever produced a retreat point.",
    reasonStale:
      "The newest scheduled backup is older than the failure threshold \u2014 the schedule may have stopped.",
    reasonFailed:
      "The most recent scheduled backup failed or was skipped, so no new retreat point was created.",
    reasonUnknown:
      "Whether you have a usable restore point cannot be determined right now. Please check again later.",
    reasonUnavailable:
      "The backup status could not be loaded from the server, so whether you have a retreat point is unknown.",
    newestLabel: "Newest scheduled backup",
    newestNever: "never",
    scheduleIntervalLabel: "Scheduled backup interval",
    scheduleUnavailable: "Not available",
    nextScheduledLabel: "Next scheduled backup (approx.)",
    nextScheduledUnavailable: "Not available",
    retentionLabel: "Retention per pool",
    retentionSummary: (count: number) => `Up to ${count} backups per pool`,
    retentionUnavailable: "Retention setting could not be read",
    retentionCleanupHint:
      "Backups above the limit are permanently deleted when the next backup finishes. Backups do not include attachments. When you move the server to another computer, copy officraft.db and officraft-attachments.db.",
    routinePoolLabel: "Scheduled and manual backups",
    preMigrationPoolLabel: "Pre-upgrade backups",
    poolInventoryUnavailable: "The backup list is not available",
    poolCount: (count: number) => `${count} currently stored`,
    poolEmpty: "No backups stored",
    showBackupList: "Show backup list",
    hideBackupList: "Hide backup list",
    oldestLabel: "Oldest",
    oldestUnavailable: "Time unavailable",
    backupTimeLabel: "Backup time",
    backupTimeUnavailable: "Time unavailable",
    backupTypeLabel: "Type",
    backupTypeScheduled: "Scheduled",
    backupTypeManual: "Manual",
    backupTypePremigration: "Pre-upgrade",
    serverVersionLabel: "Server version",
    serverVersionUnrecorded: "Not recorded",
    sinceLabel: "Failing for",
    failureThresholdLabel: "Failure threshold",
    failureThresholdHint:
      "The status changes to failing when the newest scheduled backup is older than this.",
    detailLabel: "Server diagnostic",
    ago: "ago",
    loading: "Loading\u2026",
  },
  settings: {
    title: "Settings",
    software: "System update & backup",
    security: "Security settings",
    homeGroupContext: "Context",
    homeGroupSystem: "System",
    homeGroupAppearance: "Appearance",
    homeGroupHelp: "Help",
    // Global context (T-a241): the boot / lifecycle documents are their own
    // Settings section now, no longer inside the role journal.
    globalContext: "Global context",
    roles: "Roles",
    params: "General settings",
    advanced: "Advanced settings",
    // ── theme management (T-16a1 P3b): moved here from the profile dropdown ──
    themeManage: "Theme",
    themeTabAppearance: "Appearance",
    themeTabLibrary: "Theme library",
    themeSchedule: "Switch by time of day",
    themeDialogTitle: "Theme settings",
    themeDialogClose: "Close",
    themeRestoreDefault: "Restore default",
    themeRestoreConfirm: "Restore the default appearance? Your custom themes are kept.",
    themeRestoreFailed: "Couldn't restore the default. Please try again.",
    themePick: "Theme",
    themeBgMotion: "Animation",
    themeBgMotionSub: "Background and avatars, this device only. Auto: still on touch devices, playing on computers",
    themeBgMotionAuto: "Auto",
    themeBgMotionPlay: "Play",
    themeBgMotionStill: "Still",
    themeScheduleSet: "Set",
    themeScheduleSetCustom: "Custom",
    themeSetSaveAs: "Save as set",
    themeSetSaveAsNew: "Save as new set…",
    themeSetUpdateNamedLead: 'Update "',
    themeSetUpdateNamedTail: '"',
    themeScheduleSaveRows: "Save time slots",
    themeScheduleSaveMore: "More ways to save",
    themeSetName: "Set name",
    themeSetRename: "Rename",
    themeSetExport: "Export set",
    themeSetDelete: "Delete set",
    themeSetImport: "Import set",
    themeSetImportNotJson: "This file is not a theme set file.",
    themeSetImportDup: "This set already exists.",
    themeSetImportMissingLead: "Missing themes:",
    themeSetImportMissingTail: ".",
    themeSetImportThemeInvalidLead: 'The theme "',
    themeSetImportThemeInvalidMid: '" in the file cannot be imported:',
    themeSetImportThemeTwice: "it is listed twice in the file",
    themeSetImportThemeLimitLead: "Importing would add",
    themeSetImportThemeLimitTail: "themes and go over the limit of 100 custom themes. Nothing was imported.",
    themeSetLimitReached: "You've reached the limit of 100 custom sets. Delete one first.",
    themeSetImportPartialLead: "The import did not finish:",
    themeSetImportPartialMid: ". Themes already added:",
    themeSetImportPartialTail: ".",
    themeSetGone: "This set no longer exists; it may have been deleted elsewhere.",
    themeSetsLoadFailed: "Couldn't load the sets. Reopen to try again.",
    themeScheduleStart: "Starts at",
    themeScheduleTheme: "Theme",
    themeScheduleAdd: "Add a time slot",
    themeScheduleRemove: "Remove this row",
    themeScheduleSave: "Save",
    themeScheduleErrorStart: "Fill in every start time.",
    themeScheduleErrorDuplicate: "Each start time must be different.",
    themeScheduleSaveFailed: "Couldn't save. Please try again.",
    themeColorsSection: "Colours",
    themeColorOpacity: "Opacity",
    themeColorFollows: "follows",
    themeColorPicker: "colour picker",
    themeWordingSection: "Wording",
    themeWordingHint:
      "Fill in a replacement to override interface wording; leave blank to keep the original.",
    themeWordingSearch: "Search wording…",
    themeWordingOverride: "replacement",
    themeWordingTag: "Wording",
    // ── fonts (T-16a1 P4): pick body / title font from a safe allowlist ──
    themeFontsSection: "Fonts",
    themeFontBody: "Body font",
    themeFontTitle: "Title font",
    themeFontDefault: "Default (theme font)",
    // ── avatars (T-16a1 P5): per-member-type avatar image upload ──
    themeAvatarsSection: "Avatars",
    themeAvatarsHint:
      "Upload a default avatar per member type and for the CEO; member types can also have one each for Idle, Waiting and Working (PNG / JPEG / WEBP / GIF, animated allowed, max 256 KB). An empty state shows the default; an empty default keeps the built-in avatar.",
    themeAvatarMember: "Staff avatar",
    themeAvatarOutsource: "Outsource avatar",
    themeAvatarOwner: "CEO avatar",
    themeAvatarOwnerHint: "A personal avatar set in the account menu (top right) is shown instead.",
    themeAvatarAssistant: "Assistant avatar",
    themeAvatarChoose: "Choose image",
    themeAvatarClear: "Clear",
    themeAvatarInvalid:
      "Invalid image — only a PNG / JPEG / WEBP / GIF file up to 256 KB is accepted.",
    // ── nav-tab icons ──
    themeNavIconsSection: "Navigation icons",
    themeNavIconsHint:
      "Upload an icon per nav tab (PNG / JPEG / WEBP, max 64 KB). Leave empty to keep the built-in icon.",
    themeNavOffice: "Office icon",
    themeNavReplies: "Replies icon",
    themeNavTasks: "Tasks icon",
    themeNavLore: "Lore icon",
    themeNavSharedDocs: "Collection icon",
    themeNavSecrets: "Secret icon",
    themeNavMonitor: "Monitor icon",
    themeNavIconInvalid:
      "Invalid image — only a PNG / JPEG / WEBP file up to 64 KB is accepted.",
    // ── outer-canvas background image (T-081b) ──
    themeCanvasBgSection: "Outer canvas",
    themeCanvasBgHint:
      "Upload an image to lay over the background colour (PNG / JPEG / WEBP, max 1 MB); leave empty for the plain colour. Tile and Sides only paint the canvas beside the content column, so they are invisible on phones, in narrow windows, and in the wide layout; Cover fills the whole window.",
    // Each image kind names its own cap and formats; none can reuse another's.
    themeCanvasBgInvalid:
      "Invalid image — only a PNG / JPEG / WEBP file up to 1 MB is accepted.",
    themeCanvasBg: "Canvas tile",
    themeCanvasBgMode: "How to lay it down",
    themeCanvasBgModeTile: "Tile — repeat over the whole canvas",
    themeCanvasBgModeSides: "Sides — one copy against each edge",
    themeCanvasBgModeCover: "Cover — one copy filling the whole window",
    themeCanvasBgModeHint:
      "Sides suits art that stands on its own (a tree either side); it is not mirrored, so draw a symmetric image if you want the two sides to face each other.",
    themeCanvasBgModeCoverHint:
      "Cover only shows through where this theme also gives the top bar / tab bar / content area translucent colours (#RRGGBBAA or rgba). Those sit under text, so the image's contrast against that text is this theme's own responsibility.",
    themeDeleteConfirmLead: 'Delete theme "',
    themeDeleteConfirmTail: '"? This cannot be undone.',
    themeSetDeleteConfirmLead: 'Delete set "',
    themeSetDeleteConfirmTail: '"? This cannot be undone.',
    currentVersion: "Current version",
    upToDate: "Up to date",
    updateNotConfirmed: "Latest version not confirmed yet",
    // Explicit check against GitHub's release pages (GET /api/release/check)
    checkUpdate: "Check for updates",
    checkingUpdate: "Checking…",
    checkUnknown:
      "Could not reach GitHub to check for updates — try again later",
    checkFailed: "The update check failed — try again",
    viewRelease: "View release",
    updateSettings: "Update settings",
    // ── software-update toggles (receive_beta / auto_update) ──
    receiveBeta: "Receive beta versions",
    autoUpdate: "Automatic updates",
    autoUpdateSub:
      "Upgrades automatically when a new version is out, then restarts itself.",
    updateCheckInterval: "Update check interval",
    updateCheckIntervalSub:
      "How often to check for a new version automatically (1–60 minutes). Check for updates always checks right away.",
    minutes: "minutes",
    announceFeatures: "Let the assistant tell me about new-version features",
    upgradeFailed: "Upgrade failed",
    upgradeRestarting:
      "Upgrading — the new version is installed and the server is restarting; this page will reload by itself.",
    upgradeTimeout:
      "The server did not come back with the new version — check the server log; the previous binary is kept as ocserverd.bak.",
    updateAvailable: "A newer version is available",
    upgrade: "Update to latest",
    catalogHash: "MCP catalog hash",
    developerMode: "Developer mode",
    developerModeSub:
      "When on, the boot documents in Global context can be edited and the member details show Initial prompt and Resume summary.",
    userPrefsSection: "User preferences",
    globalSection: "Boot",
    systemName: "System interaction",
    systemSub: "How the system works, read by every member at boot",
    customName: "User additions",
    customSub: "Custom content read by every member at boot",
    bootDocEditableTag: "editable",
    bootDocReadOnlyTag: "not editable",
    dutyHeading: "Duty",
    dutyNote:
      "Other members read this to decide what to bring to this role; it appears on the roster every member sees at boot.",
    userLanguageName: "User language",
    userLanguageSub:
      "The language members write to you in · follows the display language until you edit it",
    termGlossaryName: "Term glossary",
    bootName: "Boot steps",
    bootRuntimeClaude: "Standard",
    bootRuntimeCodex: "Codex",
    bootClaudeName: "Boot steps (Claude Code)",
    bootCodexName: "Boot steps (Codex CLI)",
    offboardName: "Stop",
    stopSection: "Stop",
    taskEventSection: "Task events",
    acceleratedStopName: "Accelerated stop",
    taskCloseoutName: "Task close-out",
    taskReassignPredecessorName: "Task reassignment · to the predecessor",
    taskTakeoverWithPredecessorName: "Task reassignment · to the successor",
    taskTakeoverWithPredecessorSub:
      "What a member is told when it takes over a reassigned task, whether or not someone worked on it before.",
    taskUnblockedName: "The task blocking yours is released",
    taskReadyForDoneName: "Your task is ready to be closed",
    bootDocSaveConfirmAcceleratedStop:
      "Save this accelerated-stop procedure? Every member asked to wrap up early reads this content, and reads it with only a short window left — it has to be finishable in that time.",
    bootDocSaveConfirmTaskEvent:
      "Save this task-event procedure? Every member notified of this event from now on reads this content.",
    bootDocNoteHistoryLead: "Version history keeps the last ",
    bootDocNoteHistoryTail:
      " versions, counted in SAVES rather than in time — a run of small saves pushes the older ones out. Sync to default is never affected and is always available.",
    bootDocSaveConfirmUserLanguage:
      "Save this User language document? Every member that boots after the save reads this content.",
    bootDocSaveConfirmBoot:
      "Save these boot steps? Broken boot steps stop members booting after this from coming online, with no error message anywhere. Check the preview before saving; if it does go wrong, open Default content in the version history and press Sync to default.",
    bootDocSaveConfirmSystem:
      "Save this system-interaction document? Every member that boots after the save reads this content.",
    bootDocSaveConfirmTermGlossary:
      "Save this term glossary? Every member that boots after the save uses it to read the OffiCraft terms you write.",
    bootDocSaveConfirmOffboard:
      "Save this Stop document? Every member stopped after this reads it, with nobody to ask and no time limit; the time-limited case reads the Accelerated stop document instead.",
    bootDocSaveConfirmAction: "Save",
    // The click-to-open heading of a stacked document (T-6278). Both boot
    // sequences start closed so the page shows both at once; the label is on
    // the ACTION, so it says what pressing does, not what the state is.
    docExpand: "Expand this document",
    docCollapse: "Collapse this document",
    historyBootSystemTitle: "System interaction · version history",
    historyUserLanguageTitle: "User language · version history",
    historyTermGlossaryTitle: "Term glossary · version history",
    historyBootClaudeTitle: "Boot steps (Claude Code) · version history",
    historyBootCodexTitle: "Boot steps (Codex CLI) · version history",
    historyBootOffboardTitle: "Stop · version history",
    historyAcceleratedStopTitle: "Accelerated stop · version history",
    historyTaskCloseoutTitle: "Task close-out · version history",
    historyTaskReassignPredecessorTitle:
      "Task reassignment · to the predecessor · version history",
    historyTaskTakeoverWithPredecessorTitle:
      "Task reassignment · to the successor · version history",
    historyTaskUnblockedTitle:
      "The task blocking yours is released · version history",
    historyTaskReadyForDoneTitle:
      "Your task is ready to be closed · version history",
    defaultBadge: "Default",
    docStatusSyncedBadge: "In sync with default",
    docStatusModifiedBadge: "Modified",
    edit: "Edit",
    doneEdit: "Done",
    cancel: "Cancel",
    reset: "Reset",
    editorPlaceholder: "Write in Markdown…",
    docReadOnlyHead: "Read-only (written by the program, not editable)",
    docActionFailed: "That did not go through — try again.",
    docOverCapLead: "Now ",
    docOverCapMid: " characters, over the limit of ",
    docOverCapTail: " — remove some before saving.",
    historyTitle: "Version history",
    historySub:
      "The last 3 revisions are kept; restoring overwrites the current content.",
    historyDeleteNote:
      "Version history covers edits to this document only; deleting the document itself keeps no history and cannot be restored here.",
    historyLoading: "Loading version history…",
    historyError: "Failed to load version history. Please try again.",
    historyEmpty: "No revisions retained yet",
    historyNoContent: "(was empty)",
    historyByLabel: "Edited by",
    historyRestore: "Restore this version",
    historyRestoreConfirmLead: 'Restore the version from "',
    historyRestoreConfirmTail:
      '"? The current content is overwritten, but is kept as a new revision.',
    historyRestoreConfirmAction: "Restore",
    historyRestoreError: "Restore failed. Please try again.",
    historySeedTitle: "Default content",
    historySeedNote: "The default content this document comes with.",
    historySeedRestore: "Sync to default",
    historySeedConfirm:
      "Sync to default? The current content will be overwritten.",
    historySeedConfirmAction: "Sync",
    historySeedUnavailable:
      "The default content cannot be read right now, so it cannot be shown or compared. Syncing to default still works.",
    historyBack: "Back to the version list",
    historyBlockedBadge: "Cannot restore",
    historyBlockedReasonLead: '"',
    historyBlockedReasonMid: '" is over the ',
    historyBlockedReasonTail:
      "-character limit and no shorter than what is stored now, so it cannot be restored.",
    historyOpen: "View this version",
    historyPaneLabel: "View mode",
    historyPaneContent: "Version content",
    historyPaneDiff: "Changes vs current",
    historyDiffNote:
      "Compared against the content stored on the server; unsaved edits in the editor are not included.",
    historyDiffPending:
      "The current content has not finished loading, so there is nothing to compare against yet.",
    historyVersionLabelLead: "This version (",
    historyVersionLabelTail: ")",
    historyActorLead: " (",
    historyActorTail: ")",
    historyCurrentLabel: "Current saved content",
    historyModalEmpty: "This version has no content.",
    historyModalDefaultContent: "The default content is empty.",
    historyVersionUnreadable:
      "This version's content cannot be read right now, so it cannot be shown or compared.",
    historyClose: "Close",
    historyRoleDefTitle: "Duty · version history",
    historyInsightTitle: "Insight · version history",
    historyGlobalTitle: "Global context · version history",
    historySopTitle: "SOP version history",
    historySopSub:
      "Only the SOP is versioned; edits to the purpose and the identifier fields keep no history. The last 3 revisions are kept, and restoring overwrites the SOP only.",
    historyManualSeedConfirm:
      "Sync to default? The whole manual (name, purpose, identifier fields, SOP and assignee) goes back to its default settings, overwriting the current edits.",
    historyField: {
      text: "Content",
      name: "Name",
      definition_md: "Duty",
      purpose: "Purpose",
      fields: "Fields",
      sop_md: "SOP",
      title: "Title",
      body: "Body",
    },
    loadError: "Failed to load settings. Please try again.",
    addRole: "Add role",
    addRoleName: "Role name",
    renameRole: "Rename role",
    addRoleSubmit: "Create",
    addRoleCancel: "Cancel",
    addRoleError: "Create failed. Check the role name.",
    customBadge: "Custom",
    deleteRole: "Delete",
    deleteRoleConfirmLead: 'Delete role "',
    deleteRoleConfirmTail:
      '"? Its staff members will be marked as departed and their chats kept as read-only history; its Duty and Insight will be deleted permanently.',
    deleteRoleConfirmAction: "Delete role",
    deleteRoleOnline: "A member is online — cannot delete",
    deleteRoleError: "Delete failed. Please try again.",
    paramsLoadError: "Failed to load settings. Please try again.",
    paramsSaveError: "Didn't save — try again",
    sessionTtl: "Your login lifetime",
    sessionTtlSub:
      "How long your browser login stays active before you need to log in again. Changes take effect the next time you log in.",
    agentTokenTtl: "Member login lifetime",
    agentTokenTtlSub:
      "How long login credentials for newly started staff and outsource members stay valid.",
    ttl12h: "12 hours",
    ttl24h: "24 hours",
    ttl7d: "7 days",
    ttl30d: "30 days",
    notice: "Claude first notice",
    noticeSub:
      "When a Claude conversation reaches this length, the member is asked to wrap up and hand over on its own (must be below the final notice).",
    handover: "Claude final call",
    handoverSub:
      "At this length the work is handed over right away, and the member is stopped once the Accelerated stop time runs out (40–90%).",
    codexNotice: "Codex first notice",
    codexNoticeSub:
      "Codex tidies a long conversation automatically; after this many tidy-ups the member is asked to wrap up and hand over on its own (must be below the final round).",
    codexHandover: "Codex final round",
    codexHandoverSub:
      "After this many tidy-ups, the work automatically continues in a fresh conversation.",
    monitoringRefresh: "Monitoring refresh interval",
    monitoringRefreshSub:
      "When things keep changing, the fastest the monitoring screen updates, in seconds (1–60).",
    seconds: "seconds",
    secondOne: "second",
    dueSoonLead: "Due-soon lead time",
    dueSoonLeadSub:
      "How long before its due date a task is marked as due soon (1 minute to 30 days). Each task can set its own on its card.",
    acceleratedGrace: "Accelerated stop deadline",
    acceleratedGraceSub:
      "How many seconds a member gets to wrap up after you press Accelerated stop (10–3600).",
    reassignHandoverTimeout: "Reassign handover timeout",
    reassignHandoverTimeoutSub:
      "After a task is reassigned, how long the previous outsource member may go without updating it before it is stopped; each update restarts the clock, and staff members are not affected. (60–86400 seconds)",
    wardenCredentialLifetime: "Machine login lifetime",
    wardenCredentialLifetimeSub:
      "How long a machine login credential is valid (1–400 days). Online machines renew automatically and pick up changes at their next check (about 15 minutes at most). Credentials already issued keep their original expiry. A machine that misses renewal must be reinstalled.",
    runtimeLoginCheckInterval: "Login check interval",
    runtimeLoginCheckIntervalSub:
      "While Claude or Codex is logged in, how often each machine checks that it still is (30–3600 seconds).",
    runtimeLoginRecheckInterval: "Logged-out recheck interval",
    runtimeLoginRecheckIntervalSub:
      "While Claude or Codex is logged out, how often each machine checks again (30–3600 seconds).",
    diskUsageInterval: "Disk usage interval",
    diskUsageIntervalSub:
      "How often OffiCraft measures the disk space it takes on each machine (600–86400 seconds, 10 minutes to 1 day).",
    logKeepDays: "Log retention",
    logKeepDaysSub:
      "OffiCraft's execution logs on the station and on every member machine start a new file each day; older files are kept this many days, then deleted (1–365 days).",
    logKeepDaysUnit: "days",
    rounds: "rounds",
    // T-ae38 (split again by T-30f1): one cap became many. Deleting from these
    // documents costs wildly different amounts — a role definition is a
    // standing description, an insight doc is append-only judgement calls — so
    // they no longer share one ruler.
    docCapDuty: "Duty size cap",
    docCapDutySub:
      "The most characters a role's Duty can hold (100–250000). Lowering it doesn't remove anything already written.",
    docCapInsight: "Insight size cap",
    docCapInsightSub:
      "The most characters a role's Insight can hold (100–250000). Lowering it doesn't remove anything already written.",
    docCapManualSop: "Task manual SOP size cap",
    docCapManualSopSub:
      "The most characters a task manual's SOP can hold (100–250000). Lowering it doesn't remove anything already written.",
    // T-c9b4: the wake snapshot's chat budget. Deliberately not folded into the
    // doc-cap wording above — both directions are now legal on both sides (owner
    // 2026-09-07 dropped every doc-cap floor to 100), but the numbers differ, and
    // so does the reason lowering is harmless: those caps guard STORED documents,
    // this budget guards a block repacked on every read.
    // T-8: backup retention N. The sub-label carries the two facts the integer
    // cannot — versions-not-days and per-pool-not-per-directory — because the
    // person who needs them is the one turning the knob.
    backupRetain: "Backups kept",
    backupRetainSub:
      "How many data backups to keep (1–20, counted in backups, not days). Backups do not include attachments. Scheduled and manual backups share one pool; pre-upgrade backups use the other. Each pool keeps up to this number, and backups over the limit are permanently deleted when the next backup finishes.",
    backupRetainUnit: "backups",
    backupInterval: "Backup interval",
    backupIntervalSub:
      "How often the database, without attachments, is backed up automatically (1 hour – 7 days). A shorter interval means more disk writes, and the backups kept reach less far back in time. If no scheduled backup lands for twice the interval, backup health shows a problem. Changes take effect within 15 minutes.",
    backupIntervalRange: "Backup interval must be a whole number between 1 hour and 7 days",
    // T-122 (+ the lore list, T-33): the three suggested-reply lists. One row
    // per box and not one shared row, deliberately — answering a reply card,
    // writing to a task in progress and asking the writer of a lore entry about
    // it are different conversations, so a sentence written for one is wrong in
    // another's box (owner ruling). An empty list is a legal value: that box
    // then shows no suggestion buttons at all.
    suggestedRepliesReplyCard: "Reply-card suggestions",
    suggestedRepliesTaskMessage: "Task-message suggestions",
    suggestedRepliesLoreMessage: "Lore-message suggestions",
    suggestedRepliesChat: "Chat suggestions",
    externalCardLook: "External reply card page",
    externalCardLookSub: "The background and colours the other person sees when they open the link",
    externalCardLookTheme: "Follow the theme",
    externalCardLookPastel: "Pastel",
    suggestedReplyPlaceholder: "e.g. Got it, go ahead",
    suggestedReplyAdd: "Add a sentence",
    suggestedReplyRemove: "Remove this sentence",
    suggestedReplyMoveUp: "Move up",
    suggestedReplyMoveDown: "Move down",
    // owner rc-76ab62ceb3ff: over the cap is REFUSED with a reason, never
    // silently shortened — which is why the input carries no maxLength (the
    // browser would cut a paste with no notice). The text stays, this line
    // explains, and nothing is sent.
    suggestedRepliesTooLong: (len: number, max: number) =>
      `This sentence is ${len} characters, over the ${max} limit. Shorten it to save — nothing is cut for you, and nothing is stored.`,
    suggestedRepliesFull: "That is 20 sentences, the maximum. Remove one to add another.",
    chatBudget: "Wake chat budget",
    chatBudgetSub:
      "How many characters of recent chat a member brings back when it starts again (1000–13000). Lowering it only means fewer messages come back.",
    // T-119: the step-note cap. The sub-label has to carry the two things the
    // integer cannot — that it may be lowered, and that it governs the step
    // note alone — because both are what the person turning the knob will
    // otherwise get wrong.
    loreCapRole: "Member lore size cap",
    loreCapRoleSub:
      "How many characters of member lore each member reads when it starts. An entry that doesn't fit is skipped whole, with no error message.",
    loreCapManual: "Task manual lore size cap",
    loreCapManualSub:
      "How many characters of task lore a member reads along with a task manual. Counted separately from member lore.",
    loreCapTitle: "Lore title size cap",
    loreCapTitleSub:
      "The longest title a lore entry may have. A longer one is not saved at all; entries already saved are untouched.",
    loreCapBody: "Lore body size cap",
    loreCapBodySub:
      "The longest body a lore entry may have. A longer one is not saved at all; entries already saved are untouched.",
    durationUnit: "unit",
    secretCardUnretrievedTtl: "Secret card: time to retrieve",
    secretCardUnretrievedTtlSub:
      "After you provide a value, the member has this long to retrieve it (1 minute to 30 days); if it isn't retrieved in time, the value is deleted and the card lapses. Only affects values provided later.",
    secretCardUnretrievedTtlRange: "Time to retrieve must be a whole number between 1 minute and 30 days",
    secretCardRetention: "Secret card: kept after retrieval",
    secretCardRetentionSub:
      "How long a value stays after the member first retrieves it, during which it can be retrieved again (0 seconds to 1 day). It is deleted when time runs out; 0 deletes it at the first retrieval.",
    secretCardRetentionRange: "Kept after retrieval must be a whole number between 0 seconds and 1 day",
    stepNoteCap: "Task step note size cap",
    stepNoteCapSub:
      "The most characters one task step's note can hold. Lowering it doesn't remove anything already written.",
    docUsage: "Used",
    chars: "characters",
    // ── Verified-save read-back (T-1c2e; lives in the software-update view
    // after the rework: secrets show only set/unset, never the plaintext, and
    // the auto-update switch verifies a save by reading the value back) ──
    configSecretSet: "Set",
    configValueUnset: "Not set",
    configSaving: "Saving…",
    configSaved: "Saved",
    // Covers both failure shapes (rejected write / verify read-back failed) —
    // never asserts what the server stored, only the UI's honest facts.
    configSaveFailed:
      "Not saved — the previous value has been restored; try again",
    manuals: "Task manuals",
    manualsLoadError: "Failed to load task manuals. Please try again.",
    manualsEmpty: "No task manuals yet — add the first one below",
    addManual: "Add task manual",
    addManualName: "Display name (e.g. Review PR)",
    addManualSubmit: "Create",
    addManualCancel: "Cancel",
    addManualError: "Creation failed. Check the display name and try again.",
    deleteManual: "Delete",
    deleteManualConfirmLead: "Delete the task manual “",
    deleteManualConfirmTail:
      "”? Its definition and SOP are removed with it and cannot be restored.",
    deleteManualConfirmAction: "Delete",
    deleteManualOpenTasks:
      "This task manual still has open tasks — let them finish before deleting",
    deleteManualError: "Delete failed. Please try again.",
    manualTabDefinition: "Task definition",
    manualDisplayName: "Display name",
    manualDisplayNamePlaceholder: "A readable name (blank shows the internal ID)…",
    manualQ1: "What is this task?",
    manualQ1Hint:
      "The member handling intake reads this to decide whether an incoming request becomes a task of this kind.",
    manualQ1Placeholder: "Describe what this task manual is for…",
    manualQ2: "What information is needed?",
    manualQ2Hint:
      "Information needed before work starts. Mark one as the 🔑 identity key, and later messages with the same value (say, the same PR link) join the same task instead of opening a new one.",
    manualQ3: "How is it done?",
    manualEditSectionLead: "Edit “",
    manualEditSectionTail: "”",
    manualEmptyHint: "Not filled in yet",
    manualFieldNamePlaceholder: "Field name",
    manualFieldRequired: "Required",
    manualFieldOptional: "Optional",
    manualFieldKey: "🔑 Identity key",
    manualAddField: "Add field",
    manualRemoveField: "Remove field",
    manualNoFields: "No fields defined yet",
    manualSaveError: "Save failed. Please try again.",
    assigneeTitle: "Assigned executor",
    assigneeSummarySub: "Assigned executor · handles every task on this manual",
    assigneeHint:
      "Who executes tasks on this manual — a member, or outsource (model, effort and copies are set here; the server does the assigning).",
    assigneeUnset: "Not set",
    assigneeKindMember: "Member",
    assigneeKindOutsource: "Outsource",
    assigneeToggleMember: "Pick a member",
    assigneeToggleOutsource: "Outsource",
    assigneeModelLabel: "Model",
    assigneeModelPlaceholder: "Model (blank = default)",
    assigneeEffort: "Effort",
    assigneeMachineLabel: "Machine",
    assigneeMachineIdle: "Idle",
    assigneeMachineBusy: "Busy",
    assigneeMachineOffline: "Offline",
    assigneeMachineUnset: "No machine chosen",
    assigneeMachineNote:
      "Outsource members on this task manual wake on the chosen machine and nowhere else. While no machine is chosen, or the chosen one is offline, none is woken \u2014 the reason is shown on the outsource member.",
    assigneeCopies: "Hire count",
    assigneeCopiesDecrease: "Decrease",
    assigneeCopiesIncrease: "Increase",
    assigneeUnlimited: "Unlimited",
    assigneeClear: "Clear setting",
    assigneeNoMembers: "No members available",
    manualPlanningSection: "Task planning",
    manualSuggestedRepliesSection: "Suggested replies",
    manualSuggestedRepliesSub: "Sentences you can drop in with one tap when answering a reply card about this kind of task, messaging on one, or chatting with the outsource member on one.",
    manualSuggestedRepliesEmpty: "This task manual has no sentences of its own yet.",
    manualSuggestedRepliesLoadError: "The suggested replies failed to load.",
    manualSuggestedRepliesRetry: "Reload",
    manualSuggestedRepliesSaveError: "The suggested replies were not saved; the screen shows the server's content again.",
    manualSuggestedRepliesDismiss: "Dismiss",
  },
  channelJoin: {
    errorAnswerAltered: "The station's answer failed verification; it may have been altered on the way.",
    errorUnreachable: "Can't reach the station through the encrypted channel; check the connection and try again.",
    errorOther: "The station did not complete the sign-in.",
    errorJoinedInAnotherTab: "This browser is already signed in from another tab. Reload this page.",
    statusUnreadable: "Couldn't read the station's sign-in status.",
    noRecord: "This station cannot join a new browser by password yet (for example, the Owner has not signed in with the password since the upgrade). Sign in with the password once on a browser that has already joined; after that you can join here by password.",
    enforceOff: "This station does not need a join right now. Reload the page and sign in.",
    reload: "Reload",
    disabled: "This station cannot join a browser by password right now, and signing in does not change that. On the server host, look at the server's startup log; the Encrypted channel section of Troubleshooting and FAQ in the user guide says what to do.",
    passkeyErrorExpired: "The passkey request expired before it was confirmed; try again.",
    passkeyErrorAddress: "Passkeys can't be used at this address; open the console at the address where the passkey was added, or use the password.",
  },
};
