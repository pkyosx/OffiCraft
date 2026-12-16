---
paths:
  - "src/api/**"
  - "src/hooks/**"
  - "src/lib/deltaSink.ts"
  - "src/lib/ownerUnread.ts"
  - "src/lib/sharedSnapshot.ts"
  - "src/components/OnboardingBanner*"
  - "src/components/BuildUpdateBanner*"
  - "src/lib/staleBuild*"
  - "src/lib/unsavedInput*"
  - "src/types.ts"
---

# Data layer

## 單向 seam

資料只能沿 wire → mappers → types → adapter → mock/http → hooks → component 流動。api/index.ts 的 USE_MOCK 是唯一切換點；元件不可直接 fetch。新端點要同時補 wire、mapper、型別、adapter、mock、http 與必要測試。

所有非 2xx 都轉成 ApiError，讀 server 的 error.code 與 error.message；不要用 message regex 判斷錯誤。mock 必須回同一個 envelope。

`error.code` 只有一份表：`docs/design/api-error-envelope.codes.json`，由 `api/errorCodes.ts` 的 `codeForStatus` 讀入（server 的 `errorCodeForStatus` 與 conformance 的 `CODE_BY_STATUS` 也各自對它斷言）。mock 與測試都不得手寫 code：mock 用 `mockApiError(message, status, serverMessage)`，不 import `ApiError`；測試裡造假回應寫 `codeForStatus(status)`。手寫過的 `bad_request` 是 server 從來不會送的字串，讓依 code 分支的元件測試跟一個不存在的 server 達成一致。`ApiError.code` 本身仍是自由字串——它裝的是線上真回應，server 日後新增 code 不能讓前端編不過。

加密通道的 service worker 自己回的 `channel_*` 碼（`CHANNEL_WORKER_CODES`，server 不會送）訊息是英文；`ApiError` 建構時就把 `serverMessage` 換成主控台目前語言的句子、英文原文放在技術細節後面。畫面照常顯示 `serverMessageOf`，不要在元件裡再包一層，否則會出現兩次。

## SSE 與 refetch

api/http.ts 的 toSseDelta 只投影事件身分欄：id、from、to、reader、peer；其他 status／priority 等欄位在 seam 就丟掉，讓下游型別上不可能偷偷 merge payload。唯一例外是 `chat` 刪除 delta 的 `deleted_ts`（投影成 `deletedTs`）：刪除不能取消，值不會過期，可以直接標示持有的那一列（spec/sse.md §2.2）。姓名任一缺少就完整 refetch，不可當成「無變更」：串流沒有 replay，空名字代表不知道漏了什麼。

帶 `requestVersion` 的 hook（useMachines、useMonitoring）：那個版本號**只能由真的送出請求的路徑遞增**。事件幀不得「遞增版本卻不發請求」——那會作廢每一支在飛的請求、卻沒有任何請求負責補回來，畫面只能等下一次 trailing 重抓。事件幀的意思是「可能有更新的答案」，不是「在飛的這個答案是錯的」：讓它照自己的版本落地，另外排程 coalesced 的後續重抓。版本號守的是**送出順序**（後送出的才准 setState，與回應先後無關），那條保證仍在，不要連它一起拆掉。

useMembers、useOutsourceWorkers 與 useChatUnread 同樣依送出順序判斷，但規則是**比已落地的更新就採用**，不是只准最後送出的落地：最新那支若失敗，較舊的答案仍是手上最好的。兩個名冊 hook 的清單與單筆讀取共用 `lib/rosterReadOrder.ts` 的序號，每次讀取都要經過它：已有較晚送出的清單落地時，較舊的清單整份丟棄（包含名單本身）；否則採用這份清單，只有已落地較新單筆讀取的那幾列保留現值。不要整份丟掉較舊的清單，其他列的更新只在它身上。useChatUnread 只有一個數字，序號留在 hook 內；較舊的答案不得清掉較新讀取失敗留下的 staleRef。

downlink 只有一條、且是 module-level singleton。瀏覽器只會自己重試「暫時性」的斷線（`readyState` 回到 CONNECTING）；non-200、401、`Content-Type` 不對會讓它**永久 CLOSED 且再也不重試**。那一格是前端自己的責任：偵測到 CLOSED 就把 `sseSource` 清成 null（不清 ⇒ 之後每次 `ensureSseSource()` 都會 early-return 在那具屍體上）、backoff 重建，而**重建出來的那條連線第一次 open 必須 resync**。只重連不 resync 比不重連更糟：串流沒有 replay，斷線期間的 delta 就此永久消失，而畫面看起來完全正常。

401 不走重連：先問 `/api/events` 本身拿到什麼狀態碼（`onerror` 不帶狀態碼，猜就是二選一都會錯——猜過期會被伺服器抖一下就登出，猜抖動會對已經說不的伺服器無限重打），站台自己回的 401／403（帶錯誤 envelope）⇒ `handleUnauthorized()` 停止重試。連不到（fetch reject）、站台前面的代理自己回的 401／403（例如 Cloudflare 的驗證頁），以及憑證還在、只是頁面在等加密通道，都不是登入失效：排下一次重連。一般請求、附件上傳與比較頁的 401 用同一個判斷（`isStationRefusal`），並比對送出時的憑證（`handleUnauthorizedFor`）；會換發憑證的請求包在 `swappingCredential` 裡。

**連線健康度要 publish 給 UI**（`Api.subscribeConnection`）。整個座艙都是 delta 驅動的，所以「連線死掉」跟「今天很安靜」在畫面上長得一模一樣；靜默自癒等於把一個看得見的停頓換成一個看不見的洞。mock 沒有 transport 可以掉，只回一次 `live`。

**站台換版偵測**（`lib/staleBuild.ts`，由 `BuildUpdateBanner` 啟動）：頁面的版本是載入後第一次讀到的 `/api/version` git_sha，不是前端 build 時的 sha——self-build 的 git_sha 在執行時讀 git，跟前端 build 的 commit 不一定相同，拿 build 時的 sha 比會永遠提示。連線從非 live 回到 live、主題檔回 404（`reportStaleAsset`）、`vite:preloadError` 時重讀；`"unknown"`、空字串與讀取失敗都當讀不到，不提示也不重新整理。分頁不在前景（`document.visibilityState` 不是 visible；刻意不用 `isWindowActive`：WebKit 的 App 內建瀏覽器與主畫面 App 在第一次點畫面前回報沒有焦點，會把正在看的頁面重新整理掉，owner 2026-11-19 裁定只看前景）且沒有未送出內容（`hasAnyChatDraft` 或打過字的文字欄位）、也沒有還沒收到回應的寫入（`api/client.ts` 的 `hasWritesInFlight`；composer 送出時先清草稿，所以送出途中只有它看得到）才自動重新整理；只被寫入擋住時每秒再試，同一分頁同一個新 sha 只自動一次（sessionStorage `oc.staleBuildReloadedSha`；存不進去就不自動）。

deltaSink 每個 burst 只做一次同步決策；coalesce 留在決策層，不要跨 tick debounce。narrowToHeld 的語意固定為：null = 全量、非空 = 指定項目、空集合 = 只指向其他項目。task topic 不走 narrowToHeld：清單可能新增列，所以 useTasks 把 delta 點名的 id（加上依賴列顯示了它們的持有列）連同目前的篩選與 lane 一起送 `GET /api/tasks?ids=`，排序欄位沒動的列原位取代；問了卻沒回（離開清單）、回來了卻不在手上或排序欄位動了，就從第一頁重問那份清單（問回手上同樣多的列），因為順序與 offset 是伺服器的。完整讀取失敗後，下一次讀取一律升級成完整讀取。沒點名任何 id 的 delta 才全量（每份清單從第一頁重問、計數重問）。chat、chat_read、roster 在沒有持有項目時可跳過。

只有在單筆回應是清單列的真正 superset 時才可 per-item：

- outsource worker 可按單筆更新，但 owner-unread 述詞要判斷是否真的可能改變；移動到 owner 才需要刷新。
- member 可按單筆更新，且要保留 server unread count；一次事件超過一個 id 就全量。
- task 不可用單筆 `GET /api/tasks/{id}` 更新：清單列有 dep_tasks，TaskDTO 沒有；TaskCard 的依賴 chip 以清單列為準。按 id 重讀一律走清單端點的 `?ids=`。
- useChatUnread 只代表總聊天未讀；只有 chat 與 chat_read 都無持有項目時可跳過，其餘 topic 仍全量。

GET /api/chat 在任何路徑都不會前進 watermark（T-48 owner 裁定：標已讀要由明確表達該意圖的 API 做，改為 POST /api/chat/mark-read；原本用來閃避這個副作用的 peek 參數同批刪除）；chat 用 from/to 判斷 peer，chat_read 用 reader 判斷 peer。沒有 peer 名稱時走全量路徑。

owner unread 只由共享的 lib/ownerUnread.ts 判定：chat.to 或 chat_read.reader 指向 owner 才能改 owner badge（此述詞只回答「什麼能改 server 上的那個數字」；consumer 要據此跳過 refetch，還要自己持有的數字不是舊的——上一次 fetch 失敗過就不算，見 useChatUnread 的 staleRef）；owner 不算 roster member。每個 burst 有兩個以上候選時一律全量，單筆也不能只看事件數猜測；一則 agent↔agent 加一則給 owner 的事件會在同一 microtask 形成混合 burst，若逐則跳過會吃掉真正需要更新的那一半。

任何 per-item 路徑都先查 `api/dtoParity.ts` 與實際 Go handler，確認單筆 response 是清單列的真正 superset；測試 mock 不得比凍結 wire 慷慨，否則 jsdom 會用 server 不可能回的欄位把壞路徑驗綠。`TaskDTO` 沒有 `dep_tasks` 時，不能把 `narrowToHeld` 順手接回 task；依賴 chip 必須繼續讀有該欄位的清單列。

## 共享設定快照

所有 mount 都經 loadServerSettings，不可各自直接呼叫 settings API。共享層負責 single-flight、快取與 generation；同 tab 的 patch echo、登入變更與明確 refresh 要 invalidate。不要加 TTL。別的分頁或裝置存設定時 server 發 `settings` delta（payload null、只給 owner）；目前只有 i18n provider（顯示偏好）、useSuggestedRepliesChat（全成員的聊天室建議回覆）與 useOwnerAvatar（owner 的個人頭像）接它、以 refreshServerSettings 重讀，其他讀設定的地方仍是掛載時那份，不要假定它們跨 tab 即時同步。

舊 GET 不得覆寫已採用的 patch。onboarding: null 是正常終態；running 在 activate 回應前要先持久化，輪詢直到 failed/success，讀取錯誤也要繼續輪詢。

## 成員與任務類型的建議回覆

`useChatSuggestedReplies`（`GET /api/chat/suggested-replies`，全體成員一份）與 `useTaskManualSuggestedReplies`（`GET /api/task-manual-suggested-replies`，每種任務類型一份）都只在 App 掛一次，各經自己的 provider 給整棵樹；兩者共用 `useKeyedSuggestedReplies` 的讀寫邏輯。聊天室（OfficePage）與請示卡回覆框（`ReplyComposer`，依 `card.from`）讀 `useChatSuggestedRepliesContext`，請示卡回覆框（依 `card.task?.typeKey`）、聊天室（`ChatArea`，依外包對象的 `taskTypeKey`）、任務卡訊息框（`TaskCard`，依 `task.typeKey`）與任務手冊頁讀 `useTaskManualSuggestedRepliesContext`，不要在頁面或卡片裡再掛一次 hook（會多一支讀取，且 ChatArea 畫面時不准碰 api）。沒有 provider 時等同「還沒讀到」：沒有句子、也沒有編輯入口。元件測試要句子時包 `src/test/suggestedReplies.tsx` 的 `WithSuggestedReplies`（兩份 provider 都包）；它也會訂閱事件，所以 mock `subscribeEvents` 抓「最後一個訂閱者」的測試不要包它。

## owner 的顯示名字

`t.user` 是**主題**給「人類」的預設稱謂（預設「CEO（你）」、仙俠主題「市長（你）」），**不是 owner 設的名字**。owner 真正的暱稱在 server（`/api/settings` 的 `owner_name`），由 `useOwnerName` 讀。凡是把 owner 當**參與者**畫出來的面（聊天區 `nameOf` 的 owner 分支、文件歷史的修改者列），一律讀 `useOwnerDisplayName(t.user)`，不可直接印 `t.user` —— 兩種畫法並存時，同一個人會在同一個畫面上有兩個名字（2026-08-22 owner 實機回報）。

`useOwnerDisplayName` 走 `OwnerNameProvider`（App 提供，值來自那唯一一次 `useOwnerName`），**不是各自再 mount 一次 hook**：`<ChatArea>` 在畫一條對話時不准碰 api client（`ChatArea.quote-no-fetch.test.tsx` 斷言呼叫數為 0），再掛一個 mount-fetch 會直接把它弄紅。沒有 provider 時退回 `fallback`，那也正是「還沒載入」與「載入失敗」的答案 —— 失敗絕不可以偽裝成一個名字。
