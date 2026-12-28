import type { Effort } from "../../types";

export const zh = {
  user: "CEO（你）",
  common: {
    // 卡片 label:value 列沒有值時寫這個（owner：沒有值就顯示「-」）。
    emptyValue: "-",
    apply: "套用",
    cancel: "取消",
    filterButton: "篩選",
    filterDone: "完成",
    filterAppliedLead: "已套用",
    filterAppliedTailOne: "個條件",
    filterAppliedTailMany: "個條件",
    textShowAll: "展開全文",
    infoAboutLead: "關於 ",
    infoAboutTail: "",
    textShowLess: "收起",
  },
  // ── 逐行比對（components/DiffView）——版本紀錄的差異呈現 ──
  aiTools: {
    title: "透過 MCP 連接 OffiCraft",
    group: "整合",
    connected: "已連接的工具",
    read: "讀取",
    kinds: { chat: "對話", reply_cards: "請示卡", files: "附件", tasks: "任務進度" },
    write: "寫入",
    covers: (things: string[]) => things.join("、"),
    canTalkTo: "可以跟誰說話",
    allMembers: "全部成員，包含之後加入的",
    noMembers: "沒有選成員",
    allOutsource: "所有外包",
    saveError: "沒有存好，請再試一次。",
    address: "連接網址",
    addressHint: "加到 Claude 這類 AI 工具的連接器，登入方式選 OAuth，再回到 OffiCraft 按「允許」。網址不含鑰匙。",
    copy: "複製網址",
    copied: "已複製",
    copyError: "複製失敗，請手動選取網址。",
    empty: "還沒有連接的工具。",
    lastUsed: (at: string | null) => (at === null ? "還沒使用過" : `上次使用 ${at}`),
    disconnect: "中斷連接",
    disconnectError: "中斷失敗，請再試一次。",
    loadError: "讀不到連接清單，請再試一次。",
  },
  // 主人透過 AI 工具（/mcp）說的話與回答的請示卡
  viaMcp: {
    message: (tool: string) => `透過 MCP（${tool}）`,
    answer: (tool: string) => `透過 ${tool}（MCP）回答`,
  },
  mcpConsent: {
    pageTitle: "允許連接",
    unnamedTool: "未命名的工具",
    title: (tool: string) => `允許「${tool}」代表你跟成員說話？`,
    read: "讀取",
    write: "寫入",
    members: "成員",
    allMembers: "全部，包含外包",
    noteLead: "讀到的內容會經過它的伺服器。允許後會回到 ",
    noteTail: "，之後可在設定修改。",
    allow: "允許",
    deny: "不允許",
    failedTitle: "沒有連接",
    badRequest: "這個連接請求不完整或已失效，請回到原本的工具重新連接。",
    failed: "發生錯誤，請再試一次。",
    retry: "再試一次",
  },
  diff: {
    ariaLabel: "逐行比對",
    beforeLabel: "先前版本",
    afterLabel: "目前內容",
    // +/- 記號的可讀名稱：顏色以外的第二條線索。
    addedLine: "新增的行",
    removedLine: "刪除的行",
    contextLine: "未變更的行",
    noChanges: "這兩個版本的內容完全相同",
    // 顯示方式：單欄（預設，上下對照）／兩欄對照。owner 2026-07-31 明確挑了
    // 單欄當預設——中文長句在兩欄裡會被擠窄。
    viewLabel: "比對方式",
    viewUnified: "單欄",
    viewSplit: "兩欄對照",
    // 「不摺疊」要說出來：這個介面以前會把離變更較遠的未變更內容摺起來，
    // 記得舊行為的人需要被告知它現在整份顯示。
    wholeDocNote: "整份顯示（不摺疊）",
    // 標題可以點的時候用的說明。owner 2026-09-03 c-944088dceab0：「兩份應該
    // 都要是連結」——存的一直是兩個指標，但畫面上點不進去，這一句是那個入口。
    openSide: (label: string) => `單獨打開「${label}」`,
    tooLargeLead: "內容太長，無法逐行比對（",
    tooLargeTail: " 行）。",
  },
  // ── 分享（components/ShareLinkButton）：檔案與比較的 ?sig= 連結 ──
  // 失敗兩句一定要有：沒拿到或沒複製成功的畫面不可以長得跟成功一樣。
  share: {
    button: "分享",
    titleLead: "分享「",
    titleTail: "」",
    hint: "任何取得此連結的人皆可檢視，無須登入。",
    hintThisComputer: "此連結僅能在這台電腦上開啟。",
    linkLabel: "分享連結",
    copy: "複製連結",
    copied: "已複製",
    mintFailed: "無法產生連結",
    copyFailed: "複製連結失敗",
    qr: "QR Code",
    back: "返回",
    close: "關閉",
  },
  // ── 即時連線中斷提示（components/ConnectionBanner）──
  // 這條橫幅存在的理由只有一個:連線死掉的畫面跟「沒有新消息」的畫面長得一模
  // 一樣。使用者不會知道自己正在看一份凍結的快照(owner 2026-08-21 轉來的回報:
  // 「要 refresh page 才會更新」)。所以斷線這件事一定要說出來,而且要說出後果
  //(畫面可能不是最新的),不是只說「連線中」。
  connection: {
    lostTitle: "即時更新已中斷",
    lostBody: "正在自動重新連線，畫面上的內容可能不是最新的。",
    reload: "重新整理",
    ariaLabel: "即時連線狀態",
  },
  buildUpdate: {
    title: "控制台有新版本",
    body: "站台已更新，重新整理後才會套用。",
    reload: "重新整理",
    ariaLabel: "控制台版本狀態",
  },
  nav: {
    office: "辦公室",
    officeUnread: "有未讀訊息",
    replies: "請示",
    tasks: "任務",
    // 傳承 (T-33) — 任務右邊、監控左邊。它讀的是「上一輪學到的東西」,離任務
    // 最近,所以排在任務旁邊而不是被塞進設定。
    lore: "傳承",
    sharedDocs: "收藏",
    secrets: "密鑰",
    monitor: "監控",
    // 左上 OffiCraft 字樣(回首頁按鈕)的 title
    home: "回首頁",
  },
  // ── 使用說明(產品說明書)──
  guide: {
    title: "使用說明",
    loadError: "載入使用說明失敗，請稍後重試",
    empty: "還沒有說明頁",
  },
  // ── 傳承 ──
  // 帶數字的句子由 i18n/compose.ts 用這裡的片段拼起來；dict 的 function leaf
  // 主題包改不到。
  lore: {
    title: "傳承",
    loadError: "載入傳承失敗，請稍後重試",
    // 下面四個鍵另一份開著的主題包也覆寫了，沒用到也不要刪或改名。
    empty: "還沒有任何傳承",
    groupPinned: "置頂",
    entryIdCopied: "已複製",
    messageSent: "已送出",
    emptyFiltered: "沒有符合篩選條件的傳承",
    // 一顆狀態徽章 + 點開的小選單
    stateMenuLabel: "變更狀態",
    typeMenuLabel: "變更類型",
    backToDirectory: "傳承目錄",
    directoryIdLabel: "條目編號",
    directoryIdOnly: "這裡只找條目編號（例如 L-212）；要用標題找，先進到一段裡",
    dirNotFoundLead: "找不到 ",
    dirNotFoundTail: "",
    highlightMissingLead: "",
    highlightMissingTail: " 不在目前的篩選結果裡（已失效的條目要勾「已失效」才會列出）",
    sectionMissing: "找不到這一段",
    dirSectionGoneLead: "",
    dirSectionGoneTail: " 所在的段落已經不在了（成員已離開或手冊已刪除）",
    highlightFailedLead: "載入更多條目失敗，還沒找到 ",
    highlightFailedTail: "；往下捲可以再試一次",
    statePinned: "置頂",
    stateActive: "生效中",
    stateRetired: "已失效",
    actionRetire: "失效",
    actionActivate: "生效",
    actionPin: "置頂",
    scopeUnknown: "未知範圍",
    openManualLabel: "開啟任務手冊",
    copyEntryIdLabel: "複製條目編號",
    authorLabel: "撰寫人",
    messageAuthor: "傳訊息給撰寫人",
    effectiveLabel: "生效期",
    retireReasonLabel: "失效理由",
    // 適用範圍徽章與選單
    scopeChangedMid: " 的適用範圍改成「",
    scopeChangedTail: "」",
    scopeMenuLabel: "適用範圍",
    scopeManualLead: "任務：",
    scopeAgentLead: "建立者：",
    scopeEveryone: "所有人",
    scopeTagDefault: "預設",
    scopeTagCurrent: "目前",
    // 狀態、類型、適用範圍改了先暫存，按「儲存變更」才送出
    stagedBarLabel: "未儲存的變更",
    stagedChangesTailOne: " 項變更還沒儲存",
    stagedChangesTailMany: " 項變更還沒儲存",
    stagedDiscard: "全部捨棄",
    stagedSave: "儲存變更",
    stagedRevertToLead: "還原為「",
    stagedRevertToTail: "」",
    stagedSaving: "儲存中…",
    stagedLeaveConfirm: "有未儲存的變更，離開會丟掉它們。確定要離開嗎？",
    stagedLeaveBlocked: "儲存中，完成後才能離開",
    stagedFailedLead: "沒有成功：",
    stagedReasonOpen: "（",
    stagedReasonClose: "）",
    stagedSavedRereadFailed: "已儲存，但重新讀取失敗，請重新整理頁面",
    // 目錄頁請特助整理傳承的按鈕
    cleanup: "整理傳承",
    cleanupAboutLead: "把累積的傳承整理進大家固定會讀的文件，並停用不再需要的。",
    cleanupAboutTail: " 會先請你核可，才會修改。",
    cleanupNoLore: "還沒有傳承，無法整理",
    cleanupNoAssistant: "名冊上沒有特助，無法整理",
    cleanupAction: "整理傳承",
    cleanupNextTail: " 會先請你決定範圍，修改前也會再請你核可。",
    cleanupUnchanged: "傳承沒有變動",
    // 篩選列
    clearFilters: "清除篩選",
    filterDialogTitle: "篩選傳承",
    idSearchLabel: "編號或標題",
    loreTypeInstructionConflict: "指示衝突",
    loreTypeInstructionSupplement: "指示補充",
    loreTypeOwnerDecision: "Owner 決策",
    loreTypeOwnerPreference: "Owner 偏好",
    loreTypeOther: "其他",
    filterTypeNoun: "類型",
    filterTypeAll: "所有類型",
    filterStateNoun: "狀態",
    filterStateAll: "所有狀態",
    // 每一段的標題列：所有人、每位成員、每本任務手冊
    kindEveryone: "所有人",
    kindStaff: "正職成員",
    kindOutsource: "外包成員",
    kindManual: "任務手冊",
    entryCountTailOne: " 筆",
    entryCountTailMany: " 筆",
    listedCountOne: "筆傳承",
    listedCountMany: "筆傳承",
    charsTail: " 字",
    everyoneReadByAll: "・每位成員都會讀",
    droppedTail: " 筆讀不到",
    allFit: "全部讀得到",
    sectionLoadError: "這一段載入失敗，收合再展開可以重試",
    sectionEmpty: "這一段沒有要顯示的傳承",
    // 段落頁上方用量條下的說明
    // 讀不到的條目縮成一列
    droppedTag: "讀不到",
    // 條目卡片收合成一列、再展開
    collapseEntry: "收合",
    expandEntry: "展開",
    // 卡片右上的動作
    actionEdit: "編輯",
    // 就地編輯
    editTitleLabel: "標題",
    editBodyLabel: "內容",
    editCancel: "取消",
    editSave: "儲存",
    editSaving: "儲存中…",
    editTitleBlank: "標題不能空白",
    editOverCap: "超過字數上限",
    loadingMore: "載入中…",
    // 動作失敗要看得見(403 也是)——不要靜靜失敗
    actionFailed: "這個動作沒有成功，請稍後再試",
    forbidden: "你沒有權限做這個動作",
  },
  sharedDocs: {
    loadFailed: "讀不到收藏，請稍後再試",
    empty: "收藏裡還沒有項目",
    listedCountOne: "個項目",
    listedCountMany: "個項目",
    add: "新增",
    uploadFile: "上傳檔案",
    addLink: "新增連結",
    linkUrlPlaceholder: "https://",
    linkNamePlaceholder: "名稱（留空就從網址取）",
    copyIdLabel: "複製完整檔案 ID",
    idCopied: "已複製",
    delete: "永久刪除",
    deleteConfirmLead: "要永久刪除「",
    deleteConfirmTail: "」嗎？檔案與所有版本都會刪除，無法復原。",
    cancel: "取消",
    actionFailed: "這個動作沒有成功，請稍後再試",
    back: "收藏",
    notFound: "找不到這個檔案",
    updatedLead: "最後修改：",
    editContent: "編輯內容",
    uploadVersion: "上傳新版本",
    editUnavailable: "這種檔案不能在網頁上編輯",
    editInfo: "編輯名稱與說明",
    editLink: "編輯連結",
    nameLabel: "名稱",
    descriptionLabel: "說明",
    editHintLead: "下載後在電腦上修改，再用「",
    editHintTail: "」換上去。",
    uploadVersionUnavailable: "連結的網址請用「編輯連結」修改",
    createdByLabel: "建立者",
    updatedLabel: "最後更新",
    kindMismatchImage: "這份是圖片，新版本也要是圖片",
    kindMismatchFile: "這份不是圖片，不能換成圖片；圖片請另外上傳成一份新檔案",
    versions: "版本紀錄",
    download: "下載",
    tooLarge: "這份文字檔太大，無法直接顯示。",
    tooLargeToEdit: "這份檔案太大，無法在網頁上編輯",
    binary: "這個檔案無法在這裡顯示。",
    fileLabel: "檔案",
    urlLabel: "網址",
    save: "儲存",
    replaceTitle: "上傳新版本",
    versionsNote: "系統保留最近 3 個舊版本；還原會把舊版本換回來，目前的內容會存成新的一筆紀錄。",
    versionsCurrentUrl: "目前的網址",
    versionsEmpty: "沒有更早的版本",
    versionsLoading: "讀取中…",
    versionsLoadError: "讀不到版本紀錄，請稍後再試",
    rename: "改名",
    editDescription: "修改說明",
    descriptionPlaceholder: "加上說明",
  },
  secrets: {
    loadFailed: "讀不到密鑰，請稍後再試",
    empty: "還沒有任何密鑰",
    colNote: "備註",
    colUpdated: "最後更新",
    colLastAccessed: "最後存取",
    copyIdLabel: "複製密鑰 ID",
    idCopied: "已複製",
    add: "新增",
    listedCountOne: "把密鑰",
    listedCountMany: "把密鑰",
    createTitle: "新增密鑰",
    editTitle: "編輯密鑰",
    nameLabel: "名稱",
    valueLabel: "值",
    showValue: "顯示內容",
    hideValue: "隱藏內容",
    noteLabel: "備註",
    notePlaceholder: "給 AI 看的使用注意事項（選填）",
    valueKeepPlaceholder: "留空＝保留原本的值",
    save: "儲存",
    cancel: "取消",
    edit: "編輯",
    delete: "刪除",
    deleteConfirmLead: "要刪除「",
    deleteConfirmTail: "」嗎？刪除後無法復原。",
    deleteConfirm: "刪除",
  },
  notifications: {
    dismiss: "關閉提示",
    title: "開啟通知",
    description: "有新訊息或需要你決定的請示時，會通知這台裝置。",
    enable: "開啟通知",
    enabled: "此裝置已開啟通知",
    disable: "關閉通知",
    unsupported: "這個瀏覽器不支援推播通知。",
    denied: "通知權限已被封鎖，請在瀏覽器設定中允許 OffiCraft 通知。",
    failed: "通知設定失敗，請稍後再試。",
    contactRequired: "請先在個人選單的「通知信箱」填入通知信箱。",
  },
  // ── 任務頁(M3 任務卡)──
  // ── 提醒：聊天室上方與任務卡右上角的鬧鐘清單 ──
  reminders: {
    title: "提醒",
    openLabel: "查看這位成員的提醒",
    add: "新增提醒",
    close: "關閉提醒",
    empty: "還沒有提醒",
    openTaskLabel: "查看這個任務的提醒",
    bodyLabel: "內容",
    bodyPlaceholder: "到時候要提醒什麼？",
    dateLabel: "日期",
    create: "新增",
    save: "儲存",
    delete: "刪除",
    saveError: "沒有存成功，請稍後再試",
    pastError: "請選一個還沒到的時間",
    edit: "修改提醒",
    deleteConfirm: "確定刪除這個提醒？刪掉之後不會再通知，也無法復原。",
    deleteError: "沒有刪除成功，請稍後再試",
    leftLead: "",
    leftTail: "後",
    leftDayOne: "天",
    leftDayMany: "天",
    leftHourOne: "小時",
    leftHourMany: "小時",
    leftMinute: "分鐘",
    leftMinuteAfterHour: "分",
    leftSoon: "即將提醒",
    countLead: " · 共 ",
    countTail: " 個",
  },
  tasks: {
    openTitle: "未結案",
    closedTitle: "已結案",
    // 空狀態 ×2(SPEC §2.3 指定文案)
    emptyNone: "目前沒有任務",
    emptyFiltered: "沒有符合篩選條件的任務",
    listedCountOne: "個任務",
    listedCountMany: "個任務",
    loadError: "載入任務失敗，請稍後重試",
    loadingMore: "載入中…",
    // 篩選列(任一生效顯「清除篩選」)
    filterIdLabel: "任務編號",
    clearFilters: "清除篩選",
    filterDialogTitle: "篩選任務",
    // 「所有人」→「所有負責人」(T-17be): 這顆篩的是 executor,但「所有人」在中文
    // 有兩讀 ——「所有的人」與「所有權人(owner)」——「所有」本身就是所有權的
    // 意思,而這個座艙裡真的有 owner 這個角色,兩讀都講得通。補上被篩的名詞就
    // 消歧義,也跟隔壁 filterExecutorNoun:「負責人」對齊。
    // 同類掃描過 en/xian,兩者都不動:en「Everyone」沒有所有權那一讀;
    // xian「眾人」的「眾」只有「多」的意思,也沒有。歧義是中文「所有」這個詞
    // 特有的,不是這三顆 key 共有的毛病 —— filterTypeAll/filterStatusAll 的
    // 「所有手冊」「所有狀態」同理:後面已經接了被篩的名詞,本來就不會誤讀。
    filterExecutorAll: "所有負責人",
    filterTypeAll: "所有手冊",
    filterStatusAll: "所有狀態",
    filterDueAll: "所有",
    // 多選摘要用的量詞 — 選 2 項以上時顯「量詞 · N」(T-be18)
    filterExecutorNoun: "負責人",
    filterTypeNoun: "手冊",
    filterStatusNoun: "狀態",
    // 頁首到期單選（radiogroup）的無障礙名稱，不是多選摘要的量詞
    filterDueNoun: "到期",
    filterDueOverdue: "已逾期",
    filterDueSoon: "快到期",
    // 非 404 的失敗:根本沒問到,所以不能說「找不到」。
    idUnreached: (id: string) =>
      `暫時無法確認「${id}」是否存在，請稍後再試。`,
    outsource: "外包",
    unassigned: "未指派",
    adhoc: "自由代辦",
    // 這些值是內建任務類型早期出貨的中文原名（舊站台的資料仍存這個）；
    // 現在 server 出貨的是 en.ts 那一格的英文名稱（assets.go）。taskTypeLabel
    // 只在存的名稱仍是其中一個出貨原名時才換成目前語系的這一格。
    builtinTypeName: {
      roleDesign: "建立／修改角色",
      taskManualDesign: "建立／修改任務手冊",
      remoteAccess: "開放遠端連線",
      diskCleanup: "清理磁碟",
      loreCleanup: "整理傳承",
    },
    // 卡頭 label column(T-705e):欄名等寬對齊,值以 chip 呈現。☑ #任務編號
    // 徽章移居徽章列(v2),不再帶欄名。
    assigneeLabel: "負責人",
    creatorLabel: "建立者",
    keyLabel: "識別鍵",
    // 舊任務無建立者資料 → 顯示「—」不可點
    // 任務類型列(齒輪)點了跳該類型的設定頁
    typeSettingsLink: "開啟任務手冊設定",
    // 負責人／建立者列點了開對應聊天視窗、輸入框帶 [任務編號] 前綴
    messageAssignee: "傳訊息給負責人",
    messageCreator: "傳訊息給建立者",
    // 前任列(T-ba04 轉派交接)：轉派後任務卡顯示「前任」給接手人交接對話
    previousAssigneeLabel: "前任",
    messagePreviousAssignee: "傳訊息給前任",
    // 八態(SPEC 核心名詞;文案照 spec,不用 mockup 的「等我核可/等待外部事件」)
    status: {
      not_started: "尚未執行",
      in_progress: "進行中",
      waiting_owner: "待我回覆",
      waiting_external: "等待外部",
      ready_for_done: "可結案",
      done: "已完成",
      terminated: "已放棄",
      duplicated: "重複",
    } as Record<string, string>,
    // 轉派中 LOCK 疊加徽章(T-9ca5):與 status 正交 —— 被轉派的任務保有推導狀態
    // 之餘,額外掛此標。reassigning 已不再是 status 值。
    lockReassigning: "轉派中",
    // 優先權四級(凍結 = 最低 + 暫停推進)
    priority: {
      high: "高",
      mid: "中",
      low: "低",
      frozen: "凍結",
    } as Record<string, string>,
    // 節點狀態(時間軸圖示的名稱)
    stepStatus: {
      pending: "待辦",
      in_progress: "進行中",
      done: "完成",
      waiting_owner: "待我回覆",
      // 等待外部:與任務層 status.waiting_external 同詞,兩層才讀成同一件事。
      waiting_external: "等待外部",
      // re-plan 凍結的已答卡節點(T-1aea):終態、灰階、只留問答史料
      superseded: "已取代",
    } as Record<string, string>,
    // 頭部:進度用 server 算好的 progress_done/total(SPEC §3.1);文案照
    // mockup「步驟 N/M」(owner 2026-07-13)
    progressLabel: "步驟",
    elapsedLabel: "已歷時",
    // 步驟時間膠囊的說明：「開始前等了 12 分鐘」「工作了 3 小時 5 分鐘」
    stepWaitedLead: "開始前等了",
    stepWaitedTail: "",
    stepWorkedLead: "工作了",
    stepWorkedTail: "",
    // 卡片預設摺疊;點整張卡切換展開(手機版重構 2026-07-17,chevron 已移
    // 除)——此兩句是卡片(role=button)的 aria-label
    expandCard: "展開工作流程",
    collapseCard: "收合工作流程",
    // 工作流程時間軸
    workflow: "工作流程",
    workflowDone: (done: number, total: number) => `${done}/${total} 完成`,
    descTitle: "任務描述",
    parallel: (n: number) => `同時進行 · ${n} 項並行`,
    // 過渡態(SPEC §3.1):外包未指派 → 等待指派;有執行者但零節點 →
    // 「等待 ○○ 建立 Steps」(○○ = 負責人顯示名,owner 核定 2026-07)
    waitingAssign: "等待指派",
    planningByLead: "等待",
    planningByTail: "建立 Steps",
    stepsLoading: "載入中…",
    stepsLoadError: "工作流程載入失敗",
    stepsRetry: "重試",
    // 等待外部:標籤而已 —— waiting_reason 本身是 agent 寫的自由文字(常帶
    // **粗體** / `反引號`),必須走 <Markdown> 渲染。所以這裡不能再是
    // `等待中 · ${reason}` 那種把內文一起吃進模板的形狀,否則前綴會被送進
    // markdown parser。分隔號 · 在 JSX 裡當字面量(同 tasks.progress 那行)。
    waitingLabel: "等待中",
    // T-cc3e:步驟備註 —— 這一步做到哪、下一步接什麼。同 waitingLabel,這裡
    // 只是標籤;備註本身是 agent 寫的自由文字(常帶 markdown),走 <Markdown>。
    stepNoteLabel: "備註",
    // T-e5b1:備註預設收起(owner:「不然太長了」)。這兩句是每一步的展開開關。
    // 收起時的字面留著「備註」兩字是刻意的 —— 有備註的步驟與沒備註的步驟,
    // 在收起狀態下就靠這顆按鈕在不在分辨。
    stepNoteExpand: "展開備註",
    // T-66:備註全文改成「點開才抓」(owner rc-4c8065fb30a5:「座艙改成點開才抓」)。
    // 卡片上只有大小(note_size_chars),全文要打一次 get_task_step —— 所以按下去
    // 到文字出現之間有一段真實的空窗,而且它會失敗。這兩句就是那兩個狀態:
    // 沒有它們,抓失敗的 overlay 會是一片空白,讀起來像「這一步的備註是空的」,
    // 而那正是卡片上的入口已經否定過的事(入口只在有備註時才畫)。
    stepNoteLoading: "讀取備註中…",
    stepNoteFailed: "讀取備註失敗,請關閉後再試一次。",
    // deps:「等 <任務編號>」chip 可多筆(mockup 樣式,owner 2026-07-13)
    blockedByLabel: "等",
    // T-1d82:dep 指向的任務查不到(已刪 / 壞 id)。保留原始 id(那是僅剩的線索),
    // 但明說「查無此任務」,免得這列被讀成「連結壞了」。
    blockedByMissingSuffix: "(查無此任務)",
    depJump: (taskNo: string) => `跳到 ${taskNo}`,
    // 識別鍵徽章(值為 URL 時外連)
    openKeyLink: "開啟連結",
    // 卡上訊息框(未指派時 disabled)
    messagePlaceholder: (name: string) => `傳訊息給 ${name}…`,
    send: "送出",
    // 畫面已不再顯示；主題包的用詞白名單由這份產生，拿掉會讓帶這一格的既有主題
    // 在匯入或存檔時被丟掉這一格並跳警告。
    messageError: "訊息送出失敗，請稍後重試",
    // owner 動作:狀態 badge 下拉(標記重複+終止,二次確認 — v5 從 ⋮ 搬過來,
    // ⋮ 本身隨後由 owner 裁示刪除);優先權改卡面 chip 就地編輯(v2)
    metaTypeLabel: "手冊",
    statusMenuLabel: "狀態操作",
    priorityLabel: "優先權",
    dueLabel: "到期日",
    dueSoonHint: "快到期",
    dueLeadLabel: "快到期提醒",
    dueLeadWorkspaceLead: "全站設定 ",
    dueLeadUnitLabel: "快到期提醒單位",
    dueLeadBefore: "前",
    dueLeadDayOne: "天",
    dueLeadDayMany: "天",
    dueLeadHourOne: "小時",
    dueLeadHourMany: "小時",
    dueLeadMinuteOne: "分鐘",
    dueLeadMinuteMany: "分鐘",
    dueLeadRangeError: "快到期提醒要是 1 分鐘到 30 天之間的整數，這次沒有變更",
    overdueDaysLead: "已逾期",
    overdueDaysTailOne: "天",
    overdueDaysTailMany: "天",
    dueRemainingLead: "還有",
    dueRemainingTail: "",
    dueEditLabel: "設定到期日",
    dueUnset: "未設定",
    duePickerLabel: "到期日",
    dueTimeLabel: "到期時間",
    dueTimeUnset: "不指定時間",
    dueClearLabel: "清除到期日",
    dueTimeClearLabel: "清除時間",
    groupByLabel: "分組依據",
    groupByDue: "到期狀態",
    groupByExecutor: "負責人",
    groupByType: "手冊",
    groupByStatus: "狀態",
    groupByPriority: "優先權",
    groupByNone: "不分組",
    displayOptions: "顯示方式",
    displayOptionsChangedLead: "顯示方式：已改為",
    laneExecutorLead: "負責人：",
    laneTypeLead: "手冊：",
    laneStatusLead: "狀態：",
    lanePriorityLead: "優先權：",
    laneOverdue: "已逾期",
    laneDueSoon: "即將到期",
    laneDueLater: "之後到期",
    laneNoDue: "沒有到期日",
    countOverdueLead: "已逾期",
    countOverdueTail: "",
    countDueSoonLead: "即將到期",
    countDueSoonTail: "",
    countOpenLead: "進行中",
    countOpenTail: "",
    countSep: " · ",
    // T-e5b1(owner 2026-08-15):任務 UI 的標題／敘述就地編輯面已移除,整族
    // 文案跟著走。能力未動 —— 移掉的是畫面的詞彙,不是能力。
    // (T-646a 已把兩支工具合併成 `update_task`。)
    descEmpty: "尚未填寫敘述",
    // 任務編號 chip 點擊複製(owner 2026-07-19 圈截圖):點 chip 把顯示的任務
    // 編號寫進剪貼簿,給一個短暫「已複製」回饋。copyTaskNo 是 chip 的 aria-label
    // (帶顯示號),taskNoCopied 是複製成功後的短暫提示文字。
    copyTaskNoLabel: "複製任務編號",
    taskNoCopied: "已複製",
    terminate: "放棄",
    terminateConfirmTitleLead: "放棄「",
    terminateConfirmTitleTail: "」？",
    terminateConfirmBody: "無法復原。",
    terminateConfirm: "確認放棄",
    // 標記重複(T-02c9):負責人指向原票即可收斂,免 owner 逐張終止
    markDuplicate: "標記重複",
    markDuplicateBodyLead: "把「",
    markDuplicateBodyTail:
      "」標記為某張原票的重複?任務將結案為重複、無法恢復。請選擇原票:",
    markDuplicatePick: "請選擇原票",
    markDuplicateSearch: "輸入任務編號或標題搜尋",
    markDuplicateNoMatch: "沒有符合的任務",
    markDuplicateConfirm: "確認標記重複",
    duplicateOfLabel: "重複於",
    duplicateJump: "跳到原票",
    actionError: "操作失敗，請稍後重試",
    // ── 可結案:原本看不見的那個視窗(T-192) ─────────────────────────────────
    // 每個步驟都回報完成後,任務會停在 ready_for_done,而且會一直停在那裡——
    // 伺服器沒有計時器、也不會催任何人。卡片以前只把它當成另一個狀態字印出來,
    // 於是「等人按結案」跟「正在做」長得一模一樣。這一行就是在說:活做完了,
    // 但結案這個動作還沒發生。
    // 🔴 這一行被獨立審查退過兩次,兩次都是同一類錯:它描述了一個不存在的操作,
    // 或把能力指給了一個必定被拒絕的人。owner 2026-09-14 看過定稿後裁定:那些
    // 句子在解釋權限怎麼切,是寫給開發者的理由,不該出現在卡片上。所以這一行
    // 現在只講兩件事——步驟都完成了、在等負責人收尾——不再提一般結案歸誰、
    // 這個畫面上有沒有按鈕、也不再指路到「標記完成」。
    //
    // 還活著的那一個約束:等的是誰 = 這張票的「負責人」,而且要用卡片自己
    // 那個詞。一般結案(mark_task_done)的 callerMayMarkTaskDone 逐字是
    // `t.ExecutorID != "" && currentActor(r) == t.ExecutorID`——沒有 admin
    // 豁免,連 owner 都不行,所以「在等負責人」是真的,而「你可以收尾」會是
    // 假的。而這個 UI 裡指稱那個人的詞,從以前就是「負責人」(assigneeLabel /
    // filterExecutorNoun,見本檔 212、224 行),卡片的欄位列會直接印
    // 「負責人:某某」。舊版曾新發明「執行者」這個只在這一行出現過的名詞,於是
    // 同一張卡上兩個詞指同一個人,讀者無從得知——現在一律沿用「負責人」。
    // (那個命名本身不在這包的射程內,所以是這一行去對齊它,不是反過來。)
    //
    // 拿掉按鈕那句話不等於畫面上長出了按鈕:射程外的「結案」按鈕仍然不在,
    // frontend 產品碼裡也仍然沒有任何一處呼叫 api.markTaskDone。那件事現在
    // 只由 TaskCard.force-done.test.tsx 的 DOM 斷言守著,不再由文案複述。
    readyForDoneHint:
      "所有步驟都完成了,正在等負責人收尾。",
    // ── 強制結案(T-192) ────────────────────────────────────────────────────
    // 負責人不會再回來的票,只剩這條路出得去。只有 owner 與特助能按——真正
    // 把關的是伺服器那道 route floor,這裡不顯示只是不端出一個按了也不會成功
    // 的按鈕。
    forceDone: "標記完成",
    // owner 裁定 rc-bdfd2fc07305 的逐字文案。先前那段列出四項後果的長文
    // (遣散外包、凍結紀錄、請示卡過期、下游可能再生 worker)已整段撤掉:
    // 這裡只講不可復原並提問,後果不列。
    forceDoneConfirmBody: "標記完成無法復原，確定要標記完成嗎？",
    // 自 owner 裁定 rc-a92a6252c3bd 起改為選填。標籤直接寫出「可不填」,
    // 讓留空是一個看得見的選擇,而不是一個卡住的表單。
    forceDoneReasonLabel: "理由(可不填)",
    forceDoneReasonPlaceholder: "為什麼要標記完成？",
    forceDoneConfirm: "確認標記完成",
    // 強制結案之後怎麼讀回來。被強制結案的票一定說得出來;理由可能沒有,
    // 沒有就顯示成沒有。
    forcedDoneLabel: "已標記完成",
    messageForcedDoneBy: "傳訊息給標記完成的人",
    // 結案被拒絕時顯示:卡片要說出這張票「現在」在哪個狀態,因為只講「操作
    // 失敗」不足以讓 owner 判斷該重試、該展開卡片、還是什麼都不用做。
    //
    // 🔴 但「說出狀態」不等於「回答拒絕的原因」,而這一格被退回過一次。
    // HandleForceTaskDone 的拒絕只有三種:422(解碼／未知欄位)、404、409
    // (這張票已經是終態)。409 的充分必要條件就是「這張票已經結束了」,所以
    // 在那條路上,底下這句的前半「沒有被結案」跟後半「狀態是:已完成」永遠
    // 自相矛盾——而 409 是這個畫面上唯一真的會發生的拒絕。三種各自回答自己
    // 那個原因:
    closeStateError: "這張票沒有被結案。它現在的狀態是:",
    // 409:它已經結束了,所以「沒有被結案」是錯的說法——要講的是「不必再結
    // 一次」。狀態夾在中間(已完成/已放棄/已標記重複),因為三種終態對讀者
    // 的下一步不一樣。
    closeAlreadyClosedLead: "這張票已經結束了(",
    closeAlreadyClosedTail: "),不需要再結一次。",
    // 404:票不在了,連狀態都讀不出來,所以這一句刻意不提狀態。
    closeGoneError: "找不到這張票,它可能已經被刪除了。",
    // 422:畫面與伺服器版本不一致時才會發生;原地重試不會變,重新整理載入新版畫面才可能成功。
    closeBadRequestError: "結案沒有成功，這張票沒有被變更。畫面和伺服器的版本可能不一致，請重新整理頁面後再試；仍失敗請回報。",
    // 轉派:把任務交給另一位正職,或交給伺服器新起的外包(模型／投入度／機器
    // 同任務類型指派那套)。任務先進「轉派中」;接手人以 claim_task 認領,
    // 認領前前任仍可寫入。
    reassign: "轉派…",
    reassignTitleLabel: "轉派",
    reassignBody:
      "任務會進入轉派中，雙方都會收到交接通知。",
    reassignToMember: "轉給成員",
    reassignToOutsource: "轉外包",
    reassignPickMember: "請選擇要接手的成員",
    reassignPickMachine: "請選擇要運行的機器",
    reassignNoMembers: "沒有可轉派的成員",
    reassignNote: "交接備註(選填)",
    reassignNotePlaceholder: "想交代新負責人的事…",
    reassignConfirm: "確認轉派",
    reassignError: "轉派失敗，請稍後重試",
    // 審批步驟的「人＋打勾」角標:曾經開過卡/標過 gate 的 step,做完後仍看得出
    needsApproval: "需要你核可",
    // 卡片一律收合成一行摘要(可展開),標籤說明它現在的狀態
    replyAnsweredTag: "已回覆",
    replyWaitingTag: "待我回覆",
    replySnoozedTag: "已延後",
    expandReply: "展開回覆卡",
    collapseReply: "收合回覆卡",
    // 產物集(T-3dc5):任務卡上釘的交付物(檔案/圖片/連結)。展開的卡片裡的
    // 「產物」列顯示數量;點開浮層是一份依 檔案→圖片→連結 分組的單一清單。
    // 0 個產物時整列不出現。
    artifacts: {
      label: "產物",
      count: (n: number) => `${n} 個`,
      open: "查看產物",
      panelTitle: "產物",
      // T-49fb: the three tabs are gone (one list). What is left of the trio is
      // the image row's name fallback, and since T-92 it is a BACKSTOP rather
      // than a normal path: the strip's `filename` is filled from the
      // artifact's `name`, which the server guarantees non-empty. This word
      // shows only against an older server or a fixture that sends none — the
      // chip must never render empty.
      imageName: "圖片",
      empty: "還沒有產物",
      close: "關閉產物",
      remove: "移除產物",
      removeConfirm:
        "從任務卡移除這個產物？目前的檔案會保留，但它的所有舊版本會連同檔案永久刪除。",
      loading: "載入產物中…",
      loadFailed: "產物讀取失敗,請關掉再打開試試",
      downloadHint: "下載",
      openLinkHint: "開啟連結",
      // ── T-60: a pinned deliverable can be REPLACED, keeping its id. The row
      // gets a versions entry only when there is more than one version to look
      // at; the reader behind it is read-only (there is no restore verb).
      versionsCountTail: "版",
      versionsTitle: "產物版本",
      versionsClose: "關閉版本",
      versionsPaneLabel: "檢視",
      versionsPaneContent: "內容",
      versionsPaneDiff: "差異",
      versionsCurrent: "目前版本",
      versionsVersionLabel: "版本",
      versionsByLabel: "修改者",
      versionsEmpty: "沒有更早的版本",
      versionsLoading: "載入中…",
      versionsLoadError: "讀不到版本紀錄",
      versionsContentError: "讀不到這個版本的內容",
      versionsContentGone: "這個版本沒有內容",
      versionsUnnamed: "未命名",
      versionsUnpinned: "這個產物已經不在任務上了",
      versionsOpaqueLead: "這不是文字檔(",
      versionsOpaqueTail: "),只能切換前後各看一次。",
    },
  },
  // ── 篩選列（T-118）──
  // 整組 `filterPanel` 詞條**已經刪掉**，不是整理，是 owner 2026-09-06
  // c-c3d681fe05da 把每一個帶字的控制項都拿掉了：「篩選」漏斗鈕與「取消」／
  // 「套用篩選」兩顆鈕一起消失，「N 筆」／「已篩選：」／「清除全部」／「移除篩選」
  // 隨那條摘要列一起消失，所以這裡不留空殼；欄位的標籤本來就分別住在 `tasks.*`
  // 與 `replies.*`，兩頁各自措辭。漏斗左邊的「5 個任務」（owner 2026-11-28）不是
  // 那條摘要列復活：它只有一個數字、沒有「已篩選」，詞條在各頁的 `listedCount*`。
  replies: {
    // 清單上方的標籤。tabSnoozed 跟延後動作同一個詞。
    tabsLabel: "請示卡",
    tabWaiting: "待我回覆",
    tabExternal: "待外部回覆",
    tabSnoozed: "已延後",
    tabAnswered: "已回覆",
    tabWaitingShort: "待我回覆",
    tabExternalShort: "待外部",
    tabSnoozedShort: "已延後",
    tabAnsweredShort: "已回覆",
    tabAnsweredHint: "近 24 小時",
    listedCountOne: "張請示卡",
    listedCountMany: "張請示卡",
    // 全部處理完的空狀態
    empty: "✓ 目前沒有待處理的請示",
    // 篩掉之後什麼都不剩的空狀態。跟上面那句是兩件事:上面是「你回完了」,
    // 這句是「還有卡,只是沒有一張符合」——沿用任務頁 emptyNone/emptyFiltered
    // 的同一個分法。
    emptyFiltered: "沒有符合篩選條件的請示",
    emptyExternal: "沒有待外部回覆的請示卡",
    emptySnoozed: "沒有已延後的請示卡",
    emptyAnswered: "最近 24 小時沒有已回覆的請示卡",
    // 開卡人軸（T-118，owner 2026-09-06 c-782404ee53d8）。用詞跟任務頁的負責人
    // 那顆對齊：**都沒勾**時說「所有<名詞>」，勾一個說那個名字，勾多個說
    // 「<名詞> · N」。⚠️ 全勾不再說「所有<名詞>」（owner 2026-09-06
    // rc-33dfe1ff14cb：「完全沒勾跟有勾的情況本來就是不同的」）——空集合是持續
    // 生效的無限制，全集合只是當下那批名字的快照。
    filterOpenerNoun: "開卡人",
    filterOpenerAll: "所有開卡人",
    filterAnswererNoun: "回答者",
    filterAnswererAll: "所有回答者",
    filterAnswererMe: "我",
    filterAnswererExternal: "外部",
    filterIdLabel: "請示卡編號",
    clearFilters: "清除篩選",
    filterDialogTitle: "篩選請示卡",
    // ── 篩選面板（T-93 第二輪）──
    // 🔴 三種結局三句話，不可合併成一句。第一輪只有「沒有符合篩選條件的請示」，
    // 於是「這張卡不存在」與「這張卡只是沒被載進來」在畫面上長得一模一樣——
    // owner 在驗收時就是被這個併句騙過去的，這張票要移除的正是它。
    lookupLoading: "查詢中…",
    // ⚠️ 這句**不准**說「找不到」：沒問到伺服器就沒有資格對存不存在下判斷。
    lookupFailed:
      "暫時無法確認這個編號是否存在，請稍後重試。",
    loadError: "載入請示失敗，請稍後重試",
    waitedLabel: "已等你",
    // 桌面版「已等你」小膠囊的提示與無障礙名稱用的完整時長：已等你 23 小時 59 分。
    waitedDayOne: "天",
    waitedDayMany: "天",
    waitedHourOne: "小時",
    waitedHourMany: "小時",
    waitedMinuteOne: "分",
    waitedMinuteMany: "分",
    // 開卡/處理時間一律絕對時間含日期(如 7/13 09:05),不用相對或「今天」。
    openedAtLabel: "開卡",
    handledAtLabel: "處理時間",
    // 作廢（終態、不是回答、不可復原）——按鈕開二次確認。成員自己作廢的卡也顯示在
    // 這裡，卡上沒有「誰按的」欄位，所以說明不寫是誰作廢的。
    expire: "作廢",
    expireConfirmTitleLead: "把「",
    expireConfirmTitleTail: "」作廢？",
    expireError: "作廢失敗，請稍後重試",
    expiredTag: "已作廢",
    expiredNote: "沒有回答就作廢了；若問題還在，成員會重新開卡",
    secretInputLabel: "要交給成員的內容",
    secretPlaceholder: "貼上密鑰",
    secretSend: "送出密鑰",
    secretProvideError: "送出失敗，內容還留在框裡，請再送一次",
    secretProvidedTag: "已提供",
    secretRetrievedTag: "已取得",
    // 密鑰放到期限沒人取得，不是有人作廢這張卡。
    secretLapsedTag: "已過期",
    secretExpiredTag: "已失效",
    secretExpiredNote: "沒有可以取得的內容；若還需要，成員會重新開卡",
    // 帶 ai_pick 的那個選項才是 AI 的建議;位置不再有任何意義。
    aiPick: "AI 建議",
    // 多選卡的暫存計數:勾了幾項在送出前就寫出來——多選卡上「什麼都沒勾」與
    // 「全都要」在畫面上只差哪幾顆亮著,所以把數字寫出來。
    // 選項上方的一行:同時說出卡的種類,以及「按下去會發生什麼」。後者是真正
    // 護著人的那半 —— 單選卡點一下就送出,而請示卡是一次性的、送出去收不回來,
    // 所以「以為是多選、點來試試看」必須在點之前就被擋住。勾/圓鈕已經說了種類,
    // 這行說的是後果。
    selectedCountLead: "已選",
    // zh does not inflect for number, so both forms are the same word — the
    // split exists for the locales that do (see interAgentExpandOne/Many).
    selectedCountTailOne: "項",
    selectedCountTailMany: "項",
    selectAll: "全選",
    clearSelection: "清除",
    yourPick: "你選的",
    jumpToChat: "跳到原訊息",
    inputPlaceholder: "輸入其他回覆或補充說明…",
    answerError: "回覆失敗，請稍後重試",
    // T-4166:409 不是暫時性失敗——這張卡已經不能再回覆了（任務已結束，或卡片
    // 已被處理）。叫使用者「稍後重試」是把他推上一條重試一百次都會失敗的路。
    answerStale: "這張卡已失效，無法回覆:它的任務已結束，或卡片已被處理。若仍列在待我回覆，請用卡片上的「作廢」收掉它。",
    // 已回覆卡:展開當初選項/重新決定
    viewOptions: "查看當初選項",
    collapseOptions: "收合選項",
    currentTag: "目前",
    redecide: "重新決定",
    redecidePlaceholder: "或直接打字改寫回覆…",
    quoteLabel: "引用原文",
    quoteCancel: "取消引用",
    copyIdLabel: "複製完整請示卡 ID",
    idCopied: "已複製",
    copyWholeCard: "複製整張卡片內容",
    taskDueAtLead: "",
    taskDueAtTail: "到期",
    taskLabel: "相關任務",
    openerLabel: "開卡人",
    messageOpener: "傳訊息給開卡人",
    openTask: "查看任務",
    expandCard: "展開這張請示卡",
    collapseCard: "收合這張請示卡",
    // 顯示方式 › 排序依據（只排待回覆）
    sortLabel: "排序依據",
    sortCreatedDesc: "開卡時間（新到舊）",
    sortCreatedAsc: "開卡時間（舊到新）",
    sortPriority: "任務優先序（高到低）",
    sortDue: "任務期限（早到晚）",
    filterPriorityNoun: "任務優先序",
    filterPriorityAll: "所有任務優先序",
    filterPriorityNoTask: "無任務",
    filterDueNoun: "任務到期",
    filterDueAll: "所有任務到期",
    // 稍後再看：卡片先收進「已延後」，時間到自動回到請示，也不算進導覽列的數字。
    snooze: "延後",
    snoozeInLead: "",
    snoozeHourOne: "小時後",
    snoozeHourMany: "小時後",
    snoozeDayOne: "天後",
    snoozeDayMany: "天後",
    snoozeBackLead: "",
    snoozeBackTail: "回來",
    snoozeApply: "延後",
    snoozeAmountLabel: "延後多久",
    snoozeUnitLabel: "單位",
    snoozeInvalid: "請輸入 1 以上的整數",
    snoozeTooFar: "最多只能延後 90 天",
    snoozeError: "延後失敗，請稍後重試",
    snoozeStale: "這張卡已經回覆或作廢，不能再延後",
    unsnooze: "取消延後",
    unsnoozeError: "取消延後失敗，請稍後重試",
    unsnoozeStale: "這張卡已經回覆或作廢，不用再取消延後",
    // 外部請示卡：由 OffiCraft 以外的人用連結回答。
    makeExternal: "轉成外部請示卡",
    makeExternalApply: "確認",
    makeExternalError: "轉成外部請示卡失敗，請稍後重試",
    makeExternalNeedsAddress:
      "站台還沒有別人打得開的網址。請改用對外的 https 網址打開主控台，再轉成外部請示卡。",
    externalWaitingForLabel: "等待外部對象",
    externalWaitingForPlaceholder: "名字",
    externalAllowAttachments: "允許外部附件",
    externalWaitingForEdit: "編輯等待外部對象",
    externalSettingsError: "儲存失敗，請稍後重試",
    externalLink: "外部請示卡的連結",
    externalLinkHint: "任何取得此連結的人皆可回覆，無須登入。",
    externalLinkHintSettled: "任何取得此連結的人皆可檢視這張卡，無須登入。",
    turnBack: "轉回一般請示卡",
    turnBackTitleLead: "把「",
    turnBackTitleTail: "」轉回一般請示卡？",
    turnBackBody: "對外連結和附件會立刻失效。",
    turnBackError: "轉回一般請示卡失敗，請稍後重試",
    revokeLink: "讓連結失效",
    revokeLinkTitleLead: "讓「",
    revokeLinkTitleTail: "」的連結失效？",
    revokeLinkBody: "對方會打不開連結，而且無法復原。",
    revokeLinkError: "連結沒有失效，請稍後重試",
    externalCardName: "外部請示卡",
    externalToConfirm: "待我審核",
    externalAnswerTag: "外部回覆",
    externalAnswerChanged: "對方剛才改了回覆，請再看一次",
    confirmExternal: "同意",
    overrideExternal: "另行決定",
    additionPlaceholder: "補充說明（選填）…",
    additionTag: "你的補充",
    confirmExternalError: "送出失敗，請稍後重試",
    secretRevealError: "無法顯示內容，請稍後重試",
    externalStale: "這張卡剛才已經有變更，請先看最新的內容",
  },
  // 外部的人打開連結看到的頁面。讀者沒有帳號，也不認識 OffiCraft 的用詞。
  ask: {
    pageTitle: "回覆問題",
    greeting: "有個問題想請你回覆",
    thanks: "謝謝你的回覆！",
    attachments: "附件",
    yourAnswer: "你的回覆",
    statusOpen: "待回覆",
    statusReview: "審核中",
    statusChanged: "已更新，審核中",
    statusHandled: "已處理",
    statusTaken: "負責人已回覆",
    statusReplaced: "負責人已另行決定",
    takenGreeting: "這個問題已經有答案了，謝謝你！",
    tooLongLead: "最多",
    tooLongTail: "字",
    sendError: "送出失敗，你填的內容還在，請再送一次。",
    sending: "傳送中，請先不要關閉這一頁…",
    attachmentsOffError: "這個問題已經不接受附件，附件沒有送出。你填的其他內容還在，請再送一次。",
    attachmentsRefusedError: "附件送不出去：可能有空的檔案、檔名太長，或檔案加起來太大。請拿掉或換過再送一次。",
    loading: "載入中…",
    closedTitle: "這個連結已經失效",
    closedNote: "如果還需要回覆，請聯絡傳連結給你的人。",
    throttledTitle: "開啟得太頻繁",
    throttledNote: "請等一分鐘再試。",
    failedTitle: "暫時打不開",
    failedNote: "請檢查網路連線，再試一次。",
    retry: "再試一次",
    takenNote: "你的回覆沒有送出，因為已經有人先回覆了。",
    changedNote: "你的回覆沒有送出，因為這份回覆剛才已經有人改過了。",
    settledNote: "你的回覆沒有送出，因為這個問題已經處理完了。",
    notSentNote: "你的回覆沒有送出。",
    leftOutNote: "密鑰已送出，但你在輸入框填的內容沒有送出。如果再送出，會取代密鑰。",
    unsentWordsLabel: "你填的內容：",
    footerLink: "打造你自己的 AI 辦公室",
  },
  office: {
    membersTitle: "辦公室成員",
    // 左欄頂部 tab(T-66a8 mockup 2026-07-18):正職／外包 文字 tab 切換,選中的
    // tab 有藍色底線。staffTitle 同時是 tab 標籤。
    staffTitle: "正職",
    // tab 下的小字計數:正職「N 人」。
    staffSub: (n: number) => `${n} 人`,
    // 側欄最下方「招攬新成員」鈕(依當前 tab 分流:正職→角色誌、外包→上限設定)。
    recruit: "招攬新成員",
    // T-3451: 列表列／聊天 header 當前任務的空狀態（沒有進行中的任務）。
    noCurrentTask: "無當前任務",
    role: {
      assistant: "特助",
    },
    // Presence 圓點的無障礙標籤(每個 lifecycle 視覺態一句)。圓點的「顏色」
    // 是給眼睛看的唯一 presence 訊號,螢幕閱讀器讀不到顏色 —— 所以同一份
    // presence 事實在這裡以文字形式提供(LifecycleDot 的 role="img"
    // aria-label)。名字旁那個「離線」文字徽章已移除(owner 2026-07-17:
    // 離線時綠點會變灰點,不必再多寫一次),這裡是離線狀態唯一的文字出口。
    presence: {
      offline: "離線",
      waking: "喚醒中",
      "online-awake": "線上",
      stopping: "停止中",
      stopped: "已停止",
    },
    // Roster avatar-button aria-label/hint: the row itself opens the chat
    // (the old dedicated 聊聊 button is gone); the avatar alone opens the
    // member detail panel.
    viewProfile: "成員詳情",
    // Mobile single-page-nav back control: returns from a member's chat to the
    // roster (desktop keeps both panes, so this never shows there).
    backToMembers: "返回成員",
    // 左欄聊天清單的群組：正職、外包各自的群組，群組外的成員排在最後的「未分組」。
    // 拖曳與移動時給螢幕閱讀器的句子由 compose.ts 組裝。
    groups: {
      ungrouped: "未分組",
      loadError: "群組載入失敗，再操作一次會重新載入",
      saveError: "群組沒有存成，請再試一次",
      countSep: " · ",
      newGroup: "新增群組",
      newGroupName: "群組名稱",
      create: "建立",
      cancel: "取消",
      nameBlank: "請輸入群組名稱",
      nameTooLong: "群組名稱最多 40 字",
      nameTaken: "這個分頁已經有同名的群組",
      rename: "重新命名",
      delete: "刪除群組",
      deleteConfirmLead: "刪除「",
      deleteConfirmTail: "」？成員會回到未分組。",
      deleteConfirm: "刪除",
      autoJoin: "自動加入",
      autoJoinOpen: "自動加入…",
      autoJoinHint: "勾選的任務手冊，該手冊的外包會自動加入這個群組。",
      done: "完成",
      autoJoinNone: "沒有任務手冊",
      currentlyInLead: "目前在「",
      currentlyInTail: "」",
      moveTo: "移到群組",
      moveToNew: "新群組…",
      dropHere: "把成員拖曳到這裡",
      bringInTitleLead: "要把目前的「",
      bringInTitleMid: "」外包搬進「",
      bringInTitleTail: "」嗎？",
      bringInMoveTicked: "搬進勾選的",
      bringInDecline: "都不搬，只套用到之後的新外包",
      roleDescription: "可拖曳的對話",
      groupRoleDescription: "可拖曳的群組",
      optionsLead: "群組選項：",
      collapseAll: "全部收合",
      expandAll: "全部展開",
      instructions:
        "用滑鼠按住一列或群組標題並移動就能拖曳；觸控螢幕上先按住約四分之一秒，等它浮起再拖。成員可拖進其他群組或未分組，群組標題可調整群組順序。鍵盤：按空白鍵拿起，用上下方向鍵移動，再按空白鍵放下，按 Esc 取消。選單鍵或 Shift+F10 開啟選項。",
      pickedUpLead: "已拿起 ",
      pickedUpTail: "。",
      overGroupMid: " 會移到「",
      overGroupTail: "」。",
      droppedGroupMid: " 已移到「",
      droppedGroupTail: "」。",
      overPositionMid: " 會移到第 ",
      overPositionTail: " 個群組。",
      droppedPositionMid: " 已移到第 ",
      droppedPositionTail: " 個群組。",
      cancelledLead: "已取消拖曳，",
      cancelledTail: " 回到原位。",
    },
    // Honest load-failure notice — shown when the roster fetch REJECTED, so a
    // failed load never masquerades as an empty office (「成員 · 0」).
    loadError: "載入辦公室成員失敗，請稍後重試",
    // 跳到原訊息(#office/chat/<id>/msg/<msgId>)但該 chatId 已不在名單(成員被
    // 刪等):不再靜默落到 roster[0](Mira)——渲染這位對象的歷史對話(唯讀),
    // 標題誠實標明對象已不在。外包 worker 走下方 outsource.released* 專屬文案。
    chatUnavailableTitle: "對話對象已不在名單",
    chatUnavailableSub: "此成員已不在辦公室,以下為歷史對話(唯讀)",
    // ── 外包面板（SPEC §4：左欄成員列下方的可摺疊區塊）──
    // 每列的三行見 OutsourcePanel.tsx 檔頭；點列＝開聊天頻道（標題為名字）。
    outsource: {
      title: "外包",
      // tab 下小字計數:外包「N 人」+「· 上限 M」後綴(cap 未載到則省略後綴)。
      workerSub: (n: number) => `${n} 人`,
      capSuffix: (cap: string) => ` · 上限 ${cap}`,
      // 並行上限;0 ＝ 暫停指派（要註明）
      paused: "已暫停指派",
      // 上限 popover（照 seth-member-2 mockup，owner 2026-07-13）；
      // -1 ＝ 無限（header 顯 ∞），0 ＝ 暫停指派
      capTitle: "外包上限設定",
      capMaxLabel: "最多雇用",
      capUnlimited: "無限",
      capDecrease: "減少",
      capIncrease: "增加",
      capSave: "完成",
      capError: "沒存成，請再試一次",
      loadError: "載入外包清單失敗，請稍後重試",
      // 每列頭像＝開外包詳情面板（列身＝開聊天），照成員卡的雙擊區慣例。
      viewDetail: "外包詳情",
      // 開任務的圖示與任務編號 chip 的 aria/title：點了跳 #tasks/<id> 任務頁定位。
      openTask: "開啟任務詳情",
      // 外包 worker 已結案釋出、掉出 LIVE 名單(拿不到代號)時的誠實身分。
      // 🔴 這兩片葉子是「已結案」這個事實的**唯一一份文案**(owner 2026-07-31:
      // 「為什麼從不同進入頁面會有不同的顯示方式?不是應該要一致嗎」)。能看到一個
      // released worker 的入口有兩個 —— 聊天室與直接開的詳情面板 —— 兩邊讀的都是
      // 這裡。所以措辭刻意寫成**與入口無關**:原本的「以下為歷史對話」對聊天室為真、
      // 對面板是假話,一旦為了面板另外複製一份字串,就正是這次要修的病。
      // ⛔ 不要因為「聊天室那句更貼切」而在任何一邊加第二份字串。
      releasedTitle: "外包 · 已釋出",
      releasedSub: "此外包成員已結案釋出,這裡是唯讀的歷史紀錄",
    },
  },
  // ── 外包 worker 詳情面板（前端 only 精簡版：只放外包真有的欄位，
  // 不套用成員面板的機器綁定／model 編輯／context％／花費／refocus）──
  // 成員 session 的運作狀態（名字旁的狀態圖示＋詳情面板「運行狀況」卡裡的「目前狀態」）。
  // 句子由 compose.ts 的 memberActivity* 組裝。
  activity: {
    state: {
      busy: "工作中",
      waiting: "等待中",
      idle: "閒置",
    },
    mainBusy: "主代理工作中",
    elapsedLead: "已",
    elapsedSeconds: "秒",
    elapsedMinutes: "分鐘",
    subagentsAlsoLead: "，另有",
    subagentsAlsoTailOne: "個子代理工作中",
    subagentsAlsoTailMany: "個子代理工作中",
    waitsLead: "，正在等",
    waitsOnlyLead: "正在等",
    waitsTailOne: "個背景檢查或排程",
    waitsTailMany: "個背景檢查或排程",
    unknownHint: "狀態未知",
    dialogTitleSep: " · ",
    currentState: "目前狀態",
    openLabelSep: "，",
    openLabel: "查看運行狀況",
    close: "關閉",
    mainAgent: "主代理",
    nextLead: "下次",
    recurring: "重複",
    waitKind: {
      schedule: "排程",
    },
  },
  workerDetail: {
    back: "返回",
    codename: "代號",
    model: "模型",
    effort: "投入度",
    // T-7526（owner 2026-07-31）：狀態欄與它的 statusOf 對照表整個退場。四個狀態
    // 字與身分卡那顆 LifecycleDot 完全重複，「已釋放」則由聊天室橫幅承擔。
    // ── T-f190：對齊成員詳情的真實資訊欄 ──────────────────────────────────
    machine: "機器",
    claudeAccount: "Claude Account",
    runtime: "運行狀況",
    context: "記憶用量",
    estimatedCost: "估計$",
    // T-7526：啟動中／離線／工作中／已停止 四個 presence 字隨狀態欄一起退場——
    // 它們是 LifecycleDot 的 aria-label（office.presence.*）的第二份副本。
    // ── T-32e1/T-f190 生命週期操作（對齊成員詳情：重新聚焦／停止／換 model）──────
    // 重新聚焦：僅線上可觸發；送出後由外包端非同步重生，故保留「已送出」註記。
    refocusSubmittedNote: "已送出重新聚焦 · 外包重生中…",
    // 停止（owner 明示；停止後不自動救活）。
    // ⚠️ 沒有 restart 這條字了（owner 2026-07-31「應該要統一」）：喚醒的字一律用
    // 正職那一份 `lifecycle.action.spawn`＝「喚醒」，兩個面板同一個葉子，主題包
    // 換詞也只換一次。
    stop: "停止",
    stopping: "停止中…",
    // 換 model（沿用成員 model/effort 編輯器）。
    modelSave: "儲存",
    modelCancel: "取消",
    modelError: "儲存失敗，請稍後重試",
    // 改機器（owner-only）：picker 標題／確認、無線上機器提示。
    relocateTitle: "選擇要遷移到的機器",
    relocateConfirm: "遷移到此機器",
    noOnlineMachine: "沒有線上的機器",
    // 最近操作（沿用成員面板語意；P5b 後外包 verb 就是成員的 start／stop）。
    lastOp: "最近操作",
    lastOpStart: "喚醒",
    lastOpStop: "停止",
    lastOpOk: "成功",
    lastOpFail: "失敗",
    lastOpLogLabel: "查看記錄",
    terminal: "終端 · TMUX",
    copyCommand: "複製指令",
    copied: "已複製",
    terminalHint: "在你自己的終端機貼上這行，即可接上這位外包的工作階段。",
    terminalUnavailable: "目前的伺服器版本不支援連線指令，請更新伺服器。",
    // 初始 prompt 預覽（boot-context）：外包沒存派工當下的逐字 persona，伺服器
    // 用同一套組裝即時重組，故 hint 與 note 都要誠實標明「目前版本」。
    // T-4595 起這份就是正職那份扣掉整個 persona——角色說明、判準
    // （外包沒有角色，這兩份都跟著沒有）——裡面不含任務也不含手冊 —— 舊文案寫
    // 「依目前任務與手冊重組」已經是假的。
    initialPromptHint: "目前版本預覽",
    initialPromptNote:
      "這是依目前設定產生的預覽，可能和派工當下的內容不同。",
  },
  // ── Layer-4 lifecycle UI (aligned to backend's real five-state presence) ──
  // 5 visual-state names + 5 状态化 action-button labels + lifecycle surface
  // messages (T3.2). Copy only — no data contract touched.
  lifecycle: {
    action: {
      // 「生成」→「喚醒」(owner 驗收):按鈕的語意是喚醒既有成員,不是生出新的。
      spawn: "喚醒",
      stop: "停止",
      // 升級路徑的中間段（owner 2026-08-21「停止 → 加速停止 → 強制停止」）：
      // 給已經開始的收尾上一段時鐘，並且把那個時刻告訴他。不是殺，所以不做二次確認。
      // 🔴 owner 2026-08-22：這三個詞是同一顆按鈕在三個階段的字，不是三顆並排的
      // 按鈕（「他應該體感上像是同一個按鈕 升級的概念」）。字沒變、鍵沒變，變的是
      // 同一格會依階段換成哪一個。
      "accelerated-stop": "加速停止",
      "force-stop": "強制停止",
    },
    // 那一格只有兩種「畫得出來但按不下」的情況，而且都要說明原因。
    reason: {
      alreadyStopping: "正在收尾中，稍後可改按加速停止。",
      justAppeared: "請稍候再按。",
    },
    message: {
      // 先關收尾:收尾中 → 壓縮中(dump)
      windDown: "收尾中…",
      dump: "壓縮中（dump）…",
      // 後起:resume-report(接下來要做什麼 + 手上事項)
      resumeReport: "接手回報 · 接下來要做什麼、手上有哪些事項",
      // degraded / 熔斷告警
      degraded: "服務降級 · 已觸發熔斷保護",
    },
    // 接在機器名後:「host-m1 未登入 Claude」。
    loginWarning: {
      claude: "未登入 Claude",
      codex: "未登入 Codex",
    },
    // 驚嘆號滑過去的模型呼叫失敗原因,一個原因一行(compose.ts 組裝)。
    modelCallWarning: {
      runtime: {
        claude: "Claude",
        codex: "Codex",
      },
      auth: "登入失效",
      otherLead: "模型呼叫失敗（",
      otherTail: "）",
      rateLimit: "已達用量上限",
      // 「14:32 重置」;空字串的那一片在組句時略過。
      resetsLead: "",
      resetsTail: "重置",
      resetsToday: "今天",
      resetsTomorrow: "明天",
      server: "伺服器異常",
    },
    // 「可到「監控」頁的機器資訊，在 Claude 欄按版本號 →「登入」」;中間的名稱取自監控頁自己的葉子。
    signInHint: {
      lead: "可到「",
      pageTail: "」頁的",
      sectionTail: "，在 ",
      columnTail: " 欄按版本號 →「",
      tail: "」",
    },
  },
  login: {
    passwordPlaceholder: "密碼",
    submit: "登入",
    submitting: "登入中…",
    error: "密碼錯誤，請再試一次",
    // 刻意同時點出兩個欄位:server 對「密碼錯」與「驗證碼錯」回同一個 401,
    // 因為指名是哪一半錯,等於向只猜對一半的人確認密碼是對的。
    // 所以登入牆也無從得知 — 不該假裝知道。
    errorWithCode: "密碼或驗證碼錯誤，請再試一次",
    codePlaceholder: "6 位數驗證碼",
    codeHint: "來自你的驗證器 App",
    // 429 + Retry-After:同時驗證中的名額額滿,不是密碼錯,也不是嘗試次數 ——
    // 那個計數器已經不存在了。
    //
    // 用 lead/tail 靜態葉子、由 i18n/compose.ts 組裝 —— 不在 dictionary 直接放
    // interpolation function。theming-and-i18n.md 禁止後者,理由不是美觀而是
    // 「看不見」:message key 白名單只收 string leaf,所以 template function 裡
    // 的每一個字都無法被主題的 wording 覆寫、也不會出現在生成的 key 清單裡,
    // 於是 drift 閘門一路綠燈,而那句話其實永遠改不動。
    throttledLead: "目前同時處理的登入太多，請於",
    throttledTail: "秒後再試。",
    // 當一次被拒的登入其實是「少了驗證碼」而不是「密碼錯」時顯示 —— 也就是這面
    // 牆本來是過期的、剛剛才長出驗證碼欄位。必須解釋欄位為什麼突然出現，否則
    // owner 會讀成密碼錯了。
    codeNowRequired: "這台伺服器現在需要驗證碼，請輸入驗證器 App 顯示的那一組。",
    loginLinkInvalid: "登入連結已失效（已使用、超過 10 分鐘或站台未開啟），請用密碼登入或請人重新產生。",
    passkeySubmit: "用通行密鑰登入",
    passkeyWaiting: "等待通行密鑰…",
    passkeyCancelled: "已取消通行密鑰登入，可以再試一次或改用密碼。",
    passkeyFailed: "通行密鑰登入失敗，請再試一次或改用密碼。",
    passkeyUnsupported: "此瀏覽器版本不支援通行密鑰登入，請更新瀏覽器",
    passkeyNoToJSON: "這個瀏覽器或擴充功能無法使用通行密鑰，請更新後再試，或改用密碼登入。",
    passkeyIpHintLead: "要用通行密鑰，請改用",
    passkeyIpHintTail: "開啟",
  },
  // 首設密碼(全新安裝第一次打開座艙;啟用碼 = server 啟動訊息印出的一次性
  // claim token,證明你是這台機器的主人)。
  firstRun: {
    // 第一步在選語言之前出現，所以這三句在兩個語系是同一份文字：雙語標題，各語言用自己的文字寫。
    chooseLanguage: "選擇語言 · Choose your language",
    languageZh: "繁體中文",
    languageEn: "English",
    changeLanguage: "改用其他語言",
    intro: "第一次使用，先設定登入這個控制台的密碼。",
    claimPlaceholder: "啟用碼",
    passwordPlaceholder: "新密碼（至少 8 個字）",
    confirmPlaceholder: "再輸入一次新密碼",
    submit: "開始使用",
    submitting: "設定中…",
    errorClaim: "啟用碼不對，請再確認",
    errorTooShort: "密碼至少要 8 個字",
    errorMismatch: "兩次輸入的密碼不一樣",
    errorTaken: "密碼已經設定過了，請用它登入；站台要求加入這個瀏覽器時，也用它加入",
    gotoLogin: "前往登入",
  },
  // T-ba62 首次安裝自動化的結果橫幅:設完初始密碼後,server 會自己把這台機器的
  // warden 裝好、把助理叫醒。這個橫幅只在「沒有全部成功」時出現,因為成功時座艙
  // 上有一個醒著的助理本身就是訊號;失敗時它是使用者唯一看得到的「為什麼」。
  onboarding: {
    titleFailed: "自動設定沒有全部完成",
    intro: "設完密碼之後,系統會自動幫你裝好這台機器、喚醒助理。這次有一步沒過:",
    stepInstallWarden: "安裝這台機器",
    stepWakeAssistant: "喚醒助理",
    // ── 失敗原因(T-0648)────────────────────────────────────────────────
    // 這幾句取代 server 送來的 reason。server 那一份是寫給工程師看的英文,橫幅
    // 其他每一個字都是讀的人的語言,只有那一句不是——而一句 server 端組出來的
    // 字串,座艙翻不動。鍵名就是 server 的 code(closed vocabulary)。
    //
    // 🔴 這裡只翻「整句都是固定文字」的那幾個 code。server 另外四個 code
    // (installer_unrunnable / uninstall_intent / wake_not_recorded /
    // wake_undispatched)的句子裡嵌著一段 Go 的錯誤字串,那段字就是診斷本身,
    // 翻成中文會把它弄丟——所以刻意不列在這裡,由座艙原樣顯示 server 的
    // reason。少一句中文,好過少一段診斷。
    //
    // ⚠️ 譯文是寫給使用者看的:exit code、launchd label 這種東西不進來(它們
    //    在下面的「詳細記錄」裡,那一區維持原文,那是給工程師的)。
    reasons: {
      install_failed:
        "這台機器沒有安裝成功，所以助理沒有被喚醒。下面是安裝當下的完整輸出。",
      roster_missing:
        "初始設定沒有完成。請重新啟動伺服器後再試一次。",
      assistant_missing:
        "初始設定沒有完成。請重新啟動伺服器後再試一次。",
      interrupted:
        "自動設定跑到一半被打斷了(伺服器在那當下重開),所以沒有做完。請到 監控 › 機器 › 「安裝」 自己裝這台機器,再把助理叫上線。",
      faulted: "自動設定中途出錯停住了。伺服器的記錄裡有當下的細節。",
    },
    detailShow: "顯示詳細記錄",
    detailHide: "收起詳細記錄",
    dismiss: "不再顯示",
  },
  // ── 派送失敗告示（T-7fa1）──────────────────────────────────────────────
  // 「按了喚醒卻什麼都沒發生」的唯一出口：server 回 activation_pending 時，這
  // 段字取代原本永遠轉不完的「喚醒中…」。
  //
  // 🔴 文案的範圍必須等於那個 bool 的範圍（review r1 BLOCKER-1）。第一版寫
  // 「指令沒有送達目標機器」＋兩條「去看機器在不在線」——那是**指名了一個
  // server 沒有告訴我們的原因**。reviewer 用兩支 server probe 證明
  // activation_pending=true 也會發生在「上一次 START 還在飛」與「重試 backoff
  // 窗內」，而後者的「最近操作」已經寫了正確且相反的診斷（wake_timeout：指令
  // 有送出去、是機器上的 claude 沒登入）。一句具體但錯誤的因果，比原本的沉默
  // 更糟——它會把人推向錯的方向。所以現在只說 bool 真的知道的事，原因寫成兩
  // 條並列可能，並把人指回比這裡更準的那一行。
  //
  // T-66a2 補充：wake_timeout 不再只有一句。server 若能證明那個 frame 被 pop
  // 出來卻沒寫上 socket，receipt 會改寫成「指令從來沒送到那台機器、別去看那
  // 台機器的 claude」——在「真的沒送到」的情況下反而和這段文案一致。這裡的
  // 推理不變：這段字知道的仍然比 last_op_reason 少，還是要把人指回那一行。
  //
  // T-b3d0 後續再補一種：目標機器**回報過**自己沒有 Claude Code、而 codex 是
  // 好的時候，receipt 會改寫成「把這位成員的執行環境改成 Codex」，不再叫人去
  // 看那台機器上根本不存在的 claude。結論一樣：last_op_reason 比這段字準。
  dispatchAlert: {
    wakeTitle: "這次沒有送出喚醒指令",
    wakeBody:
      "這次沒有送出喚醒，系統會在背景自動重試。",
    wakeStep1:
      "可能是目標機器沒有連線——到「監控」看它是否在線。",
    wakeStep2:
      "也可能是前一次喚醒還在重試中——請看這位成員的「最近操作」。",
    relocateTitle: "這次沒有送出搬移指令",
    relocateBody:
      "新機器已經指定好了，但這一次沒有派出搬移指令 —— 要收下這道指令的機器沒有連上。背景會繼續重試。",
    relocateStep1:
      "到「監控」看得到哪幾台機器不在線 —— 這道指令送不出去，就是因為要收下它的那一台沒有連上。",
    relocateStep2:
      "等那台機器連上，背景重試就會把這次搬移送出去 —— 不必重按，新指定的機器已經存下來了。",
  },
  // ── 主題的「身分名稱」(T-081b §6) ────────────────────────────────────────
  // 這個子樹裡的每一條,都是某個主題自己的 name —— 主題下拉選單裡的那一列、
  // 匯出檔案裡寫進去的 name、新建主題的預設名。主題包的 wording 覆寫**不准**
  // 碰它們:一旦可覆寫,匯入「精靈村」就會把內建主題也改叫精靈村,使用者從此
  // 找不到回去的那一列(owner 2026-07-27 回報)。
  //
  // 因此白名單產生器(scripts/gen-message-keys.mjs)整個跳過 themeIdentity 子樹
  // —— 規則掛在**結構**上,不是另外手維一份 key 清單:以後多一個內建主題,把它的
  // 名字放進這裡就自動不可覆寫。
  //
  // ⚠️ 場所稱呼不在這裡:導覽列的「辦公室」是 nav.office,照舊可被主題包換掉。
  themeIdentity: {
    office: "辦公室・深色（無背景）",
    officeLight: "辦公室・淺色（無背景）",
    officeShort: "深色",
    officeLightShort: "淺色",
    deskDay: "辦公室・晨光",
    deskDayShort: "晨光",
    deskDusk: "辦公室・暮色",
    deskDuskShort: "暮色",
    deskNight: "辦公室・夜燈",
    deskNightShort: "夜燈",
    illustratedMorning: "OffiCraft 插畫風・早上",
    illustratedMorningShort: "早上",
    illustratedNoon: "OffiCraft 插畫風・中午",
    illustratedNoonShort: "中午",
    illustratedDusk: "OffiCraft 插畫風・下午",
    illustratedDuskShort: "下午",
    illustratedNight: "OffiCraft 插畫風・晚上",
    illustratedNightShort: "晚上",
    newTheme: "新主題",
  },
  // ── 「內建 / 自訂」標籤 ────────────────────────────────────────────────────
  // 這裡放的不是任何主題的名字,而是「設定 › 主題」清單用來分組的標籤。所有講
  // 「內建 / 自訂」的介面共用這一份語意來源。
  //
  // 第三、四輪曾把它們設為不可覆寫,免得主題包把「自訂」改成「內建」讓分組說謊。
  // 第八輪放開 —— owner:「這是大家自己用的,自己要怎麼搞我們不用特別管,我們只要
  // 確定主題名稱不會隨著主題改變就好」。它們回到一般可覆寫用詞;上面的
  // themeIdentity 才是主題包唯一碰不到的子樹。
  themeMarkers: {
    builtinGroup: "內建",
    customGroup: "自訂",
  },
  // 按下請特助做事的按鈕後的視窗，每個按鈕共用。
  assistantAsk: {
    sentLead: "已交由 ",
    sentMid: " 處理：",
    sentEnd: "。",
    alreadySentLead: "已經交由 ",
    alreadySentMid: " 處理了。",
    alreadySentTail: "，沒有再送一次。",
    failedLead: "沒有送出：",
    close: "知道了",
  },
  channel: {
    menuTitle: "通道加密",
    askToJoin: "協助加入",
    askAction: "協助加入加密通道",
    askNextLead: "全部加入後，",
    askNextTail: " 會在聊天室告訴你。",
    askUnchanged: "名單沒有變",
    askNotNeeded: "全部都已改用加密通道，不需要協助。",
    askNoAssistant: "名冊上沒有特助，訊息沒有送出。",
    noAssistantOnRoster: "名冊上沒有特助。",
    channelDisabled: "這台 server 的加密通道沒有啟用（找不到身分金鑰）。",
    notViaChannelCannotEnforce: "要在走加密通道的瀏覽器上才能強制加密。",
    enforcePasswordPrompt: "要再次輸入密碼，才能啟動強制加密。",
    passwordJoinDisabled: "新的瀏覽器現在無法用密碼加入，所以還不能強制加密。要在 server 主機上修復，原因寫在 server 的啟動紀錄。",
    about: "連線可能會經過 Cloudflare、Tailscale 等中繼服務。經加密通道傳送的資料，在你的裝置與 OffiCraft 站台之間全程加密，中繼服務無法讀取內容。機器上線並更新後會自動加入；成員在重新聚焦後加入。全部加入後，按「強制加密」。",
    summary: "經加密通道傳送的資料，在你的裝置與 OffiCraft 站台之間全程加密，Cloudflare、Tailscale 等中繼服務無法讀取內容。",
    browserProtected: "這個瀏覽器走加密通道",
    browserLabel: "這個瀏覽器",
    browserNeedsReload: "需要重新載入",
    waitingFor: "還在等：",
    enforced: "已強制加密",
    notEnforced: "尚未強制加密",
    cancel: "取消",
    loadFailed: "讀取失敗",
    retry: "重試",
    enforceButton: "強制加密",
    enforceFailed: "強制加密失敗",
    legacyMemberHint: "重新聚焦這個成員就會改走加密通道",
    legacyMemberWaitHint: "等機器加入加密通道",
    machineNotJoinedHint: "等這台機器的 warden 自動升級並加入加密通道",
    machineOfflineNotJoinedHint: "開機後會自動加入加密通道",
    machineNotJoinedEnforceHint: "已強制加密，這台機器無法自己加入，要用新的安裝指令安裝（選單裡的「安裝」，在線時是「重新安裝」）",
    browserCannotUse: "這個瀏覽器不能使用加密通道，請改用其他瀏覽器。",
    browserCannotUseKeyStoreHint: "無痕視窗通常存不了金鑰。",
    blockedTitle: "控制台沒有載入",
    blockedNoControl: "這個瀏覽器已加入加密通道，但負責加密的背景程式沒有接管這個頁面。為了不以明文送出任何資料，控制台沒有載入。",
    blockedLayerFailed: "這個瀏覽器已加入加密通道，但負責加密的程式沒有啟動，或讀不到這個瀏覽器存的加入紀錄。為了不以明文送出任何資料，控制台沒有載入。",
    blockedEnforce: "這個站台只接受加密通道，而這個瀏覽器還沒有加入。請改用已加入的瀏覽器。沒有已加入的瀏覽器時：在 server 主機上用這個站台的設定執行 ocserverd channel-enforce off，在這個瀏覽器登入一次（登入時就會加入），再到個人選單的「通道加密」重新按「強制加密」。",
    blockedDetail: "原因：",
    blockedReload: "重新載入",
    reloadBannerTitle: "這一頁要重新載入",
    reloadBannerBody: "這個瀏覽器剛在另一個分頁加入加密通道。這一頁在重新載入前不會送出任何操作；還沒送出的內容會在重新載入時消失，請先複製起來，再按「重新載入」。",
    reloadBannerBodyNotCarried: "這一頁的請求不再經過加密通道。這一頁在重新載入前不會送出任何操作；還沒送出的內容會在重新載入時消失，請先複製起來，再按「重新載入」。",
    reloadBannerAria: "加密通道狀態",
    sendHeldForReload: "這一頁要先重新載入才能送出。請先把這段內容複製起來，再按上方的「重新載入」。",
    blockedForget: "讓這個瀏覽器退出加密通道",
    blockedForgetConfirm: "退出後，站台沒有強制加密時，之後的登入與資料都不經加密通道送出；站台只接受加密通道時，會改為顯示登入頁，用密碼或通行密鑰登入的同時重新加入。加密通道用不了，也可能是有人刻意切斷連線，好讓你改用不經加密通道的連線；不確定原因時，先按「重新載入」再試，或在 server 主機上確認。",
    blockedForgetNote: "退出後這個瀏覽器改回直接連線；站台只接受加密通道時，它會改為顯示登入頁，用密碼或通行密鑰登入的同時重新加入。",
    blockedKeyRemoved: "站台不再接受這個瀏覽器的加密通道金鑰（例如在 server 主機上重設過），所以控制台沒有載入。按「重新加入」：這個瀏覽器會忘掉舊金鑰並重新整理；登入還沒過期時，它會自己用新的金鑰加入，否則在你登入時加入。站台只接受加密通道時，改用密碼或通行密鑰加入，加入後就直接登入。",
    blockedRejoin: "重新加入",
    blockedServerKeyChanged: "站台出示的金鑰跟這個瀏覽器記住的不一樣。可能有人在你和站台之間攔截連線，也可能是站台的身分金鑰被換掉了。控制台沒有載入，也沒有送出任何資料。不確定原因時不要繼續，先在 server 主機上確認。",
    blockedRememberedKey: "這個瀏覽器記住的 server 金鑰指紋：",
    blockedForgetKeyChanged: "我確定站台的金鑰換過了，讓這個瀏覽器退出加密通道",
    blockedForgetKeyChangedConfirm: "退出後，這個瀏覽器下次加入時會信任站台當時出示的金鑰。只有在你確定站台的身分金鑰真的換過時才這麼做；如果是有人攔截連線，退出後的登入會以明文經過他。",
    blockedUnreachable: "這個瀏覽器已加入加密通道，但現在連不上站台的加密通道。為了不以明文送出任何資料，控制台沒有載入。通常是網路或站台暫時中斷，稍後按「重新載入」再試。",
    requestChannelUnavailable: "加密通道連不上，這個請求沒有送出。",
    requestChannelKeyRefused: "站台不再接受這個瀏覽器的加密通道金鑰，這個請求沒有送出。",
    requestChannelServerKeyChanged: "站台出示的金鑰跟這個瀏覽器記住的不一樣，這個請求沒有送出。",
    requestTechnicalDetail: "技術細節：",
    machineConflictHint: "用安裝指令重新安裝這台機器",
    machineRevokedHint: "這台機器的金鑰已撤銷，要用新的安裝指令重新安裝",
    machineJoinedHint: "這台機器已加入加密通道",
  },
  profile: {
    title: "個人檔案",
    rename: "改名",
    renamePlaceholder: "輸入名字",
    preferences: "偏好設定",
    logout: "登出",
    back: "偏好設定",
    theme: "主題",
    themeEntryLabelLead: "主題：",
    themeEntryLabelTail: "，開啟主題設定",
    themeEntryLabelTagLead: "（",
    themeEntryLabelTagTail: "）",
    themeEntryScheduled: "依時段",
    themeEntrySeasonal: "應景",
    themeAdd: "新增",
    themeImport: "匯入",
    themeExport: "匯出",
    themeEdit: "編輯",
    themeDelete: "刪除",
    themeImportTitle: "匯入主題",
    themeImportPlaceholder: "在此貼上主題 JSON…",
    themeChooseFile: "選擇 .json 檔",
    themeConfirmImport: "匯入",
    themeImportLinkLabel: "…或貼一條連結匯入",
    themeImportLinkPlaceholder: "https://…/theme.json",
    themeImportFromLink: "抓取並匯入",
    themeImportLinkWorking: "抓取中…",
    themeImportLinkFailed: "抓不到那條連結",
    themeImportLinkShareNote:
      "拿到這條連結的人都能看到這套主題（包含裡面的私人圖片）。連結不會過期，也無法單獨收回。",
    themeImportDup: "已經有同一套自訂主題",
    themeImportSeasonalId: "這個 id 保留給內建的應景主題，請改掉主題的 id 再匯入",
    themeImportReadFailed: "讀取檔案失敗",
    themeLimitReached: "自訂主題數量已達上限",
    themeImportSkippedLead: "已匯入,但有",
    themeImportSkippedMid: "個用詞代碼不認得、已略過:",
    themeImportSkippedMore: "等",
    themeEditTitle: "編輯主題",
    themeNameLabel: "名稱",
    language: "語言",
    langZh: "中文",
    langEn: "English",
    languageSub: "成員對你使用的語言也跟著換（成員下次開機生效）。",
    pushContactEmail: "通知信箱",
    pushContactEmailPrivacy: "必須填寫此信箱才能寄送通知；此信箱會提供給瀏覽器的推播服務，請使用可公開的信箱。",
    pushContactEmailPlaceholder: "name@company.com",
    pushContactEmailError: "請填入可公開使用的信箱。",
    layout: "版面",
    layoutNarrow: "窄版",
    layoutWide: "寬版",
    seasonalTheme: "顯示應景主題",
    changePassword: "修改密碼",
    currentPasswordPlaceholder: "目前密碼",
    newPasswordPlaceholder: "新密碼（至少 8 個字）",
    confirmPasswordPlaceholder: "再輸入一次新密碼",
    save: "儲存",
    saving: "儲存中…",
    pwdChanged: "密碼已更新",
    pwdErrorCurrent: "目前密碼不對",
    pwdErrorTooShort: "新密碼至少要 8 個字",
    pwdErrorMismatch: "兩次輸入的新密碼不一樣",
    // 共用「同時驗證中」名額額滿回的 429,不是失敗次數——那個計數器已經不存在,
    // 所以登入打錯幾次不可能觸發這個。少了這個分支會顯示成「目前密碼不對」,
    // 於是 owner 會被告知他正確的密碼是錯的。要等的是一下下,不是幾分鐘。
    pwdErrorThrottled: "目前同時處理的驗證太多 — 請稍候再試",
    // ── 第二因子(TOTP) ──
    mfa: "兩步驟驗證",
    mfaSubOff: "未開啟 — 你的密碼是唯一的鑰匙",
    // 出貨旗標。獨立一句,因為「這台 server 沒開放這個功能」跟「你還沒去設定」
    // 是兩件事;混在一起會讓人去找一個刻意不存在的按鈕。
    mfaSubUnavailable: "這台伺服器未啟用此功能",
    mfaOfferIntro:
      "這台伺服器尚未開放兩步驟驗證。開放之後才能設定——這只是讓選項出現，不會替任何人開啟。",
    mfaOfferOn: "為這台伺服器開放兩步驟驗證",
    mfaOfferOff: "關閉這台伺服器的此功能",
    // 明講,因為這正是這個旗標的安全性重點。
    mfaOfferOffHint:
      "這只會把設定入口收起來。已經開啟的第二因子仍然會在登入時被要求，也仍然可以從上面關掉。",
    mfaErrorOffer: "無法變更這個設定",
    mfaSubOn: "已開啟 — 登入時需要驗證器的驗證碼",
    mfaIntro:
      "每次登入都要再輸入一次手機驗證器 App 的驗證碼。如果這台伺服器可以從外部連進來，建議開啟。",
    mfaEnrollStart: "設定兩步驟驗證",
    mfaEnrollStarting: "準備中…",
    mfaScanQrHint: "用驗證器 App 掃描，或手動輸入下面的設定金鑰。",
    mfaQrAlt: "兩步驟驗證的設定 QR code",
    mfaScanHint: "把這組金鑰加進驗證器 App，然後輸入它顯示的驗證碼來確認。",
    mfaSecretLabel: "設定金鑰",
    mfaOpenInApp: "用驗證器 App 開啟",
    mfaCodePlaceholder: "6 位數驗證碼",
    // 啟用時要重新驗密碼:裝上一個因子和移除它一樣具破壞性,被偷的 session
    // 不該做得到。
    mfaActivateHint: "請輸入密碼與驗證器顯示的驗證碼來確認。",
    mfaErrorActivate: "密碼或驗證碼錯誤",
    // 這種 401 其實是 session 死了、不是憑證錯。這些表單刻意不在 401 時彈回
    // 登入牆(憑證錯必須留在原地當 inline error),所以過期要明講。
    mfaErrorSession: "登入階段已過期，請重新登入",
    mfaActivate: "確認並開啟",
    mfaActivating: "確認中…",
    mfaActivated: "兩步驟驗證已開啟",
    mfaDisable: "關閉兩步驟驗證",
    mfaDisableHint:
      "需要密碼和目前的驗證碼。如果驗證器已經遺失，請改在這台機器上執行 `ocserverd mfa-disable`。",
    mfaDisabling: "關閉中…",
    mfaDisabled: "兩步驟驗證已關閉",
    mfaErrorDisable: "密碼或驗證碼錯誤",
    // 與「驗證碼錯」是不同的失敗:這裡是根本讀不到目前狀態,所以不知道該給
    // 什麼選項。用「驗證碼錯誤」會指涉一組 owner 根本沒送出的驗證碼。
    mfaErrorLoad: "讀不到兩步驟驗證的狀態",
    mfaRetry: "重試",
    accountSecurity: "帳號安全",
    // ── 通行密鑰(WebAuthn) ──
    passkeys: "通行密鑰",
    passkeysLoading: "讀取中…",
    passkeysEmpty: "還沒有註冊任何通行密鑰",
    passkeysErrorLoad: "讀不到通行密鑰清單",
    passkeyRpLabel: "綁定網址",
    passkeyCreatedLabel: "建立於",
    passkeyLastUsedLabel: "最後使用",
    passkeyNeverUsed: "尚未使用",
    passkeyNotUsableHere: "此網址無法使用",
    passkeyCloneWarning: "可能被複製，建議刪除",
    passkeyDelete: "刪除",
    passkeyDeleteConfirmTitle: "刪除這把通行密鑰？",
    passkeyDeleteConfirmBody:
      "刪除後就不能再用它登入。已經用它登入的分頁會維持登入，直到登入效期到期或改密碼。",
    passkeyDeleteCancel: "取消",
    passkeyDeleteFailed: "刪除失敗，請再試一次",
    passkeyAddTitle: "新增通行密鑰",
    passkeyNamePlaceholder: "裝置名稱（例如 Eva 的 MacBook）",
    passkeyAdd: "新增通行密鑰",
    passkeyAdding: "等待瀏覽器…",
    passkeyAdded: "通行密鑰已新增",
    passkeyCancelled: "已取消，沒有新增通行密鑰。需要時可以再試一次。",
    passkeyDuplicate: "這個裝置已經有這台伺服器的通行密鑰了",
    passkeyBrowserFailed: "瀏覽器無法建立通行密鑰",
    passkeyUnsupported: "此瀏覽器版本不支援通行密鑰，請更新瀏覽器",
    passkeyNoToJSON: "這個瀏覽器或擴充功能無法建立通行密鑰，請更新後再試。",
    passkeyErrorLead: "無法完成：",
  },
  chat: {
    offlineTitleSuffix: "目前離線",
    offlineHint: "這位成員目前不在線上，喚醒後才能開始對話。",
    // T-94c1: offline/stopped can now be messaged (queues until wake).
    offlineQueueHintLead: "你仍可在下方留言，",
    offlineQueueHintTail: "上線後就會讀到。",
    // T-94c1 wake row (offline/stopped composer): queue notice + in-place wake.
    wakeQueueHintSuffix: "目前離線中 — 訊息會排隊，或立即喚醒上線",
    stoppingQueueHintSuffix: "正在停止 — 訊息會排隊",
    wakeButton: "喚醒",
    wakePending: "喚醒中…",
    emptyRange: "這個範圍還沒有訊息",
    threadLoading: "正在載入對話…",
    inputPlaceholder: (name: string) => `回覆 ${name}…`,
    composerPeerLeft: "該成員已離開，無法再傳訊息",
    me: "我",
    // 系統自動訊息的發話者標籤(T-ba04 轉派交接通知等,sender="system")
    systemSender: "系統",
    send: "送出",
    imageTooLarge: "圖片太大（上限 20 MB）",
    pastedImageAlt: "貼上的截圖",
    imageAlt: "聊天圖片",
    viewImageLabel: "檢視原圖",
    attachLabel: "附加檔案",
    mentionListLabel: "提及成員",
    attachTooLarge: (maxMb: number) => `檔案太大（上限 ${maxMb} MB）`,
    // 件數上限防呆:一則訊息最多帶 N 個附件(超過的不入列)。
    attachTooMany: (max: number) => `一則訊息最多附 ${max} 個檔案`,
    outgoingSending: "傳送中…",
    outgoingUnsent: (size: string) => `未送出 · ${size}`,
    outgoingUnsentNote: "未送出",
    outgoingResend: "重新傳送",
    removeAttachmentLabel: "移除附件",
    downloadAttachment: "下載",
    read: "已讀",
    // T-48:最新一則不在視窗內時右下角浮出的圓形箭頭;以及取代它的新訊息
    // 預覽列上的關閉鈕。(舊的「有新訊息」藥丸連同它的固定句子一起退場——
    // 預覽列直接寫出寄件者與那一行內容。)
    jumpToLatest: "回到最新訊息",
    newMsgPreviewDismiss: "關閉新訊息預覽",
    // M2 批次 19 未讀跳轉:帶未讀進房時,第一則未讀訊息上方的細分隔線。
    unreadBelow: "以下為尚未閱讀的訊息",
    // T-bf82 往上捲載入更多:歷史撈完(hasMore=false)時,訊息串頂端的
    // 「已到最早訊息」標記。
    historyStart: "已到最早訊息",
    // 🔴 T-b0bb:重抓回來的最新一頁接不上本地已有的最新一則,而往回補頁
    // 也沒能接上(超過上限或補頁請求失敗)⇒ 這條對話的中間少了幾則,
    // 少幾則、少哪幾則都不知道。這一句存在的唯一理由是:server 已經把那
    // 幾則標成已讀了,所以未讀數不會透露、畫面也不會有任何異狀 ——
    // 不說出來就等於沒發生。
    gapSuspected: "這條對話可能缺了一段訊息(沒能補齊)",
    // 🔴 T-48:跳到原訊息(或別人留著的連結)指向的那一則,server 說沒有這
    // 一則(開窗請求 404,不是空白頁)。畫面會退回底部 —— 光是這樣就正好是
    // 這張票剛拿掉的那個安靜的謊:跟跳成功長得一模一樣。所以要在畫面上說
    // 出來。
    jumpTargetMissing: "找不到那則訊息,可能已經被清掉了",
    jumpTargetInterrupted: "定位被較新的訊息打斷了,那則訊息還在",
    jumpTargetUnreachable: "現在讀不到那則訊息,連線好像卡了一下",
    jumpTargetRetry: "再試一次",
    jumpTargetMissingDismiss: "關閉這則提示",
    // 訊息流的 LINE 式日期分隔線(跨日處置中 pill;捲動時 sticky 浮在頂端)。
    // weekday 0=週日 … 6=週六;非今年才帶年份(LINE 慣例)。
    dateToday: "今天",
    dateYesterday: "昨天",
    dateOn: (month: number, day: number, weekday: number) =>
      `${month}月${day}日 (週${"日一二三四五六"[weekday]})`,
    dateOnYear: (year: number, month: number, day: number, weekday: number) =>
      `${year}年${month}月${day}日 (週${"日一二三四五六"[weekday]})`,
    // 兩個成員(agent)彼此對話的段落預設收合，避免洗版;點擊展開/收合。
    // 英文有單複數(message / messages),中文用量詞「則」沒有 —— 靜態片段表達
    // 不了那個 s,所以拆成單數／複數兩條可覆寫字串,分支留在 compose.ts;中文
    // 兩條填一樣的字。
    interAgentExpandOne: "則成員間對話 · 展開",
    interAgentExpandMany: "則成員間對話 · 展開",
    interAgentCollapse: "收合成員間對話",
    // M2-3 對話檔案/圖片庫:標題列圖示開啟的面板。M2 批次 16 起收錄該成員
    // 「全部對話」的附件(owner↔成員雙向 + 成員↔其他 agent 雙向),
    // 並分「圖片 / 檔案」兩個分頁(各自誠實空狀態)。
    waitingRepliesLink: "這位成員還沒回的請示卡",
    tasksLink: "查看這位成員未完成的任務",
    roleSettingsLink: "開啟這個角色的定義設定",
    galleryLabel: "檔案與圖片",
    suggestedRepliesLabel: "建議回覆",
    suggestedRepliesSub: "與這位成員對話、回覆他開的請示卡時可一鍵帶入的句子。",
    suggestedRepliesEmpty: "這位成員還沒有專屬的句子。",
    suggestedRepliesEditGlyph: "＋",
    suggestedRepliesEditChip: "常用回覆",
    suggestedRepliesLoadError: "載入失敗，點輸入框下方的「＋ 常用回覆」重試",
    suggestedRepliesSaveError: "建議回覆沒有存成功，畫面已換回伺服器上的內容。",
    suggestedRepliesClose: "關閉",
    galleryTabImages: "圖片",
    galleryTabFiles: "檔案",
    galleryEmptyImages: "還沒有圖片",
    galleryEmptyFiles: "還沒有檔案",
    // M2 批次 18:上傳者篩選(選項由實際附件的寄件者動態生成,與圖片/檔案分頁
    // 疊加生效)。T-51 ② 把它從 chip 列改成下面那個勾選下拉。
    gallerySenderFilterLabel: "依上傳者篩選",
    gallerySenderAll: "全部",
    // T-51 ②:chip 列改成 Jira 式的勾選下拉(owner 逐字:「或是像 jira 一樣,
    // 你可以打開時,展開一個下拉式選單做勾選就好」)。收起時只有一行;**刻意沒有
    // 搜尋框** —— 早期版本放過一個,owner 2026-09-02 直接說「不需要有搜尋這功能」,
    // 而這個控制項本來就是為了「我怎麼會知道有誰,沒辦法打字」而生的;名單按件數
    // 排序,值得找的人已經在上面。
    gallerySenderSelected: (n: number) => `已選 ${n} 位`,
    gallerySenderClear: "清除選取",
    // 有篩選在的空狀態。刻意跟 galleryEmptyImages／galleryEmptyFiles 分開:那兩句
    // 講的是這個圖庫,這一句講的是這個篩選;篩選在的時候說前者,等於告訴使用者他的
    // 檔案不見了。
    galleryEmptyFiltered: "選取的上傳者在這個分頁沒有檔案",
    galleryClose: "關閉檔案與圖片",
    searchOpen: "搜尋這段對話",
    searchPlaceholder: "搜尋這段對話",
    searchPrev: "上一個（較舊的）符合訊息",
    searchNext: "下一個（較新的）符合訊息",
    searchList: "搜尋結果列表",
    searchExit: "結束搜尋",
    searchResultsTitle: "搜尋結果",
    searchClose: "關閉搜尋結果列表",
    searchCountSep: "/",
    searchLoading: "搜尋中…",
    searchFailed: "搜尋失敗，請再試一次",
    searchOrderHint: "從最新的開始列出",
    searchLoadOlder: "載入更早的結果",
    searchEmptyLead: "找不到含「",
    searchEmptyTail: "」的訊息",
    galleryPreviewHint: "開新分頁預覽",
    galleryDownloadHint: "下載",
    // .md 附件的座艙內預覽(T-a1c4):與下載分開的動作;overlay 內用
    // Markdown.tsx render(不是開新分頁看原始碼)。
    // T-7bc2: the chip itself is the trigger now — no separate "action" label.
    mdPreview: {
      // 壞掉的 JSON 不給一片空白、也不給錯誤畫面：讀者是來看內容的，而內容
      // 就算不是合法 JSON 也還是讀得懂。原文照顯示，另外用一行講明為什麼沒
      // 有縮排。（owner rc-38132b95dcf7 圈 [1]）
      jsonUnparseable: "JSON 格式錯誤，以下照檔案原文顯示。",
      xmlUnparseable: "XML 格式錯誤，以下照檔案原文顯示。",
      yamlUnparseable: "YAML 格式錯誤，以下照檔案原文顯示。",
      csvUnparseable: "CSV 格式錯誤，排不成表格，以下照檔案原文顯示。",
      csvTooLarge: "CSV 太大，不排成表格，以下照檔案原文顯示。",
      unavailableHere: "此檔案無法在這裡預覽。",
      playbackSpeed: "播放速度",
      download: "下載",
      edit: "編輯",
      close: "關閉預覽",
      loading: "載入預覽中…",
      error: "無法載入預覽",
      // T-59 —— 一側指向文件的比較。沒有自帶標題時兩欄的預設標題，以及
      // 「這一側是活的」那個標記：同一條連結下個月點開會顯示不一樣的差異，
      // 讀者必須從畫面上看得出來，而不是自己推。
      diffSideCurrent: "目前存檔內容",
      diffSideSeed: "預設內容",
      diffSideRevision: (id: string) => `版本 #${id}`,
      diffSideLive: (label: string, at: string) => `${label}（讀取於 ${at}，之後會不一樣）`,
      // 比較畫不出來，因為**有一側已經不在了**：附件被回收，或版本已經被
      // 修剪掉。直說，因為另一條路——只畫倖存的那一側——會把它每一行都標成
      // 刪除，那不是「少了一半」，是一個很有自信的錯答案。
      diffSideGone: "這個比較有一側已經不在了，畫不出來。",
      // 單獨看某一側時顯示，帶讀者回到比較畫面而不是關掉整個視窗——他是從
      // 比較裡面點進來的。
      diffSideBack: "回到比較",
      unavailable: "此檔案無法預覽，請下載",
      // T-36 — 同樣是「這裡畫不出來」，但當上面那顆「在新頁面顯示」在的時候，
      // 就不該再叫他去下載：他這張票要的就是不用再複製去別的地方貼。
      unavailableOpenInNewTab: "此檔案無法在這裡預覽，請用上方的「在新頁面顯示」開啟。",
      // T-36 — 用一個獨立分頁打開這個附件（走分享連結），只出現在瀏覽器會直接
      // 顯示、而不是下載的檔案上。
      openInNewTab: "在新頁面顯示",
      // T-51 ① — the two paging chevrons. They are the ONLY control for a
      // zoomed image or a text file, where the arrow keys stay with the pan and
      // the scroll, so the accessible name has to stand on its own.
      previous: "上一個",
      next: "下一個",
      zoomControls: "縮放圖片",
      zoomIn: "放大",
      zoomOut: "縮小",
      resetZoom: "重設縮放比例",
      resetZoomLabel: (percent: number) => `${percent}%，重設縮放比例`,
      pan: "拖曳圖片移動，或用方向鍵捲動",
      comments: {
        toggle: "註解",
        panelTitle: "文件註解",
        add: "加註解",
        inputLabel: "註解內容",
        inputPlaceholder: "寫下你對這段的意見",
        save: "儲存",
        cancel: "取消",
        edit: "編輯註解",
        remove: "刪除註解",
        empty: "在文件中選取一段文字或點一張圖片，再按「加註解」。",
        imageExcerpt: (name: string) => `圖片：${name}`,
        emptyTextOnly: "在文件中選取一段文字，再按「加註解」。",
        emptyFrame: "在頁面上選取一段文字再按「加註解」、點可註解的位置（滑過時有外框），或按「對整份文件加註解」。",
        emptyFrameWholeOnly: "這個頁面只能按「對整份文件加註解」。",
        addWholeDocument: "對整份文件加註解",
        wholeDocument: "整份文件",
        anchorExcerpt: (label: string, id: string) => `位置：${label}（#${id}）`,
        excerptNotFound: "文件中找不到這段原文，註解仍會送出。",
        imageNotFound: "文件中找不到這張圖片，註解仍會送出。",
        recipientLabel: "送給：",
        recipientUnknown: "不知道這份文件該送給誰，無法送出。",
        recipientGone: "對方已不在名冊上（已移除或已釋出），無法送出。",
        recipientNotMember: "這份文件不是成員寄出的，無法直接送出註解。",
        send: "送出給 AI",
        sendFailed: "送出失敗，註解已保留",
        bubble: (excerpt: string) => `前往註解：${excerpt}`,
        bubbleCount: (n: number) => `${n} 則註解`,
        showInDocument: "在文件中顯示這段原文",
        collapseList: "收合註解清單",
        expandList: "展開註解清單",
      },
    },
    // 對方訊息動作裡的「放大閱讀」：把這則訊息本文丟進同一個
    // 全幅 overlay 讀（長回覆在對話欄裡很難讀）。自己發的訊息沒有。
    expandMessage: "放大閱讀",
    // 刪除：只出現在 owner 自己 24 小時內的一般訊息的動作裡；無法復原，所以先確認。
    // deletedPlaceholder 是刪除後那一列本身（點了在彈窗看原文），deletedQuote 是引用到
    // 已刪除訊息的引用列。deleteFailed 只在伺服器沒給理由時用。
    deleteAction: "刪除",
    copyMessage: "複製訊息",
    messageCopied: "已複製",
    messageCopyFailed: "複製失敗",
    // 手指長按訊息的選單：selectText 進入那一則的選取模式；messageActions 是選單
    // 本身的名稱（螢幕閱讀器讀）。選取模式的底部列：selectionMode 是它的名稱，
    // 三顆按鈕 selectionReply／copySelection／selectionCancel 用短字，節慶主題不改
    // 這三個。
    selectText: "選取文字",
    messageActions: "訊息動作",
    selectionMode: "選取模式",
    copySelection: "複製",
    selectionReply: "回覆",
    selectionCancel: "取消",
    deleteConfirmTitle: "刪除這則訊息？",
    deleteConfirmBody: "無法復原。",
    deleteConfirm: "刪除",
    deleteFailed: "刪除失敗，請稍後重試",
    deletedPlaceholder: "此訊息已刪除",
    deletedQuote: "已刪除的訊息",
    // T-4e95「回覆這則」：每則訊息動作裡的回覆入口、輸入框上方的「正在回覆」
    // 橫幅與它的 x，以及訊息上方那條指回原訊息的引用列。
    // replyQuoteGone 是**訊息列**的落空文案，而且是固定的：被引用的那則訊息
    // 已經不在了（被清掉、或發話的成員已經移除）。它不重試、不補撈、不會在
    // 下一個事件來時自己變成別的樣子——因為 2026-08-21 起，引用內容是伺服器
    // 每次讀取都現組後隨訊息一起送來的，前端沒有「還沒撈到」這個狀態。
    replyAction: "回覆這則",
    replyExcerptAction: "回覆這段",
    replyExcerptTooLong: (max: number) => `選取超過 ${max} 字`,
    replyingTo: (name: string) => `正在回覆 ${name}`,
    replyCancel: "取消回覆",
    // 🔴 文案跟著行為改（owner 2026-08-21 裁定）。它以前叫「跳到原訊息」，因為
    // 那時它真的會把對話捲到那一列。現在它不捲任何東西：它把那一則重新撈回來，
    // 丟進放大閱讀的同一個覆蓋層。按鈕寫「跳到」卻跳出一個對話框，就是在每一條
    // 回覆列上說一句小謊，所以字跟著機制一起換。
    replyQuoteJump: "看原訊息",
    replyQuoteGone: "這則訊息已不存在",
    // replyQuoteJump 背後那次讀取失敗了。它**不是**在說原訊息在不在——那是
    // replyQuoteGone 的工作，而且那句話長在引用列本身上。這句只說「這次沒拿
    // 到」，而且只說一次，就說在剛剛被按的那顆按鈕旁邊。
    replyQuoteOpenFailed: "拿不到這則訊息",
    // 🔴 橫幅的落空文案跟訊息列的**不是同一句**，而且不可以互換。
    // 訊息列問的是「伺服器這次讀取有沒有把被引訊息組出來」——組不出來就是真的
    // 沒了，所以那裡有資格斷定「這則訊息已不存在」。
    // 橫幅問的是完全另一件事：它只查得到**已載入視窗**裡的訊息（messageById），
    // 而 owner 往上捲載入 scrollback、瞄準一則舊訊息、切走再切回來只載最新一頁
    // 之後，那則訊息還在、照送也會成功（sent.reply_to 掛得對、讀回來的
    // reply_to_chat 內容完整），橫幅卻查不到它。拿訊息列那句斷言來畫這個狀態，
    // 就是對 owner 說一句可以被他自己證偽的假話。
    // 所以橫幅講的是**與狀態無關的實話**：正在回覆的是較早的一則訊息。
    replyingToEarlier: "正在回覆較早的一則訊息",
    // 引用列自己的無障礙名稱。本 repo 沒有 sr-only／visually-hidden utility
    // （見 MemberCard.presence-a11y.test.tsx），所以「這句是引用的，不是這個人
    // 現在說的」這件事只能靠 aria-label 帶。少了它，一則回覆在無障礙樹上會被
    // 攤平成「Mira。Mira。他說的。看原訊息。我說的」——這功能唯一要傳達的
    // 資訊，螢幕閱讀器使用者剛好聽不到。replyQuoteRole 是原訊息已不存在、
    // 沒有作者可標時用的，replyQuoteRoleWho 是標得出作者時用的。
    replyQuoteRole: "引用",
    replyQuoteRoleWho: (name: string) => `引用 ${name}`,
  },
  mp: {
    back: "返回",
    roleLink: (role: string) => `角色定義：${role}`,
    backToReplies: "返回請示",
    backToTasks: "返回任務",
    avatarUpload: "更換頭像",
    avatarsTitle: "頭像",
    avatarsOpen: "設定頭像",
    avatarsClose: "關閉",
    avatarSlotDefault: "預設",
    avatarSlotUpload: "上傳",
    avatarSlotReplace: "更換",
    avatarSlotRemove: "移除",
    avatarSlotThemeHint: "沿用主題頭像",
    avatarSlotDefaultHint: "沿用預設",
    avatarBusy: "處理中…",
    avatarTypeError: "只支援 PNG、JPEG、WEBP 或 GIF",
    avatarTooLarge: "圖片不可超過 256 KiB",
    avatarSaveError: "頭像儲存失敗，請稍後重試",
    rename: "改名",
    renamePlaceholder: "輸入名字",
    wake: "喚醒",
    change: "更改",
    modelReportedTag: "最近一次開機回報",
    settingsNoteOnline: "按下後，它會先把手上的事收尾，再用新設定重新開起來。",
    settingsNoteAfterStop: "按下後會存下新設定，它停下後會用新設定重新開起來。",
    settingsNoteWake: "按下後會用這些設定開起來。",
    settingsNoteWaking:
      "按下後會存下新設定：換了機器會移到新機器、用新設定重新開起來；只換型號、執行環境或思考強度，下次開起來才生效。",
    settingsIntentNoteReported: "上方顯示的是目前實際使用的模型，可能和這裡的設定不同。",
    wakeManual: "手動喚醒",
    forceStopConfirmTitle: "強制停止?",
    forceStopConfirmBodyLead: "立即強制停止",
    forceStopConfirmBodyTail:
      "——跳過正常收尾，進行中未存的工作會遺失。",
    forceStopConfirmAction: "強制停止",
    forceStopBusy: "停止中…",
    model: "模型",
    agentRuntime: "AI 執行環境",
    effort: "思考強度",
    effortOf: {
      low: "低",
      medium: "中",
      high: "高",
      xhigh: "極高",
      max: "最高",
    } as Record<Effort, string>,
    // model/effort 可設定（M2-2）— launch intents, 變更於下次喚醒生效
    // （編輯鈕本身用全站共用的 settings.edit 樣式/文案）
    modelEffortSave: "儲存",
    modelEffortCancel: "取消",
    modelPlaceholder: "自訂模型字串（留空用預設）",
    modelMachineDefault: "使用此機器的 Codex 預設模型",
    claudeAccount: "Claude Account",
    codexAccount: "Codex Account",
    modelCallLastSuccess: "最後一次模型呼叫成功",
    modelCallLastSuccessAgoTail: "前",
    modelEffortError: "儲存失敗，請稍後重試",
    stopError: "操作失敗，請稍後重試",
    runtime: "運行狀況",
    machine: "機器",
    machineMovingToLabel: "→ 要換到",
    // The same 「→ …」 shape the machine cell has always used, widened to the
    // other three configurable cells (T-7f28). 「換到」 reads as a place;
    // 「換成」 reads as a value — one word each, so the two never blur.
    pendingChangeLabel: "→ 要換成",
    // The wind-down line. It replaces 「上次重新聚焦」 while a window is open:
    // that phrasing reads as history, and the owner needs to know the change
    // is being APPLIED right now.
    windDownForChangeLabel: "正在收尾以套用你的改動",
    windDownDeadlineLabel: "正在收尾，已給死線",
    windDownByLabel: "最晚",
    windDownEffectSuffix: "生效",
    standby: "待命中",
    context: "記憶用量",
    compactionCount: (n: number) => `記憶壓縮次數：${n}`,
    refocus: "重新聚焦",
    refocusOfflineHint: "僅線上可重新聚焦",
    refocusing: "聚焦中…",
    refocusDone: "已送出",
    refocusError: "聚焦失敗",
    // persistent note after a refocus is submitted — the compaction happens on
    // the agent side asynchronously, so "已送出" (not "已完成") is the honest state.
    refocusSubmittedNote: "已送出重新聚焦 · 成員整理記憶中…",
    refocusSinceLabel: "上次重新聚焦",
    // fleet remote-ops stage 1 — 最近操作 (last warden op receipt)
    lastOp: "最近操作",
    lastOpStart: "喚醒",
    lastOpStop: "停止",
    lastOpOk: "成功",
    lastOpFail: "失敗",
    lastOpLogLabel: "查看記錄",
    lastOpCodexFamilyMissing: (version: string | null, family: string, available: string) =>
      `這台機器的 Codex（${version ? `版本 ${version}` : "版本不明"}）沒有 ${family} 系列的型號，可用：${available}`,
    lastOpCodexFamilyUnreadable: (version: string | null, family: string) =>
      `讀不到這台機器 Codex（${version ? `版本 ${version}` : "版本不明"}）的型號清單，無法決定 ${family} 要用哪個型號`,
    lastOpCodexFamilyOldWarden: (machine: string, family: string, noSubstitute: boolean) =>
      `機器「${machine}」上的 OffiCraft 程式是舊版，還不認得 Codex 型號系列 ${family}；請更新那台機器上的 OffiCraft 程式，或改設完整的型號名稱${noSubstitute ? "。不會改派到其他機器" : ""}`,
    lastOpNotLoggedIn: (machine: string, runtime: string) => `${machine} 未登入 ${runtime}`,
    estimatedCost: "估計$",
    costReset: "歸零",
    costResetHint: "把這個成員的累計估計花費歸零。按下去救不回來。",
    costResetConfirm: "確定歸零",
    costResetError: "歸零失敗，數字沒有被清掉。",
    costResetConfirmBodyLead: "這會把目前累計的 ",
    costResetConfirmBodyTail:
      " 歸零，從 0 重新開始累積。這個數字沒有留在任何其他地方，清掉就回不來了。",
    terminal: "終端 · TMUX",
    copyCommand: "複製指令",
    copied: "已複製",
    terminalHint: "在你自己的終端機貼上執行，即可接上這個成員的 session。",
    terminalUnavailable: "目前的伺服器版本不支援連線指令，請更新伺服器。",
    initialPrompt: "初始 prompt",
    promptLoading: "載入中…",
    promptError: "讀取初始 prompt 失敗",
    promptRetry: "重試",
    initialPromptNote:
      "這是依目前設定組裝的預覽，可能與這位成員實際開機時收到的內容不同。",
    // ── 判準 Insight（T-3809）——角色誌的第二塊。──
    insight: "判準",
    insightLoading: "載入中…",
    insightError: "讀取判準失敗",
    insightEmpty:
      "這個角色還沒有判準。",
    insightShared:
      "寫給這個角色自己的判斷原則。只有這個角色的成員開機時會讀，其他成員預設不會讀。",
    insightSaveError: "儲存判準失敗",
    // ── 回呼端點（M4）──
    webhook: {
      title: "回呼端點",
      enabled: "啟用中",
      disabled: "已停用",
      add: "新增回呼",
      endpointIdLabel: "端點 ID",
      endpointIdPlaceholder: "如 pr-events，建立後不可改",
      purposeLabel: "用途說明",
      purposePlaceholder: "這個端點是做什麼用的（選填）",
      create: "建立",
      cancel: "取消",
      copy: "複製",
      copied: "已複製",
      deleteLabel: "刪除",
      deleteConfirm: "確定刪除這個回呼端點？token 會永久失效、無法復原。",
      createError: "建立回呼失敗（端點 ID 需為英數／_／-，且不可重複）",
      loadError: "讀取回呼端點失敗",
      empty: "尚未設定回呼端點",
      // ── 平台類型 / 簽章密鑰（M4 §2）──
      platformLabel: "平台類型",
      platformGeneric: "通用（僅 URL token）",
      platformSlack: "Slack",
      platformGithub: "GitHub",
      signingSecretLabel: "簽章密鑰",
      signingSecretPlaceholder: "用於 HMAC 驗證的共享密鑰",
      signingSecretRequired: "Slack／GitHub 需填簽章密鑰",
      helperSlack: "Slack:填 App 的 Basic Information 頁面上的 Signing Secret。",
      helperGithub: "GitHub:填建立 webhook 時設定的 secret。",
      rotateSecret: "輪替密鑰",
      rotateSecretSave: "儲存密鑰",
      // ── 可觀測性計數（每列「事件統計」入口 → 顯示窗）──
      statsTitle: "事件統計",
      statsClose: "關閉",
      statsNever: "尚未收到請求",
      statsNeverHint:
        "這個端點還沒收到任何請求。從外部服務發一筆測試事件,就會出現在這裡。",
      statsLastReceivedLabel: "最後收到",
      statsDroppedLabel: "丟棄",
      statsAgo: (ago: string) => `${ago} 前`,
      dropReasonSigFailed: "驗簽失敗",
      dropReasonDisabled: "停用中被打",
      dropReasonMemberGone: "成員已不存在",
      requestsTitle: "最近請求",
      requestsLoading: "載入中…",
      requestsError: "讀取最近請求失敗",
      requestsEmpty: "尚無請求紀錄",
      outcomeDelivered: "已送達",
      outcomeDropped: "丟棄",
      outcomeChallenge: "驗證握手",
      outcomePing: "Ping",
      requestHeaders: "Headers",
      requestBody: "Body",
      requestBodyEmpty: "(空)",
      requestTruncated: "已截斷",
    },
    // ── 定期訊息（T-f059，webhook 的孿生兄弟:觸發者換成時鐘）──
    schedmsg: {
      title: "定期訊息",
      enabled: "啟用中",
      disabled: "已停用",
      add: "新增定期訊息",
      empty: "尚未設定定期訊息",
      loadError: "讀取定期訊息失敗",
      createError: "建立定期訊息失敗(請檢查內容、時刻與時區)",
      updateError: "儲存變更失敗(請檢查內容、時刻與時區),這條排程沒有被改動。",
      unlabeled: "(未命名)",
      create: "建立",
      save: "儲存",
      cancel: "取消",
      editLabel: "編輯",
      deleteLabel: "刪除",
      deleteConfirm: "確定刪除這條定期訊息?刪掉之後不會再送出,也無法復原。",
      labelLabel: "名稱",
      labelPlaceholder: "給人看的名字,例如「每日巡檢」(選填)",
      bodyLabel: "訊息內容",
      bodyPlaceholder: "到時間要送出去的訊息,會原封不動送給這位成員",
      // 列上只顯示前幾行,長內容用這兩個字切換。兩邊講的都是「這一列現在顯示多少」,
      // 存下來的訊息不受影響。
      bodyExpand: "顯示完整內容",
      bodyCollapse: "收合",
      cadenceLabel: "頻率",
      cadenceDaily: "每天",
      cadenceWeekly: "每週",
      cadenceMonthly: "每月",
      cadenceCustom: "自訂",
      // ── 自訂頻率(T-49e7)。四組是「幾月 × 幾號 × 幾點 × 幾分」的交集,每一組
      // 都要逐項列出來:空集合會被伺服器擋下(422),因為「每次都送」與「永遠
      // 不送」不可以只差一個鍵。
      // 🔴 四個標籤是 owner 於卡上逐字選定的(第二輪):幾月 / 幾號 / 幾點 / 幾分
      // ——「月份／日期／小時／分鐘」那組是被否掉的建議,不要「順手」改回去。 ──
      customMonthsLabel: "幾月",
      customDaysLabel: "幾號",
      customHoursLabel: "幾點",
      customMinutesLabel: "幾分",
      customSelectAll: "全選",
      customClear: "清除",
      customEmptyHint:
        "四組都至少要選一項，否則這條排程不會送出。",
      customNone: "尚未選擇",
      // 摘要片語:四組各自成句(標題就在它上面),列摘要再把四句用「 · 」接起來。
      customEveryMonth: "每個月",
      customMonthsLead: "每年 ",
      customMonthsTail: " 月",
      customDaysLead: "每月 ",
      customDaysTail: " 號",
      customEveryHour: "每小時",
      customHoursLead: "第 ",
      customHoursTail: " 點",
      customEveryMinute: "每分鐘",
      customMinutesLead: "第 ",
      customMinutesTail: " 分",
      // 等間隔的分鐘收合成這一句(只勾 0、20、40 ⇒「每 20 分鐘」)。
      customStepLead: "每 ",
      customStepTail: " 分鐘",
      // 零散選擇只列前幾個,其餘用這一句帶過(「第 0、7、13、22 分等,另 2 個」)。
      // N 是「沒列出來的那幾個」的數量(owner 裁定)。⚠️ 不要縮回「等 N 個」:
      // 中文「等 N 個」的慣例是**總數**(「北京、上海等 3 個城市」共 3 個),
      // 所以那個寫法會把「列了 4 個、還有 2 個」讀成一句自相矛盾的話,而英文的
      // 「and 2 more」毫無歧義——同一個 N,兩種語言兩種意思。「另」把它釘成餘數。
      customMoreLead: "等,另 ",
      customMoreTail: " 個",
      // 列摘要用的組合詞:語序在各語言不同,所以用內插而不是把碎片在元件裡黏起來。
      weeklyOn: (weekday: string) => `每${weekday}`,
      monthlyOn: (day: number) => `每月 ${day} 號`,
      dayOfWeekLabel: "星期幾",
      weekdaySun: "週日",
      weekdayMon: "週一",
      weekdayTue: "週二",
      weekdayWed: "週三",
      weekdayThu: "週四",
      weekdayFri: "週五",
      weekdaySat: "週六",
      dayOfMonthLabel: "幾號",
      // 🔴 owner 2026-08-10 卡 rc-aeef15360ab5 裁定開放 1-31,代價是沒有那一天的
      // 月份整個跳過。這行提示讓那個代價在「設定當下」就看得見,而不是讓人從
      // 「怎麼二月都沒動靜」去反推。
      dayOfMonthSkipHint:
        "沒有這一天的月份會整個跳過,不會改送月底。選 31 號的話,二月永遠不會送。",
      hourLabel: "時",
      minuteLabel: "分",
      timezoneLabel: "時區",
      timezonePlaceholder: "IANA 時區名,例如 Asia/Taipei",
      lastFiredLabel: "上次送出",
      lastFiredNever: "尚未送出",
    },
    // ── Resume summary（T-8b0d，同 resume_summary 的喚醒快照，供 owner 查看）──
    resumeSummary: {
      title: "Resume summary",
      loading: "載入中…",
      error: "讀取喚醒快照失敗",
      retry: "重試",
      chatCount: "近期訊息",
      // 🔴 這一格量的是「聊天那整塊要花多少 context」,不是內文長度。
      // 這裡刻意不逐項列舉它加了哪些東西——server 端 resumeSnapshotParts 是
      // 唯一說得準的地方,而過去每一份自己列一遍的散文都列漏了(切點 hint
      // 那一塊固定幾百字的文字,三份全漏)。標籤寫成「訊息字數」不算說錯,但看畫面
      // 的人(owner)正拿這些數字調預算,會把它讀成內文長度而低估真實成本。
      chatChars: "聊天區塊字數",
      tasksReturned: "回傳任務",
      tasksOpenTotal: "進行中任務總數",
      tasksDetailChars: "任務細節字數",
      cardsWaiting: "待回覆卡",
      cardsAnsweredRecent: "近期已回覆卡",
      stepsOnAnsweredCard: "已回答卡上的步驟",
      answeredCardStepChars: "已回答卡步驟字數",
      chatSection: "近期聊天",
      chatEmpty: "尚無聊天訊息",
      tasksSection: "進行中任務",
      tasksEmpty: "尚無進行中任務",
      // 這是 server 給的指標，不是完成標記；owner 的回覆可能要求改做。
      answeredCardSteps: "卡在已回答卡上的步驟（請先讀卡，不代表已完成）",
      // T-91 — 開機快照任務列新增的反向相依標籤。轉派中那一格刻意不另開 key：
      // 座艙已經有 tasks.lockReassigning，這裡直接沿用，不要造一個會跟它走岔的同義詞。
      blockingLabel: "正在等這個任務的任務：",
      // 抬頭:這份快照是什麼時候拍的。它是把底下每一個 ts_display 讀成
      // 「多久以前」的唯一錨點——讀的人(不論是 agent 還是 owner)沒有
      // 一個可信的時鐘可以拿來對。
      generatedAtLabel: "本份產生於",
      // 🔴 折疊 ≠ 截斷,兩者的文案不共用任何一個詞。
      // 這一組講的是「這則在這裡,只是被折起來了,東西還在」。
      //
      // 🔴 每則後面那個只是**記號**,不是句子。它本來是
      // 「此則已折起 46 字元(內容仍在,用 get_chat 重讀這則)」,而且**每一則
      // 都重複一次**——幾百則乘起來,那句樣板比它省下來的還多,owner 2026-08-13
      // 當場指出。慣例改成在聊天區塊抬頭只講一次(`bodyOmittedNote`),每則就
      // 只剩數字。
      bodyOmittedMark: "折起",
      // 只在聊天區塊講一次,任何一則都不必再重複。
      bodyOmittedNote: "折起＝此處只顯示部分內容",
      // 這一組講的是「更早的往來可能根本沒有被帶進來」——要去撈才知道。
      // 🔴 措辭是「可能」而不是「一定」:server 端只要那條線被截在切點上就
      // 亮這個標記,而它不會再往切點外看一眼,所以就算其實沒有更舊的往來,
      // 標記一樣會亮(見 api_chat.go 的 resumeChatCutHint)。
      // 🔴 這是區塊的「名字」,不是它的內容。原本這裡複述了 hint 的第一句,
      // 兩句上下相連、意思一樣,讀者被同一件事講兩遍。不能改的是 hint 那一句:
      // agent 拿到的只有那串文字、讀不到這個 label,所以 hint 必須自足;
      // 而這個 label 是純畫面的用詞,改它不影響 agent 那一側。
      chatCutLabel: "這條線往前被切斷了:",
      // 就地顯示的回覆卡:owner 選了哪個、打了什麼、什麼時候回的。
      cardOptionsLabel: "提供的選項",
      cardAiPickTag: "AI 建議",
      cardPickedTag: "已選",
      cardAnswerTextLabel: "補充文字",
      cardAnswerExcerptLabel: "引用原文",
      cardExternalTextCharsLabel: "對方寫的字數（成員的摘要不含原文）",
      cardExternalAttachmentsLabel: "對方附的檔案數",
      cardAnsweredAtLabel: "回覆於",
      cardUnanswered: "尚未回覆",
      cardAttachmentsLabel: "附件",
      replyCardStatusLabel: "回覆卡狀態",
      // studio floor 兩段:名冊與機器。
      rosterSection: "名冊",
      rosterEmpty: "這份快照沒有名冊區段",
      rosterDutyLabel: "職責",
      rosterCurrentTaskLabel: "手上的任務",
      machinesSection: "機器",
      machinesEmpty: "這份快照沒有機器區段",
      machinesYouAreOnLabel: "這位站在",
      machinesYouAreOnNone: "尚無機器綁定",
      machineOnline: "線上",
      machineOffline: "離線",
      rosterChars: "名冊字數",
      machinesChars: "機器字數",
      // 長區段可收合,但預設看得到有哪些區段。
      collapse: "收合",
      expand: "展開",
    },
    dash: "—",
  },
  // ── 機器選擇 / 搬移 agent（喚醒・重生・搬移時挑選線上機器）──
  machine: {
    // 無線上機器時,生成／喚醒按鈕停用的提示
    noOnlineMachine: "沒有線上的機器",
    // 改機器按下之後的即時回饋:搬移是非同步的(API 200 只代表指定寫下了,真的
    // 移到新機器是之後才由 SSE 帶回來),所以按鈕會一直停在「更換中…」直到落地
    // 或逾時——不然按鈕與狀態都不變,會讓人以為沒按到。
    relocating: "更換中…",
    // 🔴 逾時文案只講我們觀測到的事實,不指因果:等了 30 秒沒收到落地回報,不等於
    // 「沒搬成功」(可能搬了但我們看不到)。斷言原因會把人推向錯的方向——同 T-7fa1
    // BLOCKER-1 的教訓。
    relocateTimeout: "還沒收到完成回報,可以再按一次重試。",
    relocateFailed: "這次沒有送出更換,可以再按一次重試。",
    // 同機更換(沒有可觀測的落地可等)按下後的一次性回饋:只講「已送出」這個已經
    // 發生的事實,不承諾換過去了、不起 30 秒計時。
    relocateSent: "已送出更換",
    picker: {
      label: "選擇機器",
      // 目前綁定的機器離線時,於清單中停用並標註
      offlineOptionSuffix: "（離線）",
      relocateTitle: "選擇要遷移到的機器",
      relocateConfirm: "遷移到此機器",
    },
  },
  monitor: {
    dash: "—",
    // section titles (grey small-caps labels, per mockup)
    accountsTitle: "帳號資訊",
    machinesTitle: "機器資訊",
    sessionsTitle: "AI 會話",
    // inline-rename affordances (machine + account display_name)
    renameMachine: "機器改名",
    renameAccount: "帳號改名",
    renamePlaceholder: "輸入顯示名稱",
    renameError: "改名失敗",
    // §1 account cards
    accountsEmpty: "尚無帳號用量資料",
    // 帳號歸零 (T-53, owner ruling rc-5c5d7c7c6dcd) — the ACCOUNT's own figure,
    // cleared without touching any member's.
    costReset: "歸零",
    costResetHint: "把這個帳號的累計花費歸零。不會動到底下任何成員的數字。按下去救不回來。",
    costResetConfirm: "確定歸零",
    costResetError: "歸零失敗，數字沒有被清掉。",
    costResetConfirmBodyLead: "這會把這個帳號累計的 ",
    costResetConfirmBodyTail:
      " 歸零，從 0 重新開始累積。底下成員各自的數字不會被動到。這個數字沒有留在任何其他地方，清掉就回不來了。",
    estimate: "估計",
    fiveHour: "5 小時窗",
    sevenDay: "7 天窗",
    usage: "用量",
    time: "時間",
    overheated: "過熱",
    // T-3b90:用量百分比是「上次回報時的快照」,時間百分比卻是即時算的。
    // 沒有這一句,兩者看起來像同時量的,一個三天前的數字會被當成現在。
    // 拆成 lead/tail 兩片,兩語都是「前後各一個空格」的 LABEL 形狀
    // (compose.ts 組裝)。分片是為了讓這兩個字能被主題包的 wording 覆寫——
    // 寫成字串模板的話,白名單收不到它,那兩個字就永遠換不掉(T-081b)。
    measuredAgoLead: "量於",
    measuredAgoTail: "前",
    autoCompactWindowLead: "記憶壓縮上限約",
    autoCompactWindowMid: "token，預期",
    autoCompactWindowTail: "token。",
    limitReached: "已達上限",
    diskUsage: {
      column: "磁碟",
      notMeasured: "尚未量測",
      open: "詳細內容",
      clean: "清理",
      cleanOffline: "機器離線，無法清理",
      cleanNotMeasured: "還沒量到用量，無法清理",
      cleanNoAssistant: "名冊上沒有特助，無法清理",
      cleanActionLead: "清理 ",
      cleanNextTail: " 會先列出可以刪的項目，請你核可。",
      cleanUnchanged: "用量還沒有重新量過",
      database: "資料庫",
      backups: "資料庫自動備份",
      workspaces: "成員 workspace",
      logs: "日誌",
      oldVersionBackups: "升級殘留",
      oldDatabaseCopies: "舊資料庫副本",
      memberLeft: "已離開",
      othersLead: "其餘 ",
      othersTailOne: " 位合計",
      othersTailMany: " 位合計",
      other: "其他",
      // Behind the ⓘ after a category's name: what it holds, only where the name does not say it.
      desc: {
        oldVersionBackups: "升級時留下的舊版程式與舊資料庫副本，不會自動刪除",
        oldDatabaseCopies: "資料庫旁留下的舊副本，不會自動刪除",
        other: "目前版本的程式、設定檔，以及手動放進來的檔案",
      },
      disk: "硬碟剩餘／總容量",
      total: "OffiCraft 磁碟用量",
      barLabel: "OffiCraft 磁碟用量組成：",
      listSep: "、",
    },
    // 帳號詳情 modal(T-a9a7):該 claude 帳號背後的真實識別。email/org 來自
    // owner-only 的 account_label;任何缺值一律誠實顯示 "—",絕不猜。
    detail: {
      open: "帳號詳情",
      title: "帳號詳情",
      close: "關閉",
      accountKey: "歸戶 key",
      accountIdentifier: "帳號識別碼",
      orgUuid: "組織 UUID",
      email: "Email",
      org: "組織",
      labelRaw: "回報標籤原文",
      machines: "使用機器",
      estCost: "估計成本",
    },
    // §2 machine table headers
    machineCol: {
      machine: "機器",
      status: "狀態",
      claude: "Claude",
      account: "帳號",
      cpu: "CPU",
      ram: "RAM",
      battery: "電量",
      power: "電源",
      codex: "Codex",
    },
    // 監控頁 Claude、Codex 欄按版本號開的操作選單與登入對話框。帶參數的句子拆成
    // lead/tail 靜態葉子,由元件串接。
    runtimeLogin: {
      menuLabel: "操作",
      login: "登入",
      title: "登入 Claude",
      subtitleLead: "用你的 Claude 帳號授權 ",
      subtitleTail: " 上的 Claude Code",
      preparingLead: "正在請 ",
      preparingTail: " 準備登入…",
      replaceHint: "完成後會換成新登入的帳號",
      step1Title: "開啟 Claude 授權頁面",
      step1Desc: "在新分頁登入 Claude 並按下授權",
      step2Title: "貼上授權碼",
      step2Desc: "把頁面上顯示的授權碼貼回這裡",
      codePlaceholder: "貼上授權碼…",
      step3Title: "完成登入",
      step3Desc: "送出後這裡會自動更新",
      openUrl: "開啟授權頁面",
      copyUrl: "複製網址",
      copied: "已複製",
      codeLabel: "授權碼",
      submit: "送出",
      codeIncomplete: "授權碼不完整，請複製完整的授權碼",
      codeConflict: "這次登入已無法接收授權碼（機器可能已離線，或登入已結束），請重新開始",
      startRefused: "無法開始登入，請重新開始",
      verifying: "登入中…",
      succeededLead: "已登入：",
      orgLead: "（",
      orgTail: "）",
      failedLead: "登入失敗：",
      failedHeading: "登入失敗",
      codeRejected: "授權碼錯誤或已過期，請按「重新開始」取得新的授權網址",
      cliSaidLead: "Claude 回應：",
      noLoginUrl: "Claude Code 沒有印出登入網址",
      titleCodex: "登入 Codex",
      codexSubtitleLead: "用你的 ChatGPT 帳號授權 ",
      codexSubtitleTail: " 上的 Codex",
      codexStep1Title: "開啟 OpenAI 授權頁面",
      codexStep1Desc: "在新分頁登入 ChatGPT 帳號",
      codexStep2Title: "輸入一次性碼",
      codexStep2Desc: "在授權頁面貼上這組碼並按下繼續",
      codexStep3Title: "等待完成",
      codexWaiting: "等待授權中",
      codexWaitingTail: " · 完成後這裡會自動更新",
      userCodeLabel: "一次性碼",
      copyCode: "複製一次性碼",
      remainingLead: "剩餘有效時間 ",
      codexPhishing: "只有在你自己按下登入時才輸入這組碼；如果是網站或別人給你的碼，請關閉",
      codexSaidLead: "Codex 回應：",
      codexExpired: "一次性碼已過期，請按「重新開始」",
      codexUnsupported: "這台機器的 OffiCraft 版本不支援 Codex 登入",
      codexCodeUnreadable: "無法從 Codex 輸出讀到一次性碼",
      expired: "登入逾時，請重新開始",
      cancelled: "登入已取消",
      restart: "重新開始",
      noResponseTail: " 沒有回應登入要求",
      noResponseCauses: "可能原因：機器離線，或這台機器上的 warden 版本太舊、還不支援從這裡登入。",
      close: "關閉",
    },
    runtimeUpgrade: {
      upgrade: "升級 Claude Code",
      title: "升級 Claude Code",
      preparingLead: "正在請 ",
      preparingTail: " 開始升級…",
      running: "升級中…",
      fromLead: "目前版本：",
      succeededLead: "升級完成：",
      arrow: " → ",
      latestLead: "已是最新版（",
      latestTail: "），不需要升級",
      runningMembersHint: "已在執行的成員繼續使用原本的版本，之後啟動的成員才會用新版本",
      failedHeading: "升級失敗",
      failedLead: "升級失敗：",
      reasonLead: "原因：",
      expired: "這台機器太久沒有回報，升級結果不明，請重新升級",
      startRefused: "無法開始升級",
      offlineTail: " 目前離線，無法升級",
      noResponseTail: " 沒有回應升級要求",
      noResponseCauses: "這台機器上的 warden 版本太舊，還不支援從這裡升級 Claude Code；請先更新這台機器的 warden。",
      codexUpgrade: "升級 Codex",
      codexTitle: "升級 Codex",
      codexNoResponseCauses: "這台機器上的 warden 版本太舊，還不支援從這裡升級 Codex；請先更新這台機器的 warden。",
      restart: "重新升級",
      close: "關閉",
    },
    runtimeInstall: {
      title: "安裝 Claude Code",
      preparingLead: "正在請 ",
      preparingTail: " 開始安裝…",
      running: "安裝中，可能需要幾分鐘…",
      runningHint: "關閉視窗不會中止安裝",
      succeededLead: "安裝完成：",
      signInHint: "登入後，成員才能在這台機器上使用 Claude Code",
      signIn: "登入 Claude Code",
      failedHeading: "安裝失敗",
      failedLead: "安裝失敗：",
      expired: "這台機器太久沒有回報，安裝結果不明，請重新安裝",
      startRefused: "無法開始安裝",
      offlineTail: " 目前離線，無法安裝",
      noResponseTail: " 沒有回應安裝要求",
      noResponseCauses: "這台機器上的 warden 版本太舊，還不支援從這裡安裝 Claude Code；請先更新這台機器的 warden。",
      codexTitle: "安裝 Codex",
      codexSignInHint: "登入後，成員才能在這台機器上使用 Codex",
      codexSignIn: "登入 Codex",
      codexNoResponseCauses: "這台機器上的 warden 版本太舊，還不支援從這裡安裝 Codex；請先更新這台機器的 warden。",
      restart: "重新安裝",
    },
    // §3 session table headers
    sessionCol: {
      member: "成員",
      machine: "機器",
      account: "帳號",
      model: "模型",
      context: "記憶用量",
      estCost: "估計$",
    },
    // machine lifecycle: onboard (新增機器 / 上線) + teardown (拆除)
    machine: {
      actionsMenu: (name: string) => `機器操作（${name}）`,
      copy: "複製",
      copied: "已複製",
      close: "關閉",
      // 機器列表(來源:GET /api/machines)
      machinesEmpty: "尚無機器,請先新增機器 / 上線",
      online: "線上",
      offline: "離線",
      // onboard — 虛線大按鈕點擊後,列表 inline 長出一列:填機器名,
      // Enter/確認建立、Esc/取消收回
      onboardEntry: "新增機器 / 上線",
      onboardNamePlaceholder: "機器名稱",
      onboardConfirm: "建立",
      onboardBusy: "新增中…",
      onboardError: "新增機器失敗",
      // 機器名稱選單的項目
      detail: "詳情",
      detailTitle: "機器詳情",
      machineId: "機器 ID",
      rename: "改名稱",
      install: "安裝",
      reinstall: "重新安裝",
      uninstall: "解除安裝",
      deleteMachine: "刪除",
      // 離線機器沒有可解除安裝的 warden(按鈕停用時的提示)
      uninstallOfflineHint: "機器離線，無法解除安裝",
      deleteSelfHint: "這是站台所在的機器，無法刪除",
      installUninstallingHint: "解除安裝中，完成後才能安裝",
      // 解除安裝意圖已下、warden 尚未斷線 —— 與「安裝中…」同一套過渡態
      uninstallInProgress: "解除安裝中…",
      // install 對話框(非伺服器機器):依作業系統的步驟 + 畫在畫面上的安裝指令
      installTitle: "安裝機器",
      installOsLabel: "作業系統",
      installOsMac: "macOS",
      installOsLinux: "Linux",
      installOsWindows: "Windows（WSL2）",
      installRequirements: "需求：tmux，以及已登入的 Claude Code 或 Codex。",
      installWslTitle: "準備 WSL2",
      installWslInstall: "以系統管理員身分開啟 PowerShell，執行：",
      installWslReboot: "首次安裝 WSL 需重新開機。之後從開始選單開啟「Ubuntu」，依提示設定 Ubuntu 的使用者名稱與密碼。",
      installPasteMac: "在「終端機」貼上並執行：",
      installPasteLinux: "在終端機貼上並執行：",
      installPasteWindows: "在「Ubuntu」視窗貼上並執行（不是 PowerShell）：",
      installCmdLoading: "正在產生安裝指令…",
      installCmdRegenerate: "重新產生指令",
      installCmdOneTime: "指令僅能使用一次，10 分鐘內有效。",
      installCmdPinned: "這個指令會加入加密通道，而且只信任這個站台的金鑰。安裝期間下載的腳本與 warden 不受加密通道保護：如果 Cloudflare 等中繼服務遭入侵，可能會換掉它們。加入後，這台機器的連線就受到保護。",
      copyCmdError: "複製失敗",
      installCmdExpired: "指令已過期，請重新產生。",
      copyBootCmdError: "取得指令失敗",
      copyBootCmdCopyError: "複製失敗，請直接選取上方的安裝指令",
      // 於伺服器安裝的結果 (POST /bootstrap-here):僅失敗顯示(成功即消失)
      bootstrapBusy: "安裝中…",
      bootstrapError: "安裝請求失敗",
      // 伺服器有回錯誤細節時,compose.ts 的 bootstrapErrorDetail 直接把細節接在
      // 上面那句 bootstrapError 後面 —— 同一句話不再有第二個 key。
      bootstrapFailedLead: "安裝失敗(結束碼 ",
      bootstrapFailedTail: "),原因如下:",
      // T-ba62:成功也保留安裝記錄。原本成功分支把整份 log 丟掉,於是
      // 「裝好了」與「裝好了但裡面有警告」長得一模一樣。
      bootstrapSucceeded: "安裝完成,記錄如下:",
      // 覆蓋現役 warden 的確認(伺服器自己那台、且「在線上」時才跳)。
      // 這段話刻意不與遠端機器的安裝共用:那邊只是顯示一段可複製的指令,
      // 這邊是覆蓋掉一個正在服役的 warden。
      bootstrapConfirmTitle: "確認在伺服器上重新安裝",
      bootstrapConfirmBodyLead: "「",
      bootstrapConfirmBodyTail:
        "」目前在線上。重新安裝會覆蓋這台機器上已安裝的 warden（無法復原）並重新啟動它，這台機器上的成員可能短暫斷線；應該在線上的成員稍後會自己回來（重新連上，或由 server 重新啟動）。",
      bootstrapConfirm: "覆蓋並重新安裝",
      // uninstall (POST /uninstall):驅動 uninstall RPC 給 warden(僅線上可用)
      uninstallConfirmTitle: "確認解除安裝",
      uninstallConfirmBodyLead: "確定要解除安裝「",
      uninstallConfirmBodyTail:
        "」嗎？成功後機器會變成離線，但紀錄會保留，之後可以再安裝。",
      uninstallConfirm: "確認解除安裝",
      uninstallBusy: "處理中…",
      uninstallError: "解除安裝失敗",
      uninstallResultTitle: "解除安裝結果",
      uninstallDispatched:
        "已送出解除安裝——機器回報後會變成離線。紀錄會保留，可以再安裝。",
      uninstallAlreadyOffline:
        "機器已離線,視為已解除安裝 —— 未送出任何指令。記錄已保留,可再次安裝。",
      // uninstall 防呆:仍有成員「實際在線」於這台機器時,先跳警告
      // (離線但綁定在此的成員不計 —— 與 server 的 409 判準一致)
      uninstallWarnTitle: "尚有成員在這台機器上",
      // 兩個參數、數字卡在句中(英文 member(s) 偽複數、中文量詞「位」),所以
      // 每語言拆三段,鍵名帶 1/2/3 標明串接順序:1 + 機器名 + 2 + 人數 + 3。
      uninstallWarnBody1: "「",
      uninstallWarnBody2: "」上還有 ",
      uninstallWarnBody3:
        " 位成員在線上。現在解除安裝會讓他們斷線——建議先讓相關成員下線。仍要繼續嗎？",
      uninstallWarnProceed: "確認繼續",
      // delete (DELETE /machines/{id}):不送任何 warden 指令,但 T-9cf8 之後
      // 它已經不是舊文案講的「只是動一筆記錄」:名冊是憑證的權威,把機器移出
      // 名冊,它的 token 下一個請求就失效,還掛在這台機器上的 agent 一併失效。
      // 舊文案(「這只會從清單移除該機器的記錄」)現在等於用一段不正確的描述
      // 取得同意 —— 這個 repo 已經記過一次同樣的缺陷(安裝的閘承諾不會中斷
      // 服務,實際會)。用錯誤描述換來的同意不算同意,所以文案要講出真正的代價。
      deleteConfirmTitle: "確認刪除機器",
      deleteConfirmBodyLead: "確定要刪除「",
      deleteConfirmBodyTail:
        "」嗎？這台機器會立刻無法連線，還在上面的成員也會一起斷線。機器上安裝的程式不會被移除（那是「解除安裝」）。此動作無法復原，要恢復只能重新安裝。",
      deleteConfirm: "確認刪除",
      deleteBusy: "刪除中…",
      deleteError: "刪除失敗",
      // runtime 能力(T-90be ⑤ + T-b36a):一定連時效一起顯示。過期的值 server
      // 刻意留在 wire 上(那是 worker 卡在 machine_unavailable 唯一的解釋),
      // 所以畫面的責任是「照顯示、但不冒充現況」。
      runtimeStale: "過期",
      runtimeStaleHint: "這台機器很久沒有回報，狀態可能已經不準。",
      runtimeUnknown: "還沒有取得狀態；如果一直這樣，這台機器上的 OffiCraft 程式可能是舊版，需要更新。",
      // 各 runtime 自己的版本欄(T-674d)。原本 Runtime 欄的 ✓/✗ 摘要拿掉了,
      // Claude 與 Codex 各自印出探測到的版本。但原本 ✗ 講的事情還是要講得出來
      // ——對 Codex 那是 placement 拒絕這台機器的原因——所以「未安裝」「未登入」是格子裡
      // 的字,不是一個默默消失的版本號。
      runtimeNotInstalled: "未安裝",
      runtimeNotInstalledHint: "這台機器上沒有安裝這個 AI 執行環境，無法在這裡喚醒成員。",
      runtimeNoVersion: "已安裝",
      runtimeNoVersionHint: "已安裝，但讀不到版本。",
      runtimeLoggedOut: "未登入",
      runtimeTooOld: "版本太舊",
      // 硬體樣本時效(T-b36a):過期的數值 server 會收回,於是 CPU/RAM/電源
      // 落回 dash——跟「從來沒回報過硬體」是同一個 dash。這兩個標籤就是把兩
      // 個世界分開的東西,要行動的只有後者(這台失聯了,不是它從沒說過話)。
      hardwareStale: "過期",
      hardwareStaleHint: "這台機器很久沒有回報，所以不顯示數值。",
      // 型別錯的硬體值(T-aad2):這格空白的第三種理由,也是原本跟「從來沒
      // 量到」長得一模一樣的那一種——探測其實有回報,只是值的型別 server 讀
      // 不懂(數字欄位送了字串)。刻意跟「過期」分開:過期是沒人去量,這個是
      // 回報端本身壞了,要查的東西不同。
      hardwareBad: "值異常",
      hardwareBadHint: "這台機器回報的數值無法顯示，請確認它安裝的是最新版本。",
      // 機器欄驚嘆號的提示,只有已證實未生效時出現。「全部停止再喚醒」不能寫成
      // 「重新啟動」:成員一個一個重啟時,承載它們的那個舊程序一直沒停過,不會生效。
      cutoverNotInEffectHint:
        "未生效：這台機器上的成員還在更新前啟動的環境裡執行。先把這台機器上的成員全部停止，再把這些成員喚醒，就會生效，機器本身不用動。",
    },
  },
  // ── 備份健康(T-da06)——排程備份還有沒有在產生還原點 ──
  // 兩個面共用這一組字:topbar 常駐指示燈與監控頁的備份卡。**主要句子一律由
  // `code` 推導**(下面的 reason*),伺服器的 `detail` 只當次要診斷字串顯示——
  // 它是英文、給工程師看的,不是使用者面的那句話。
  // 簽章金鑰輪替 (T-62)
  signingKeys: {
    title: "簽章金鑰",
    intro:
      "這裡管理用來簽發登入、分享連結與外部請示卡連結的金鑰。換新金鑰時，已登入的人不受影響。",
    loading: "讀取中…",
    signingBadge: "使用中",
    retiredBadge: "舊金鑰（仍有效）",
    createdLabel: "產生於",
    createdUnknown: "此站啟用以來（時間未記錄）",
    countLabel: (n: number) => `目前有 ${n} 把金鑰`,
    rotateButton: "產生新金鑰",
    rotateHint:
      "產生一把新金鑰並改用它。已登入的人不會被登出，立即生效。",
    removeButton: "移除",
    // 🔴 這兩句是這張卡最重要的文字。移除沒有復原，而它的射程比人直覺的大。
    removeConfirmTitle: "移除這把金鑰？",
    removeConfirmBody:
      "這把金鑰簽過的東西會當場全部失效，沒有緩衝期，也不會通知任何人：用它簽的登入憑證會被拒絕，用它產生的分享連結（檔案的、比較的）與外部請示卡連結也會一起壞掉。",
    removeConfirmWarden:
      "⚠️ 還沒換到新金鑰的機器，會在移除後立刻斷線；離線的機器要等它上線後才會換。請確認每台機器都已換到新金鑰再移除。",
    removeConfirmCancel: "取消",
    removeConfirmOk: "確定移除",
    actionFailed: "這個動作沒有成功，伺服器沒有說明原因。",
    emptyState: "讀不到金鑰。",
  },
  backupHealth: {
    title: "備份健康",
    // 三個 status 的短標。unknown 不是比較安靜的 healthy:它是「判斷不出來」,
    // 而這整顆票的重點就是「沒有還原點」不可以長得像「有還原點」。
    statusHealthy: "備份正常",
    statusUnhealthy: "備份異常",
    statusUnknown: "無法判斷",
    // 為什麼是紅的 —— 由 code 推導的那一句(不是 server 的 detail)。
    reasonNeverRan: "排程備份從來沒有成功產生過還原點。",
    reasonStale: "最新的排程備份已超過異常判定時間，備份可能已停止。",
    reasonFailed: "最近一次排程備份失敗或被略過，沒有產生新的還原點。",
    // unknown 的兩種來源分開講:伺服器說它還沒評估 vs 座艙根本問不到伺服器。
    reasonUnknown: "目前無法判斷有沒有可用的還原點，請稍後再查看。",
    reasonUnavailable: "讀不到備份狀態（問不到伺服器），所以現在無法判斷有沒有還原點。",
    // 事實列
    newestLabel: "最新排程備份",
    newestNever: "從來沒有",
    scheduleIntervalLabel: "定時備份間隔",
    scheduleUnavailable: "目前無法讀取",
    nextScheduledLabel: "下次定時備份（約）",
    nextScheduledUnavailable: "目前無法估計",
    retentionLabel: "每組保留上限",
    retentionSummary: (count: number) => `每組最多保留 ${count} 份`,
    retentionUnavailable: "無法讀取保留份數",
    retentionCleanupHint: "超過保留上限的備份會在下一份備份完成時永久刪除。備份不含附件；把站台搬到別台電腦時，officraft.db 和 officraft-attachments.db 都要複製。",
    routinePoolLabel: "定時與手動備份",
    preMigrationPoolLabel: "升級前備份",
    poolInventoryUnavailable: "目前無法讀取備份清單",
    poolCount: (count: number) => `目前 ${count} 份`,
    poolEmpty: "目前沒有備份",
    showBackupList: "展開備份清單",
    hideBackupList: "收合備份清單",
    oldestLabel: "最舊一份",
    oldestUnavailable: "時間無法讀取",
    backupTimeLabel: "備份時間",
    backupTimeUnavailable: "時間無法讀取",
    backupTypeLabel: "類型",
    backupTypeScheduled: "定時",
    backupTypeManual: "手動",
    backupTypePremigration: "升級前",
    serverVersionLabel: "伺服器版本",
    serverVersionUnrecorded: "未記錄",
    sinceLabel: "異常已持續",
    failureThresholdLabel: "異常判定時間",
    failureThresholdHint: "最新的排程備份超過這段時間，狀態會顯示為異常。",
    detailLabel: "伺服器診斷",
    // 時間後綴(接在 3d 4h 這種長度後面)
    ago: "前",
    loading: "讀取中…",
  },
  settings: {
    title: "設定",
    // landing entries
    software: "系統更新與備份",
    security: "安全性設定",
    homeGroupContext: "情境",
    homeGroupSystem: "系統",
    homeGroupAppearance: "外觀",
    homeGroupHelp: "說明",
    // 全域情境 (T-a241) — 事件程序文件那一區從「角色誌」抽出來，成為〈設定〉底下
    // 自己一塊，排在「系統更新與備份」與「角色誌」之間。角色誌只剩角色定義。
    globalContext: "全域情境",
    roles: "角色",
    params: "一般設定",
    advanced: "進階設定",
    // ── 主題管理 (T-16a1 P3b): moved here from the profile dropdown ──
    themeManage: "主題",
    themeTabAppearance: "外觀",
    themeTabLibrary: "主題庫",
    themeSchedule: "依時段切換",
    themeDialogTitle: "主題設定",
    themeDialogClose: "關閉",
    themeRestoreDefault: "恢復預設",
    themeRestoreConfirm: "恢復成預設外觀？自訂主題會保留。",
    themeRestoreFailed: "恢復預設失敗，請再試一次。",
    themePick: "主題",
    themeBgMotion: "動畫",
    themeBgMotionSub: "背景與頭像，只影響這台裝置；自動時手機平板靜止、電腦播放",
    themeBgMotionAuto: "自動",
    themeBgMotionPlay: "播放",
    themeBgMotionStill: "靜止",
    themeScheduleSet: "套組",
    themeScheduleSetCustom: "自訂",
    themeSetSaveAs: "存成套組",
    themeSetSaveAsNew: "存成新套組…",
    themeSetUpdateNamedLead: "更新「",
    themeSetUpdateNamedTail: "」",
    themeScheduleSaveRows: "儲存時段",
    themeScheduleSaveMore: "更多儲存方式",
    themeSetName: "套組名稱",
    themeSetRename: "重新命名",
    themeSetExport: "匯出套組",
    themeSetDelete: "刪除套組",
    themeSetImport: "匯入套組",
    themeSetImportNotJson: "這個檔案不是套組檔。",
    themeSetImportDup: "已經有同一個套組。",
    themeSetImportMissingLead: "缺少主題：",
    themeSetImportMissingTail: "。",
    themeSetImportThemeInvalidLead: "檔案裡的主題「",
    themeSetImportThemeInvalidMid: "」無法匯入：",
    themeSetImportThemeTwice: "檔案裡列了兩次",
    themeSetImportThemeLimitLead: "匯入要新增",
    themeSetImportThemeLimitTail: "個主題，會超過自訂主題 100 個的上限。沒有匯入任何東西。",
    themeSetLimitReached: "自訂套組已達 100 個的上限，請先刪掉一個。",
    themeSetImportPartialLead: "匯入沒有完成：",
    themeSetImportPartialMid: "。已經新增的主題：",
    themeSetImportPartialTail: "。",
    themeSetGone: "這個套組已經不在了，可能在別處刪掉了。",
    themeSetsLoadFailed: "讀不到套組清單，請重新開啟再試。",
    themeScheduleStart: "開始時間",
    themeScheduleTheme: "主題",
    themeScheduleAdd: "新增時段",
    themeScheduleRemove: "刪除這一列",
    themeScheduleSave: "儲存",
    themeScheduleErrorStart: "請填完整的開始時間。",
    themeScheduleErrorDuplicate: "開始時間不可重複。",
    themeScheduleSaveFailed: "儲存失敗，請再試一次。",
    themeColorsSection: "顏色",
    themeColorOpacity: "不透明度",
    themeColorFollows: "跟隨",
    themeColorPicker: "取色器",
    themeWordingSection: "用詞",
    themeWordingHint: "填入替代字即可覆蓋介面用詞;留空則維持原文。",
    themeWordingSearch: "搜尋用詞…",
    themeWordingOverride: "替代字",
    themeWordingTag: "用詞",
    // ── 字型 (T-16a1 P4): 從安全字型白名單挑內文／標題字型 ──
    themeFontsSection: "字型",
    themeFontBody: "內文字型",
    themeFontTitle: "標題字型",
    themeFontDefault: "預設(主題字型)",
    // ── 頭像 (T-16a1 P5):依成員類型上傳頭像圖 ──
    themeAvatarsSection: "頭像",
    themeAvatarsHint:
      "可依成員類型與 CEO 各上傳預設頭像，成員類型另可上傳閒置、等待中、工作中各自的頭像(PNG / JPEG / WEBP / GIF,可為動畫,上限 256 KB);狀態留空時顯示預設,預設留空則沿用內建頭像。",
    themeAvatarMember: "正職頭像",
    themeAvatarOutsource: "外包頭像",
    themeAvatarOwner: "CEO 頭像",
    themeAvatarOwnerHint: "在右上角帳號選單設定的個人頭像會優先顯示。",
    themeAvatarAssistant: "助理頭像",
    themeAvatarChoose: "選擇圖片",
    themeAvatarClear: "清除",
    themeAvatarInvalid: "圖片無效——僅接受 256 KB 以內的 PNG / JPEG / WEBP / GIF 檔。",
    // ── 導覽圖示 ──
    themeNavIconsSection: "導覽圖示",
    themeNavIconsHint:
      "可為每個導覽頁籤各上傳一張圖示(PNG / JPEG / WEBP,上限 64 KB);留空則沿用內建圖示。",
    themeNavOffice: "辦公室圖示",
    themeNavReplies: "請示圖示",
    themeNavTasks: "任務圖示",
    themeNavLore: "傳承圖示",
    themeNavSharedDocs: "收藏圖示",
    themeNavSecrets: "密鑰圖示",
    themeNavMonitor: "監控圖示",
    themeNavIconInvalid: "圖片無效——僅接受 64 KB 以內的 PNG / JPEG / WEBP 檔。",
    // ── 外框背景圖 (T-081b) ──
    themeCanvasBgSection: "外框背景",
    themeCanvasBgHint:
      "上傳疊在底色之上的圖(PNG / JPEG / WEBP,上限 1 MB),留空則只有純底色。平鋪與貼邊只畫在內容欄兩側的外框,因此在手機、窄視窗與寬版版面都看不到;滿版則畫滿整個視窗。",
    // 每一種圖片各寫自己的上限與格式,不能沿用別種的。
    themeCanvasBgInvalid: "圖片無效——僅接受 1 MB 以內的 PNG / JPEG / WEBP 檔。",
    themeCanvasBg: "外框底圖",
    themeCanvasBgMode: "鋪法",
    themeCanvasBgModeTile: "平鋪 — 重複鋪滿整個外框",
    themeCanvasBgModeSides: "貼邊 — 左右各貼一張",
    themeCanvasBgModeCover: "滿版 — 一張圖填滿整個視窗",
    themeCanvasBgModeHint:
      "貼邊適合本身站得住的圖(例如左右各一棵樹);不做鏡像,要左右對望請直接畫成左右對稱的圖。",
    themeCanvasBgModeCoverHint:
      "滿版只有在這個主題同時把頂列／頁籤列／內容區設成半透明色(#RRGGBBAA 或 rgba)時才看得到。那三層底下坐著文字,圖與文字的對比要由主題自己負責。",
    themeDeleteConfirmLead: "刪除主題「",
    themeDeleteConfirmTail: "」?此動作無法復原。",
    themeSetDeleteConfirmLead: "刪除套組「",
    themeSetDeleteConfirmTail: "」?此動作無法復原。",
    // ── 系統更新與備份 (honest build-identity card) ──
    currentVersion: "目前版本",
    upToDate: "已是最新版",
    updateNotConfirmed: "尚未確認最新版本",
    // 檢查更新(GET /api/release/check,即時讀 GitHub 的 release 頁)
    checkUpdate: "檢查更新",
    checkingUpdate: "檢查中…",
    checkUnknown: "連不上 GitHub、查不到最新版本——請稍後再試",
    checkFailed: "檢查更新失敗,請重試",
    viewRelease: "查看 release",
    updateSettings: "更新設定",
    // ── 系統更新與備份 toggle(receive_beta / auto_update)──
    receiveBeta: "接收 Beta 版本",
    autoUpdate: "自動更新",
    autoUpdateSub:
      "有新版本時自動升級；升級完會自己重新啟動。",
    updateCheckInterval: "更新檢查間隔",
    updateCheckIntervalSub:
      "多久自動確認一次有沒有新版本（1–60 分鐘）。按「檢查更新」一律馬上確認。",
    minutes: "分鐘",
    announceFeatures: "讓助理告訴我新版本的功能",
    upgradeFailed: "升級失敗",
    upgradeRestarting:
      "升級中——新版本已安裝完成,伺服器重啟中;此頁面將自動重新載入。",
    upgradeTimeout:
      "伺服器未以新版本回應——請查看伺服器 log;舊版 binary 保留為 ocserverd.bak。",
    // only shown when update_available is true (never in M1) — no phantom version
    updateAvailable: "有可用的新版本",
    upgrade: "升級到最新版",
    catalogHash: "MCP 目錄雜湊",
    developerMode: "開發者模式",
    developerModeSub: "打開後可以修改全域情境裡的開機文件，成員詳情也會顯示初始 prompt 與 Resume summary。",
    // ── 角色誌 ──
    // 十份文件依 owner 的讀法分三組（定稿 2026-08-24）：上線 → 下線 → 任務事件。
    // 分組是版面上的分群，不是「能不能改」的真相來源（那是 server 的答案）。
    // 使用者語言與使用者自訂排在最上面的「使用者偏好」，不在這三組裡。上線這組依 boot context 的
    // 組裝順序排：系統互動 → 啟動步驟（那一列開的是 claude / codex 兩份文件的索引）。
    // UI 不露檔名。
    userPrefsSection: "使用者偏好",
    globalSection: "上線",
    systemName: "系統互動",
    systemSub: "每位成員開機時都會讀到的系統運作說明",
    customName: "使用者自訂",
    customSub: "每位成員開機時都會讀到的自訂內容",
    bootDocEditableTag: "可編輯",
    bootDocReadOnlyTag: "不能編輯",
    dutyHeading: "職責",
    dutyNote:
      "其他成員看這段，判斷什麼事要找這個角色；會出現在每位成員開機看到的名冊上。",
    userLanguageName: "使用者語言",
    userLanguageSub: "成員跟你說話用的語言 · 沒改過時跟著顯示語言",
    termGlossaryName: "名詞對照表",
    // 兩份**不同**的文件，分別開自己的頁：只有 Codex 那一份要求成員在開機
    // 那一輪結束時把控制權交回旁邊的程序，兩份不能互換，
    // 所以清單上不併成一列、詳情頁也不並排。
    // The ONE list row. The runtime-specific names below still title the PAGE
    // and its history list — the row no longer names a runtime because you
    // pick one after you are inside.
    bootName: "啟動步驟",
    bootRuntimeClaude: "一般",
    bootRuntimeCodex: "Codex",
    bootClaudeName: "啟動步驟（Claude Code）",
    bootCodexName: "啟動步驟（Codex CLI）",
    // 〈停止〉（T-c9c0）——不進開機情境，是 server 要收掉這個 session 時
    // 夾帶給 agent 的收尾指示，所以在清單上自成一列，排在啟動步驟之後。
    offboardName: "停止",
    // ── T-3201：其餘六份生命週期文件 ──
    // 分組標題。上線那組沿用既有的 globalSection；下線、任務是另外兩組。
    stopSection: "下線",
    taskEventSection: "任務事件",
    acceleratedStopName: "加速停止",
    taskCloseoutName: "任務結案",
    taskReassignPredecessorName: "任務轉派 · 給前任",
    taskTakeoverWithPredecessorName: "任務轉派 · 給接手人",
    taskTakeoverWithPredecessorSub:
      "成員接手轉派過來的任務時讀到的指示；不管之前有沒有人做過，都用這份。",
    taskUnblockedName: "擋住你任務的任務已解開",
    taskReadyForDoneName: "你手上的任務可以結案了",
    bootDocSaveConfirmAcceleratedStop:
      "要儲存這份加速停止程序嗎？之後每一個被要求提前收工的 agent 都會讀到這份內容，而且是在只剩下一小段時間的情況下讀——寫得完才算數。",
    bootDocSaveConfirmTaskEvent:
      "要儲存這份任務事件程序嗎？之後每一次這個事件發生，被通知的 agent 都會讀到這份內容。",
    // ── 開機情境區塊：可編輯面（T-791e）──
    bootDocNoteHistoryLead: "版本紀錄只保留最近 ",
    bootDocNoteHistoryTail:
      " 版，而且是以「存檔次數」計、不是以時間計——連按幾次小修就會把較舊的版本沖掉。「同步預設內容」不受影響，永遠在。",
    bootDocSaveConfirmUserLanguage:
      "要儲存這份使用者語言文件嗎？之後開機的每一位成員都會讀到這份內容。",
    bootDocSaveConfirmBoot:
      "要儲存這份啟動步驟嗎？寫壞會讓之後開機的成員無法上線，而且不會有任何錯誤訊息。存檔前請確認看過預覽；出事就到版本紀錄打開「預設內容」，按「同步預設內容」。",
    bootDocSaveConfirmSystem:
      "要儲存這份系統互動說明嗎？之後開機的每一個 agent 都會讀到這份內容。",
    bootDocSaveConfirmTermGlossary:
      "要儲存這份名詞對照表嗎？之後開機的每一位成員都會用它對照你說的 OffiCraft 名詞。",
    bootDocSaveConfirmOffboard:
      "要儲存這份〈停止〉嗎？之後每一位被停止的成員都會讀到它，而且當下沒有人可以問、也沒有時間限制；有時限的情況讀的是〈加速停止〉。",
    bootDocSaveConfirmAction: "確認儲存",
    // 堆疊呈現的文件，點標題才展開（T-6278）。兩份啟動步驟都預設收疊，讓一個
    // 畫面看得到兩份；標籤寫的是「按下去會怎樣」，不是目前狀態。
    docExpand: "展開這份文件",
    docCollapse: "收合這份文件",
    historyBootSystemTitle: "系統互動的版本紀錄",
    historyUserLanguageTitle: "使用者語言的版本紀錄",
    historyTermGlossaryTitle: "名詞對照表的版本紀錄",
    historyBootClaudeTitle: "啟動步驟（Claude Code）的版本紀錄",
    historyBootCodexTitle: "啟動步驟（Codex CLI）的版本紀錄",
    historyBootOffboardTitle: "停止的版本紀錄",
    historyAcceleratedStopTitle: "加速停止的版本紀錄",
    historyTaskCloseoutTitle: "任務結案的版本紀錄",
    historyTaskReassignPredecessorTitle: "任務轉派 · 給前任的版本紀錄",
    historyTaskTakeoverWithPredecessorTitle: "任務轉派 · 給接手人的版本紀錄",
    // T-6f44：這份**不再是唯讀的**（owner 的決定 2），所以它跟其他文件
    // 一樣真的會有版本紀錄。
    historyTaskUnblockedTitle: "擋住你任務的任務已解開的版本紀錄",
    historyTaskReadyForDoneTitle: "你手上的任務可以結案了的版本紀錄",
    // Keep the legacy key in the theme whitelist for saved packs; current cards
    // use the explicit factory-status keys below.
    defaultBadge: "預設",
    docStatusSyncedBadge: "與預設內容同步",
    docStatusModifiedBadge: "已修改",
    // ── detail: view / edit ──
    edit: "編輯",
    doneEdit: "完成編輯",
    cancel: "取消",
    reset: "重置",
    editorPlaceholder: "以 Markdown 撰寫…",
    // 唯讀區那一塊的標籤（T-3201）。owner 的裁定是他必須看得見改不動的那一半
    //（「以前 global context 是固定內容 我們也是會顯示 只是不給改」），所以它
    // 被畫出來但沒有編輯框；標籤要說清楚它為什麼不是壞掉的輸入框。
    docReadOnlyHead: "唯讀區（程式產生，改不動）",
    // 存檔失敗但伺服器沒有給任何可引用的理由時的墊底文案（T-c33e）。
    docActionFailed: "動作失敗，請稍後重試",
    // 超過字數上限的紅字，兩個數字都要在螢幕上（T-791e，T-c33e 起共用）。
    docOverCapLead: "現在 ",
    docOverCapMid: " 字，超過上限 ",
    docOverCapTail: " 字，請先刪掉一些再儲存。",
    // ── 版本紀錄（T-7d33）——每份可編輯長文件保留最近 3 次修改，可還原 ──
    historyTitle: "版本紀錄",
    historySub: "系統保留最近 3 次修改；還原會覆蓋目前內容。",
    // 只在真的刪得掉的文件（自訂任務手冊、自訂角色）下面出現——說明範圍，不是警告。
    historyDeleteNote:
      "版本紀錄只涵蓋這份文件的編輯；整份刪除不會留下紀錄，也無法從這裡還原。",
    historyLoading: "載入版本紀錄中…",
    historyError: "載入版本紀錄失敗，請稍後重試",
    historyEmpty: "還沒有保留任何版本",
    historyNoContent: "（當時是空白內容）",
    historyByLabel: "修改者",
    historyRestore: "還原這個版本",
    historyRestoreConfirmLead: "確定還原「",
    historyRestoreConfirmTail: "」這個版本？目前的內容會被覆蓋，但會存成新的版本紀錄。",
    historyRestoreConfirmAction: "確認還原",
    historyRestoreError: "還原失敗，請稍後重試",
    // 清單最後一列是預設內容，也是同步入口；打開後可先檢視內容與差異。
    historySeedTitle: "預設內容",
    historySeedNote: "這份文件最初附帶的內容。",
    historySeedRestore: "同步預設內容",
    historySeedConfirm: "確定同步預設內容？目前的內容會被覆蓋。",
    historySeedConfirmAction: "確認同步",
    // 預設內容讀不到時仍可同步，因為同步不需要先讀取這份內容。
    historySeedUnavailable:
      "預設內容目前讀不到，暫時無法顯示或比較；同步預設內容仍可執行。",
    // 讀完一個版本退回清單——關閉是離開版本紀錄，這是回上一層。
    historyBack: "返回版本列表",
    // 超過長度上限、伺服器一定會拒絕的版本：照樣列出來，但標成不可還原。
    historyBlockedBadge: "無法還原",
    historyBlockedReasonLead: "「",
    historyBlockedReasonMid: "」超過 ",
    historyBlockedReasonTail: " 字上限，而且沒有比目前的內容短，所以無法還原。",
    // ── 版本 modal（T-1f39）——點一列打開；預設看內容，右上角切到逐行差異 ──
    historyOpen: "檢視這個版本",
    historyPaneLabel: "顯示方式",
    historyPaneContent: "版本內容",
    historyPaneDiff: "與目前的差異",
    // 講明白比的是「伺服器上存著的」，不是編輯框裡還沒存的草稿。
    historyDiffNote: "與伺服器上目前存著的內容比較；編輯框裡尚未儲存的修改不算在內。",
    historyDiffPending: "目前的內容還沒載入完成，暫時無法比較。",
    historyVersionLabelLead: "此版本（",
    historyVersionLabelTail: "）",
    // 修改者：名字後面永遠附代號——名字會被改、代號不會，而還原是照代號認人的。
    historyActorLead: "（",
    historyActorTail: "）",
    historyCurrentLabel: "目前存檔內容",
    historyModalEmpty: "這個版本沒有任何內容。",
    // 只有預設內容本身是空文件時才會出現（全域情境的預設就是空文件），
    // 不能說成「這個版本沒有任何內容」。
    historyModalDefaultContent: "預設內容是空白的。",
    historyVersionUnreadable:
      "這個版本的內容目前讀不到，暫時無法顯示或比較。",
    historyClose: "關閉",
    // 一頁上同時放著兩份可編輯長文時（角色誌＝角色定義＋判準），標題只寫
    // 「版本紀錄」看不出管的是哪一份——卡片得自己講清楚。owner 2026-07-31 實際
    // 在畫面上踩到這件事。
    historyRoleDefTitle: "職責的版本紀錄",
    historyInsightTitle: "判準的版本紀錄",
    historyGlobalTitle: "全域情境的版本紀錄",
    // 任務定義頁：purpose／識別鍵已經不再留版本，卡片得說清楚它只代表 SOP。
    historySopTitle: "SOP 版本紀錄",
    historySopSub:
      "只有 SOP 會保留版本；用途與識別鍵的修改不留版本紀錄。系統保留最近 3 次修改；還原只會覆蓋 SOP。",
    historyManualSeedConfirm:
      "確定同步預設內容？整本手冊（名稱、用途、識別鍵、SOP 與負責成員）都會回到預設設定，目前的修改會被覆蓋。",
    historyField: {
      text: "內容",
      name: "名稱",
      definition_md: "職責",
      purpose: "用途",
      fields: "欄位",
      sop_md: "SOP",
      title: "標題",
      body: "內容",
    },
    // doc filenames
    // Honest load-failure notice — shown when the role/global-context fetch
    // REJECTED, so a failed load never reads as "no roles defined".
    loadError: "載入設定失敗，請稍後重試",
    // ── 角色定義：新增／刪除（M2-2）──
    addRole: "新增角色",
    addRoleName: "角色名",
    renameRole: "重新命名角色",
    addRoleSubmit: "建立",
    addRoleCancel: "取消",
    addRoleError: "建立失敗，請確認角色名後再試",
    customBadge: "自訂",
    deleteRole: "刪除",
    deleteRoleConfirmLead: "確定刪除角色「",
    deleteRoleConfirmTail:
      "」？該角色的正職成員會標記為已離開，聊天紀錄保留為唯讀歷史；職責與判準會永久刪除，無法復原。",
    deleteRoleConfirmAction: "確認刪除",
    deleteRoleOnline: "有成員在線上，無法刪除",
    deleteRoleError: "刪除失敗，請稍後重試",
    // ── 參數調整(伺服器參數;原本住在頭像選單的偏好設定,owner 2026-07-12
    // 搬到設定頁,讓參數集中一處。文案沿用搬家前的 profile.* 白話命名)──
    paramsLoadError: "載入設定失敗，請稍後重試",
    paramsSaveError: "沒存成，請再試一次",
    sessionTtl: "你的登入有效期",
    sessionTtlSub:
      "你在瀏覽器登入後多久要重新登入；修改後從下一次登入開始適用。",
    agentTokenTtl: "成員登入有效期",
    agentTokenTtlSub:
      "新啟動的成員與外包登入憑證會有效多久。",
    ttl12h: "12 小時",
    ttl24h: "24 小時",
    ttl7d: "7 天",
    ttl30d: "30 天",
    notice: "Claude 第一次通知",
    noticeSub:
      "Claude 的對話長到這個比例時，請成員把手上的事收尾、自己交給下一位接手（要比最後通牒小）。",
    handover: "Claude 最後通牒",
    handoverSub:
      "對話長到這個比例時直接換手；過了「加速停止秒數」成員就會被停下（40–90%）。",
    codexNotice: "Codex 第一次通知",
    codexNoticeSub:
      "Codex 的對話太長時會自動整理；整理到第幾次時，請成員收尾、自己交給下一位接手（要比最後通牒回合小）。",
    codexHandover: "Codex 最後通牒回合",
    codexHandoverSub:
      "自動整理這麼多次後，工作會自動換到一段新的對話繼續。",
    monitoringRefresh: "監控刷新間隔",
    monitoringRefreshSub:
      "監控畫面有連續變化時，最快每隔幾秒更新一次（1–60）。",
    seconds: "秒",
    secondOne: "秒",
    dueSoonLead: "快到期提醒",
    dueSoonLeadSub:
      "任務到期前多久開始標成「快到期」（1 分鐘到 30 天）。個別任務可以在任務卡上另外設定。",
    acceleratedGrace: "加速停止秒數",
    acceleratedGraceSub:
      "按下「加速停止」後，成員有多少秒可以收尾（10–3600）。",
    reassignHandoverTimeout: "轉派交接逾時秒數",
    reassignHandoverTimeoutSub:
      "任務轉派後，原本的外包成員多久沒更新任務就會被停下；每次更新都重新計時，正職成員不受影響。（60–86400 秒）",
    wardenCredentialLifetime: "機器登入有效期",
    wardenCredentialLifetimeSub:
      "設定機器登入憑證的有效時間（1–400 天）。在線機器會自動續期，並在下一次檢查時取得新設定（最多約 15 分鐘）；已簽發憑證維持原到期時間。錯過續期的機器要重新安裝。",
    runtimeLoginCheckInterval: "登入檢查間隔",
    runtimeLoginCheckIntervalSub:
      "Claude 或 Codex 已登入時，每台機器多久確認一次還在登入（30–3600 秒）。",
    runtimeLoginRecheckInterval: "未登入時重查間隔",
    runtimeLoginRecheckIntervalSub:
      "Claude 或 Codex 沒有登入時，每台機器多久再確認一次（30–3600 秒）。",
    diskUsageInterval: "磁碟用量量測間隔",
    diskUsageIntervalSub:
      "多久量一次 OffiCraft 在每台機器上佔用的磁碟空間（600–86400 秒，10 分鐘到 1 天）。",
    logKeepDays: "紀錄檔保留天數",
    logKeepDaysSub:
      "站台與所有成員機器上 OffiCraft 的執行紀錄檔每天換一個新檔，舊檔保留這麼多天後刪除（1–365 天）。",
    logKeepDaysUnit: "天",
    rounds: "次",
    // T-ae38 起(T-30f1 又拆過一次):上限不再是一個。這些文件被刪掉的成本差很多
    // ——角色定義是常設說明、判準是逐次累積的權衡——所以不再共用同一把尺。
    docCapDuty: "職責字數上限",
    docCapDutySub:
      "一個角色的職責最多可以寫幾個字（100–250000）。調低不會刪掉已經寫好的內容。",
    docCapInsight: "判準字數上限",
    docCapInsightSub:
      "一個角色的判準最多可以寫幾個字（100–250000）。調低不會刪掉已經寫好的內容。",
    docCapManualSop: "任務手冊 SOP 字數上限",
    docCapManualSopSub:
      "任務手冊 SOP 最多可以寫幾個字（100–250000）。調低不會刪掉已經寫好的內容。",
    // T-c9b4:喚醒快照的聊天區塊預算。刻意不跟上面那幾格共用一段說明——兩個方向
    // 都能調這件事現在兩邊一樣(owner 2026-09-07 把那幾格的下限一律改成 100),
    // 但上下限的數字不同,而且那幾格管的是存起來的文件、這一格管的是每次重新
    // 裝箱的區塊,「調低不弄壞既有內容」在兩邊成立的理由並不一樣。
    // T-8:備份保留份數 N。說明文字必須把整數本身講不出來的兩件事講明——
    // 「是份數不是天數」與「是每一池不是每個資料夾」——因為需要知道的是轉這個
    // 旋鈕的人。「每類各計」只放在 ⓘ,欄位旁的單位只寫「份」(owner)。
    backupRetain: "備份保留份數",
    backupRetainSub:
      "要保留幾份資料備份（1–20，算的是份數不是天數）。備份不含附件。定時與手動備份共用一組；升級前備份是另一組。每組最多保留這個份數；超過上限的備份會在下一份備份完成時永久刪除。",
    backupRetainUnit: "份",
    backupInterval: "自動備份頻率",
    backupIntervalSub:
      "多久自動備份一次資料庫（不含附件，1 小時–7 天）。間隔越短，磁碟寫入越多，保留的份數能回溯的時間也越短；超過間隔兩倍沒有新的定時備份，備份健康就會顯示異常。改了以後 15 分鐘內生效。",
    backupIntervalRange: "自動備份頻率請填 1 小時到 7 天之間的整數",
    // T-122:建議回覆清單(T-33 加上第三份)。刻意是一格一個訊息框而不是共用
    // 一格——請示卡的回覆、任務訊息與傳承條目的訊息是三件不同的對話,同一句話
    // 放錯格子就不合用(owner 裁定)。
    // 四格的標題已說明是哪一格，不加 ⓘ 說明；只有讀者從標題看不出來、又需要知道
    // 的事才加（frontend/.claude/rules/css-layout-traps.md「說明收進 ⓘ」）。
    suggestedRepliesReplyCard: "請示卡建議回覆",
    suggestedRepliesTaskMessage: "任務訊息建議回覆",
    suggestedRepliesLoreMessage: "傳承訊息建議回覆",
    suggestedRepliesChat: "聊天室建議回覆",
    externalCardLook: "外部請示卡的頁面外觀",
    externalCardLookSub: "對方打開連結時看到的背景和配色",
    externalCardLookTheme: "跟著系統主題",
    externalCardLookPastel: "固定粉彩",
    suggestedReplyPlaceholder: "例:收到,照這樣做",
    suggestedReplyAdd: "新增一句",
    suggestedReplyRemove: "刪除這一句",
    suggestedReplyMoveUp: "往上移",
    suggestedReplyMoveDown: "往下移",
    // owner rc-76ab62ceb3ff:「超過就直接拒絕存檔並告訴你為什麼,不會偷偷截斷」。
    // 所以輸入框不設 maxLength(瀏覽器會在貼上時無聲砍掉超出的部分),超過就把
    // 原文留在畫面上、印出這一句、不送出。
    suggestedRepliesTooLong: (len: number, max: number) =>
      `這一句 ${len} 字,超過上限 ${max} 字。改短一點才會存檔——超過的部分不會被自動截掉,也不會存進去。`,
    suggestedRepliesFull: "已經有 20 句了。要再加,先刪掉一句。",
    chatBudget: "喚醒聊天字數預算",
    chatBudgetSub:
      "成員重新開始工作時，最多帶回多少字的近期聊天（1000–13000）。調低只會讓帶回的訊息變少。",
    // T-119:步驟備註字數上限。說明文字必須講出它「可以調低」與「只管步驟
    // 備註」這兩件事,因為前者是它跟上面五格文件上限相反的地方,後者是轉這個
    // 旋鈕的人最容易誤以為連帶變寬的東西。
    loreCapRole: "成員傳承字數上限",
    loreCapRoleSub:
      "每位成員開機時最多讀多少字的成員傳承。放不下的整筆不會被讀到，也不會有錯誤訊息。",
    loreCapManual: "任務傳承字數上限",
    loreCapManualSub:
      "成員讀任務手冊時，最多一起讀多少字的任務傳承。跟成員傳承分開計算。",
    loreCapTitle: "傳承標題字數上限",
    loreCapTitleSub:
      "一筆傳承的標題最多幾個字。超過的話整筆存不進去；已經存好的不受影響。",
    loreCapBody: "傳承內容字數上限",
    loreCapBodySub:
      "一筆傳承的內容最多幾個字。超過的話整筆存不進去；已經存好的不受影響。",
    durationUnit: "單位",
    secretCardUnretrievedTtl: "Secret 請示卡的等待取得時間",
    secretCardUnretrievedTtlSub:
      "你提供內容後，成員要在這段時間內取得（1 分鐘到 30 天）；時間到還沒取得，內容就會刪除，這張卡失效。只影響之後提供的內容。",
    secretCardUnretrievedTtlRange: "等待取得時間請填 1 分鐘到 30 天之間的整數",
    secretCardRetention: "Secret 請示卡的取得後保留時間",
    secretCardRetentionSub:
      "成員第一次取得後，內容再保留多久，這段時間內可以再取得（0 秒到 1 天）。時間一到就刪除；填 0 是第一次取得當下就刪除。",
    secretCardRetentionRange: "取得後保留時間請填 0 秒到 1 天之間的整數",
    stepNoteCap: "任務步驟備註字數上限",
    stepNoteCapSub:
      "一個任務步驟的備註最多可以寫幾個字。調低不會刪掉已經寫好的內容。",
    docUsage: "已用字數",
    chars: "字",
    // ── 存檔回讀對帳（T-1c2e，rework 後住在系統更新與備份區：secret 只顯示
    // 已設定/未設定,絕不露明文;自動更新開關存檔後回讀對帳（寫入 → 重新
    // GET → 比對）,回饋誠實反映伺服器實際存了什麼）──
    configSecretSet: "已設定",
    configValueUnset: "未設定",
    configSaving: "存檔中…",
    configSaved: "已儲存",
    // 失敗路徑蓋兩種情境：寫入被拒（伺服器值沒變）與 PATCH 成功但回讀
    // 對帳失敗（無從確認伺服器存了什麼）——文案不斷言伺服器狀態，只講
    // UI 的誠實事實：無法確認 + 顯示值回到伺服器最後確認的值。
    configSaveFailed: "沒有儲存成功，已恢復原本的值，請再試一次",
    // ── 任務手冊（SPEC §5：任務類型／playbook 的定義與維護;與角色誌並列。
    // 不對使用者顯示內部檔名 — 手冊是內容，不是檔案）──
    manuals: "任務手冊",
    manualsLoadError: "載入任務手冊失敗，請稍後重試",
    manualsEmpty: "還沒有任務手冊 — 從下方新增第一個",
    addManual: "新增任務手冊",
    addManualName: "顯示名稱（例：審查 PR）",
    addManualSubmit: "建立",
    addManualCancel: "取消",
    addManualError: "建立失敗，請確認顯示名稱後再試",
    deleteManual: "刪除",
    deleteManualConfirmLead: "確定刪除任務手冊「",
    deleteManualConfirmTail:
      "」？其定義與 SOP 將一併移除，無法復原。",
    deleteManualConfirmAction: "確認刪除",
    // 有非終態任務 → server 409;講人話
    deleteManualOpenTasks: "這份手冊還有未結束的任務，先讓它們結束才能刪除",
    deleteManualError: "刪除失敗，請稍後重試",
    // 詳情頁籤
    manualTabDefinition: "任務定義",
    // 任務定義三題（§5.2 引導式定義表）
    manualDisplayName: "顯示名稱",
    manualDisplayNamePlaceholder: "取個好懂的名字（留空就顯示內部 ID）…",
    manualQ1: "這是什麼任務？",
    manualQ1Hint:
      "負責接案的成員讀這段，判斷收到的要求要不要開成這類任務。",
    manualQ1Placeholder: "描述這類任務的用途…",
    manualQ2: "需要哪些資訊？",
    manualQ2Hint:
      "開始做之前一定要有的資訊。把其中一項設成 🔑識別鍵，同一個值（例如同一個 PR 連結）的後續訊息就會併進同一個任務，不會另開新任務。",
    manualQ3: "該怎麼做？",
    // 三塊各自編輯（owner 2026-07-31 選定 P1）：每一塊的標頭各有一顆 編輯，
    // 三顆長得一樣，所以無障礙名稱要把區塊名帶進去。
    manualEditSectionLead: "編輯「",
    manualEditSectionTail: "」",
    manualEmptyHint: "尚未填寫",
    manualFieldNamePlaceholder: "欄位名稱",
    manualFieldRequired: "必填",
    manualFieldOptional: "選填",
    manualFieldKey: "🔑 識別鍵",
    manualAddField: "新增欄位",
    manualRemoveField: "刪除欄位",
    manualNoFields: "尚未定義欄位",
    manualSaveError: "儲存失敗，請稍後重試",
    // 負責成員設定卡（執行者在任務建立時由手冊決定;外包的模型/投入度/份數
    // 也在這裡設定，指派本身一律由伺服器執行）
    assigneeTitle: "負責成員",
    // 手冊 hub 摘要卡副標（照 mock-manual-detail mockup）
    assigneeSummarySub: "負責成員 · 這份手冊的所有任務由他負責",
    assigneeHint:
      "這類任務由誰執行 — 指定成員，或外包（模型、投入度與份數在此設定，指派由伺服器執行）。",
    assigneeUnset: "未設定",
    assigneeKindMember: "成員",
    assigneeKindOutsource: "外包",
    // 編輯面（成員面板式，照 mock-manual-assignee-edit / seth-ui-3）
    assigneeToggleMember: "指定成員",
    assigneeToggleOutsource: "外包",
    assigneeModelLabel: "模型",
    assigneeModelPlaceholder: "模型（留空用預設）",
    assigneeEffort: "投入程度",
    assigneeMachineLabel: "機器",
    // 機器狀態字：讀現有 machines（online）＋ monitoring（agents 數）——
    // 線上且無 agent ＝ 閒置、線上有 agent ＝ 忙碌、離線 ＝ 離線（誠實映射）
    assigneeMachineIdle: "閒置",
    assigneeMachineBusy: "忙碌",
    assigneeMachineOffline: "離線",
    assigneeMachineUnset: "未選機器",
    assigneeMachineNote:
      "這份手冊的外包只會在你選的機器上喚醒。沒選機器、或該機器離線時，一律不喚醒，原因會顯示在該外包上。",
    assigneeCopies: "雇用數量",
    assigneeCopiesDecrease: "減少",
    assigneeCopiesIncrease: "增加",
    assigneeUnlimited: "無限",
    assigneeClear: "解除設定",
    assigneeNoMembers: "沒有可指定的成員",
    // 任務規劃段（hub 的兩張子頁入口卡）
    manualPlanningSection: "任務規劃",
    manualSuggestedRepliesSection: "建議回覆",
    manualSuggestedRepliesSub: "回覆這類任務的請示卡、在這類任務上傳訊息，或跟負責這類任務的外包聊天時，可一鍵帶入的句子。",
    manualSuggestedRepliesEmpty: "這類任務還沒有專屬的句子。",
    manualSuggestedRepliesLoadError: "建議回覆載入失敗。",
    manualSuggestedRepliesRetry: "重新載入",
    manualSuggestedRepliesSaveError: "建議回覆沒有存成功，畫面已換回伺服器上的內容。",
    manualSuggestedRepliesDismiss: "知道了",
  },
  channelJoin: {
    errorAnswerAltered: "站台的回應沒有通過驗證，可能在途中被改過。",
    errorUnreachable: "無法經加密通道連上站台，請確認連線後再試。",
    errorOther: "站台沒有完成這次登入。",
    errorJoinedInAnotherTab: "這個瀏覽器已經在另一個分頁登入，請重新整理這一頁。",
    statusUnreadable: "讀不到站台的登入狀態。",
    noRecord: "這個站台還不能用密碼加入新的瀏覽器（例如升級後 Owner 還沒有用密碼登入過）。先在已加入的瀏覽器用密碼登入一次，之後這裡就能用密碼加入。",
    enforceOff: "這個站台目前不需要加入，請重新整理後登入。",
    reload: "重新整理",
    disabled: "這個站台目前無法用密碼加入瀏覽器，登入也不會改變這一點。請到 server 主機查看 server 的啟動紀錄；使用說明的〈Troubleshooting and FAQ〉頁〈Encrypted channel〉一節說明該怎麼處理。",
    passkeyErrorExpired: "通行密鑰的請求在確認前就過期了，請再試一次。",
    passkeyErrorAddress: "這個網址不能使用通行密鑰，請改用新增通行密鑰時的網址開啟控制台，或改用密碼。",
  },
};

export type Dict = typeof zh;
