---
paths:
  - "src/api/**"
  - "src/hooks/**"
  - "src/lib/deltaSink.ts"
  - "src/lib/ownerUnread.ts"
  - "src/lib/sharedSnapshot.ts"
  - "src/lib/freshRead*"
  - "src/lib/failedReads*"
  - "src/lib/rosterReadOrder.ts"
  - "src/App.request-budget.test.tsx"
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

`error.code` 只有一份表：寫在 server 的 `server/ocserverd/server.go`（`errorCodeForStatus` 讀的那張），由 `bin/gen-shared-values` 產生 `docs/design/api-error-envelope.codes.json`，`api/errorCodes.ts` 的 `codeForStatus` 與 conformance 的 `CODE_BY_STATUS` 都讀那份 JSON（`make drift-shared-values` 擋它過期）。mock 與測試都不得手寫 code：mock 用 `mockApiError(message, status, serverMessage)`，不 import `ApiError`；測試裡造假回應寫 `codeForStatus(status)`。手寫過的 `bad_request` 是 server 從來不會送的字串，讓依 code 分支的元件測試跟一個不存在的 server 達成一致。`ApiError.code` 本身仍是自由字串——它裝的是線上真回應，server 日後新增 code 不能讓前端編不過。

加密通道的 service worker 自己回的 `channel_*` 碼（`CHANNEL_WORKER_CODES`，server 不會送）訊息是英文；`ApiError` 建構時就把 `serverMessage` 換成主控台目前語言的句子、英文原文放在技術細節後面。畫面照常顯示 `serverMessageOf`，不要在元件裡再包一層，否則會出現兩次。

## SSE 與 refetch

api/http.ts 的 toSseDelta 只投影事件身分欄：id、from、to、reader、peer；其他 status／priority 等欄位在 seam 就丟掉，讓下游型別上不可能偷偷 merge payload。唯一例外是 `chat` 刪除 delta 的 `deleted_ts`（投影成 `deletedTs`）：刪除不能取消，值不會過期，可以直接標示持有的那一列（spec/sse.md §2.2）。姓名任一缺少就完整 refetch，不可當成「無變更」：串流沒有 replay，空名字代表不知道漏了什麼。

帶 `requestVersion` 的 hook（useMachines、useMonitoring）：那個版本號**只能由真的送出請求的路徑遞增**。事件幀不得「遞增版本卻不發請求」——那會作廢每一支在飛的請求、卻沒有任何請求負責補回來，畫面只能等下一次 trailing 重抓。事件幀的意思是「可能有更新的答案」，不是「在飛的這個答案是錯的」：讓它照自己的版本落地，另外排程 coalesced 的後續重抓。版本號守的是**送出順序**（後送出的才准 setState，與回應先後無關），那條保證仍在，不要連它一起拆掉。

成員名冊與 useChatUnread 同樣依送出順序判斷，但規則是**比已落地的更新就採用**，不是只准最後送出的落地：最新那支若失敗，較舊的答案仍是手上最好的。名冊的清單與單筆讀取共用 `lib/rosterReadOrder.ts` 的序號，每次讀取都要經過它：已有較晚送出的清單落地時，較舊的清單整份丟棄（包含名單本身）；否則採用這份清單，只有已落地較新單筆讀取的那幾列保留現值。不要整份丟掉較舊的清單，其他列的更新只在它身上。useChatUnread 只有一個數字，序號留在 hook 內；較舊的答案不得清掉較新讀取失敗留下的 staleRef。

downlink 只有一條、且是 module-level singleton。瀏覽器只會自己重試「暫時性」的斷線（`readyState` 回到 CONNECTING）；non-200、401、`Content-Type` 不對會讓它**永久 CLOSED 且再也不重試**。那一格是前端自己的責任：偵測到 CLOSED 就把 `sseSource` 清成 null（不清 ⇒ 之後每次 `ensureSseSource()` 都會 early-return 在那具屍體上）、backoff 重建，而**斷過之後的每次 open 都必須 resync**。只重連不 resync 比不重連更糟：串流沒有 replay，斷線期間的 delta 就此永久消失，而畫面看起來完全正常。

**什麼時候整站重讀（resync）**（`api/http.ts`）：

- 串流斷過（或還沒開著就有讀取送出去）之後的 open：那段時間的變更沒有任何事件會說。
- 收到任何資料時，發現距離上一次超過 `SSE_HEALTHY_GAP_MS`。一定要在收到的當下判斷：手機從背景回來時，積壓的心跳可能比 focus 先到，等 focus 才量，間隔看起來是正常的。頁面隱藏時先記著，回來才讀。
- 回到頁面（focus 或 visibilitychange）時串流沒開著、安靜太久、或時鐘倒退量不出來。一次回來只讀一輪。

**載入頁面時讀取等串流先開**（`api/firstStreamOpen.ts`，由 `api/client.ts` 對每個帶憑證的 GET 套用）：先讀再開的話，中間的變更沒有事件會說，只能整站再讀一遍。等到 open、串流失敗或 `FIRST_OPEN_LIMIT_MS` 為止；後兩種情況讀取照送，之後的 open 會 resync。只擋工作階段的第一條串流，斷線重連期間的讀取不等。不經 `client` 的讀取不會被擋，也不會被記下，新增時要自己處理這段空窗。

除此之外，回到頁面**不重讀**，只補讀失敗過的讀取（`lib/failedReads.ts`）。所以新增任何跟著事件更新的讀取，都要用 `watchFailedReads`（讀取寫在 effect 裡）或 `useFailedReadWatch`（寫在 callback 裡）包住；漏包的話，那支讀取失敗一次之後畫面會停在舊資料，直到下一個相關事件。也要加進 `hooks/useFailedReadWatch.test.tsx` 的表。404 是伺服器的回答，不算失敗。

同一支讀取會重疊，較舊的答案可能最後才到；回到頁面已不會替它更正。所以答案要用同一個物件的 `land(read, onAnswer)` 寫入畫面，它只在沒有更晚送出的讀取已回答時才呼叫 `onAnswer`（404 也算已回答）；事件、存檔後與手動的重讀都要經過同一個 `land`，並加進 `hooks/useFailedReadWatch.test.tsx` 裡「較舊的答案最後才到」的表。直接用 `watch` 的地方要自己比對送出順序。共享設定快照本身會丟掉較舊的答案，只有本分頁存檔（`adoptServerSettings`）之後，存檔前送出的讀取才會原樣交回，所以讀設定的 `land` 要用「存檔前送出、最後才到」的情境測。

401 不走重連：先問 `/api/events` 本身拿到什麼狀態碼（`onerror` 不帶狀態碼，猜就是二選一都會錯——猜過期會被伺服器抖一下就登出，猜抖動會對已經說不的伺服器無限重打），站台自己回的 401／403（帶錯誤 envelope）⇒ `handleUnauthorized()` 停止重試。連不到（fetch reject）、站台前面的代理自己回的 401／403（例如 Cloudflare 的驗證頁），以及憑證還在、只是頁面在等加密通道，都不是登入失效：排下一次重連。一般請求、附件上傳與比較頁的 401 用同一個判斷（`isStationRefusal`），並比對送出時的憑證（`handleUnauthorizedFor`）；會換發憑證的請求包在 `swappingCredential` 裡。

**連線健康度要 publish 給 UI**（`Api.subscribeConnection`）。整個座艙都是 delta 驅動的，所以「連線死掉」跟「今天很安靜」在畫面上長得一模一樣；靜默自癒等於把一個看得見的停頓換成一個看不見的洞。mock 沒有 transport 可以掉，只回一次 `live`。

**站台換版偵測**（`lib/staleBuild.ts`，由 `BuildUpdateBanner` 啟動）：頁面的版本是載入後第一次讀到的 `/api/version` git_sha，不是前端 build 時的 sha——self-build 的 git_sha 在執行時讀 git，跟前端 build 的 commit 不一定相同，拿 build 時的 sha 比會永遠提示。連線從非 live 回到 live、主題檔回 404（`reportStaleAsset`）、`vite:preloadError` 時重讀；`"unknown"`、空字串與讀取失敗都當讀不到，不提示也不重新整理。分頁不在前景（`document.visibilityState` 不是 visible；刻意不用 `isWindowActive`：WebKit 的 App 內建瀏覽器與主畫面 App 在第一次點畫面前回報沒有焦點，會把正在看的頁面重新整理掉，owner 2026-11-19 裁定只看前景）且沒有未送出內容（`hasAnyChatDraft`，含請示卡改過的勾選，或打過字的文字欄位）、也沒有還沒收到回應的寫入（`api/client.ts` 的 `hasWritesInFlight`；composer 送出時先清草稿，所以送出途中只有它看得到）才自動重新整理；只被寫入擋住時每秒再試，同一分頁同一個新 sha 只自動一次（sessionStorage `oc.staleBuildReloadedSha`；存不進去就不自動）。

deltaSink 每個 burst 只做一次同步決策；coalesce 留在決策層，不要跨 tick debounce。narrowToHeld 的語意固定為：null = 全量、非空 = 指定項目、空集合 = 只指向其他項目。task topic 不走 narrowToHeld：清單可能新增列，所以 useTasks 把 delta 點名的 id（加上依賴列顯示了它們的持有列）連同目前的篩選與 lane 一起送 `GET /api/tasks?ids=`，排序欄位沒動的列原位取代；問了卻沒回（離開清單）、回來了卻不在手上或排序欄位動了，就從第一頁重問那份清單（問回手上同樣多的列），因為順序與 offset 是伺服器的。完整讀取失敗後，下一次讀取一律升級成完整讀取。沒點名任何 id 的 delta 才全量（每份清單從第一頁重問、計數重問）。chat、chat_read、roster 在沒有持有項目時可跳過。

只有在單筆回應是清單列的真正 superset 時才可 per-item：

- 成員（正職與外包同一份名冊）只有未讀數可按單筆更新，owner-unread 述詞要判斷是否真的可能改變；一次事件超過一個 id 就全量。
- task 不可用單筆 `GET /api/tasks/{id}` 更新：清單列有 dep_tasks，TaskDTO 沒有；TaskCard 的依賴 chip 以清單列為準。按 id 重讀一律走清單端點的 `?ids=`。
- useChatUnread 只代表總聊天未讀；只有 chat 與 chat_read 都無持有項目時可跳過，其餘 topic 仍全量。

GET /api/chat 在任何路徑都不會前進 watermark（T-48 owner 裁定：標已讀要由明確表達該意圖的 API 做，改為 POST /api/chat/mark-read；原本用來閃避這個副作用的 peek 參數同批刪除）；chat 用 from/to 判斷 peer，chat_read 用 reader 判斷 peer。沒有 peer 名稱時走全量路徑。

owner unread 只由共享的 lib/ownerUnread.ts 判定：chat.to 或 chat_read.reader 指向 owner 才能改 owner badge（此述詞只回答「什麼能改 server 上的那個數字」；consumer 要據此跳過 refetch，還要自己持有的數字不是舊的——上一次 fetch 失敗過就不算，見 useChatUnread 的 staleRef）；owner 不算 roster member。每個 burst 有兩個以上候選時一律全量，單筆也不能只看事件數猜測；一則 agent↔agent 加一則給 owner 的事件會在同一 microtask 形成混合 burst，若逐則跳過會吃掉真正需要更新的那一半。

任何 per-item 路徑都先查 `api/dtoParity.ts` 與實際 Go handler，確認單筆 response 是清單列的真正 superset；測試 mock 不得比凍結 wire 慷慨，否則 jsdom 會用 server 不可能回的欄位把壞路徑驗綠。`TaskDTO` 沒有 `dep_tasks` 時，不能把 `narrowToHeld` 順手接回 task；依賴 chip 必須繼續讀有該欄位的清單列。

## 成員名冊只有一份

正職與外包是同一個 `GET /api/members` 的列，全主控台共用 `hooks/sharedRoster.ts` 那一份，換頁不重讀、換登入才丟掉。不要在 hook 或元件裡直接呼叫 `api.listMembers`：同一個變更會因此多讀一次。`useMembers`、`useOutsourceWorkers`、`useWorkerCurrentTasks` 都只是它的投影；外包的欄位在 `Member.outsource`。

- 畫面用 `RosterInterest` 宣告自己顯示什麼（未讀、外包目前任務、用量）。沒人顯示的變更只記下，等會顯示它的畫面掛載才讀。宣告漏了就會停在舊資料：畫了未讀或任務就要宣告；`showsUnread: false` 只給不畫未讀的畫面。只在真的有外包要畫時才宣告任務：請示頁沒有外包開的卡時，`useWorkerCurrentTasks` 不宣告，任務事件不讀名冊。
- 任務欄位只在外包的列上，而外包進出名冊、綁到哪張任務（列上的 `taskId`）一定有 `member` 事件，串流也把它送在那張任務的任何事件之前。所以沒有還沒讀的 `member` 事件、上一次讀取也沒有失敗時，`task` 事件只在點名了名冊上某位外包綁的任務時才算名冊的變更，`task_manual`（點名的是類型）只要名冊上有外包就算（`sharedRoster.ts` 的 `onDeltas`）。`task` 事件沒點名任何任務（例如快到期提前量的變更）時照樣算。有還沒讀的 `member` 事件或上一次失敗時照樣算：手上的列可能還沒有那個綁定。只是有讀取在途中不算：那支答案若帶來新的綁定，綁定的 `member` 事件已經聽到或之後會到，會自己讓名冊再讀；把它算進去，詳細面板開著時每個 `task` 事件都會多讀一次名冊。
- 用量（context、壓縮次數、成本、帳號、上次模型呼叫成功）只跟著 `context` 與 `monitoring` 事件變，而每位成員整天都在送這兩種，所以只有 `AgentDetailPanel` 用 `useRosterUsage` 宣告。在面板以外的地方畫這些欄位，也要宣告。
- 名冊的列多一個欄位時，先查它的每個來源會發哪個主題，再歸到 `sharedRoster.ts` 的 `ASPECTS` 其中一類。來源不發任何事件的話，畫面會一直停在舊值。機器與帳號改名就不發事件，而外包的列帶著這兩個名稱：改名的分頁自己重讀名冊（`MonitorPage`）；別的分頁打開面板後，下一次遙測才換成新名稱，這之前 `WorkerDetailPanel` 用機器的 id 對名稱，不會誤報要換機器。
- `lib/freshRead.ts` 用送出順序判斷答案有沒有涵蓋某個變更：只有在聽到變更**之後**才送出的讀取才算。讀取途中又有變更，結束後再讀一次，途中有幾個都只補一次。讀取途中被擋下的 `ensure` 要的東西也記著、結束後補讀：結束時只看 `needs()`，它只列各畫面的 `live`，進入時才讀的 `onEnter`（例如任務頁的外包任務標題）不在裡面。同樣的原因，讀取失敗時，它要涵蓋而還沒有答案的東西也記著，下一次回到頁面時和 `needs()` 一起補讀；不在失敗當下重送，否則壞掉的伺服器會被一直重打。resync 不等飛行中的那支，它可能已隨斷線死掉。超過 `ANSWER_LIMIT_MS` 沒有回答的讀取不再擋住後面的：自動再送一次，還是沒回答才算失敗；遲到的答案仍會採用。這段時間從請求真的能送出時（`maySend`，經 `client` 的讀取用 `whenReadMaySend`）才開始算，等串流開啟或加密通道的時間不算。還不能送出的讀取（加密通道停在 `pending`）不設任何期限：畫面一直是載入中、不顯示錯誤，能送出時只送這一支。在這段時間加計時器，就會顯示只因通道慢才出現的錯誤，或多送一支。
- `member` 事件會成串來（tunnel 一斷，所有成員同時離線，幾秒內陸續回來），所以名冊與未讀總數對它保留間隔 `MEMBER_EVENT_SPACING_MS`：第一個立刻讀，間隔內的其餘合併成期滿時的一次。名冊的用量也套用同一個間隔。換頁、自己操作後的重讀與 resync 不等。別的主題不套用；這是事件讀取的上限頻率，不是 deltaSink 的跨 tick debounce。
- 不在名冊的人（已釋出的外包、離職的正職）由 `hooks/unlistedMembers.ts` 按 id 讀一次。人從清單消失時一定要再讀：手上那份還寫著他當時的任務。
- 直接改 mock 的名冊而不發 `member` 事件，畫面不會更新；換頁重讀已經不會替它補。

`App.request-budget.test.tsx` 以實際 HTTP 請求為單位寫下每個動作的請求；改動讀取方式時，期望值要手寫，不要從結果貼回去。

## 共享設定快照

所有 mount 都經 loadServerSettings，不可各自直接呼叫 settings API。共享層負責 single-flight、快取與 generation；同 tab 的 patch echo、登入變更與明確 refresh 要 invalidate。不要加 TTL。別的分頁或裝置存設定時 server 發 `settings` delta（payload null、只給 owner）；目前只有 i18n provider（顯示偏好）、useSuggestedRepliesChat（全成員的聊天室建議回覆）、useOwnerAvatar（owner 的個人頭像）與 useOutsourceWorkers（外包上限）接它、以 refreshServerSettings 重讀，其他讀設定的地方仍是掛載時那份，不要假定它們跨 tab 即時同步。

舊 GET 不得覆寫已採用的 patch。onboarding: null 是正常終態；running 在 activate 回應前要先持久化，輪詢直到 failed/success，讀取錯誤也要繼續輪詢。

## 成員與任務類型的建議回覆

`useChatSuggestedReplies`（`GET /api/chat/suggested-replies`，全體成員一份）與 `useTaskManualSuggestedReplies`（`GET /api/task-manual-suggested-replies`，每種任務類型一份）都只在 App 掛一次，各經自己的 provider 給整棵樹；兩者共用 `useKeyedSuggestedReplies` 的讀寫邏輯。聊天室（OfficePage）與請示卡回覆框（`ReplyComposer`，依 `card.from`）讀 `useChatSuggestedRepliesContext`，請示卡回覆框（依 `card.task?.typeKey`）、聊天室（`ChatArea`，依外包對象的 `taskTypeKey`）、任務卡訊息框（`TaskCard`，依 `task.typeKey`）與任務手冊頁讀 `useTaskManualSuggestedRepliesContext`，不要在頁面或卡片裡再掛一次 hook（會多一支讀取，且 ChatArea 畫面時不准碰 api）。沒有 provider 時等同「還沒讀到」：沒有句子、也沒有編輯入口。元件測試要句子時包 `src/test/suggestedReplies.tsx` 的 `WithSuggestedReplies`（兩份 provider 都包）；它也會訂閱事件，所以 mock `subscribeEvents` 抓「最後一個訂閱者」的測試不要包它。

## owner 的顯示名字

`t.user` 是**主題**給「人類」的預設稱謂（預設「CEO（你）」、仙俠主題「市長（你）」），**不是 owner 設的名字**。owner 真正的暱稱在 server（`/api/settings` 的 `owner_name`），由 `useOwnerName` 讀。凡是把 owner 當**參與者**畫出來的面（聊天區 `nameOf` 的 owner 分支、文件歷史的修改者列），一律讀 `useOwnerDisplayName(t.user)`，不可直接印 `t.user` —— 兩種畫法並存時，同一個人會在同一個畫面上有兩個名字（2026-08-22 owner 實機回報）。

`useOwnerDisplayName` 走 `OwnerNameProvider`（App 提供，值來自那唯一一次 `useOwnerName`），**不是各自再 mount 一次 hook**：`<ChatArea>` 在畫一條對話時不准碰 api client（`ChatArea.quote-no-fetch.test.tsx` 斷言呼叫數為 0），再掛一個 mount-fetch 會直接把它弄紅。沒有 provider 時退回 `fallback`，那也正是「還沒載入」與「載入失敗」的答案 —— 失敗絕不可以偽裝成一個名字。
