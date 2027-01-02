---
paths:
  - "src/**/*.css"
  - "src/styles/**"
  - "src/components/**"
  - "visual-guards/**"
---

# CSS / 版面陷阱

## 文字與邊界

自由文字與 markdown 的基底 `.doc-md` 要用 `overflow-wrap: anywhere`，讓長 URL、sha 與無空白 token 能收縮 min-content；修在 `.doc-md` 基底（`settings.css`），它是唯一來源，別逐 surface 貼。T-4974 曾逐處貼，結果同一個病從沒貼到的頁面復發，才收斂成 T-d451 的基底修法。下一個修這類 bug 的人若不知這個理由，會重走那條路。

`anywhere` 不是 `break-word`：兩者都會斷已經溢出的行，但只有 `anywhere` 會收縮 min-content；用 `break-word` 以為等價，容器仍不肯縮，會讓修理的人誤以為 bug 已消失。沒有 markdown 繼承的自由文字欄位要自己宣告；`.doc-md` 的 `pre` 與 `table` 是明確允許的橫向 scroll 子區，修整頁面 overflow 時不可把它們的 `overflow-x: auto` 拿掉。守衛要同時量頁面與實際 scroll container，並同時確認 `pre`/`table` 仍能滾。

重驗 mutant 時，整頁 overflow 那條若先炸，測試會中止，底下的 per-surface 斷言根本沒執行；要證明後者，先暫時放寬整頁斷言再跑 mutant，不能把「整體失敗」誤讀成「後面的斷言也驗過」。

固定高度、可收縮 flex item、CJK 標籤同時出現時，用 `white-space: nowrap` 保住單行；中文的 min-content 可能只有一個字，固定高就會被折行溢出，而同一段 CSS 對拉丁字的幾何不等價。不要用 `flex:none` 代替，也不要只看 computed property：要用真瀏覽器量 line box 與實際 overflow。角色誌的 Insight 卡（`.mp-lessons__head`）與 DocCard（`.doc-card__head`）的標題群（`.mp-lessons__title`／`.doc-card__file`）在任何寬度都是 `flex: 1 1 auto; min-width: 0`。≤720px 閱讀模式的 header `flex-wrap: nowrap; align-items: flex-start`：鉛筆＋版本紀錄兩顆 24px 圖示留在第一行，標題群在自己那一份寬度裡 `flex-wrap: wrap`；編輯模式（`--editing`）的 取消／完成編輯 在手機上放不進標題那一列，header 才換行，多出的列是預期形狀。陷阱：標題群只有 `min-width: 0` 而不 grow，或旁邊擺的是放不下的按鈕卻不讓 header 換行，就會把標題壓成零寬、一字一行，徽章與字數直接疊到按鈕上，而且沒有任何東西溢出卡片，只看 overflow 的守衛抓不到。CT `doc-head-icons` 在 320／390／1440 中英（320／390 另加每字加寬 0.5px）量收藏卡、檔案頁、傳承卡、DocCard、Insight、任務手冊 §3：兩顆圖示 24px、相鄰、在標題第一行、在卡內，標題群寬 ≥ header 的 40%（§3 的標題列還有編號與字數，不量這一項）且不壓到圖示。檔案頁的 `.shared-docs__head` 不換行、文字欄 `flex: 1 1 auto`：改回 `flex-wrap: wrap` 加固定 basis，三顆圖示在 320／390 會掉到整段文字下面。任務卡步驟的標題列（`.task-step__row`）是兩欄 grid：標題 `minmax(0, 1fr)`、右欄是時間膠囊，`align-items: start`。標題只在自己那一欄裡換行，膠囊永遠在標題第一行的右端、不會被擠到下一行；改回 flex wrap 會讓膠囊在窄寬掉到標題下面（CT `taskcard-sections` 在 320／375／390／1440 中英量）。時間軸圖示的垂直位置是算出來的（`--task-marker-y`：步驟框上緣到標題第一行中線，並行階段是它的標籤行）；改步驟的 padding、標題字級或行高要一起改它。

## CT 守衛的字型與期望值

CT 測試頁（`playwright/index.html`）不載正式站 `index.html` 從 Google Fonts 載入的 Schibsted Grotesk／Noto Sans TC，量到的是系統退路字型的寬度。守衛的判斷依賴文字寬度或斷行（折行位置、剛好塞滿一行、某個符號跟在最後一字後面）時，在該測試裡用 `loadProductionFonts` 載入正式字型（它從 `visual-guards/fonts/` 的副本供應、斷言已載入，呼叫它之後任何對 Google Fonts 的請求都讓測試失敗；畫到副本沒收的字時照該目錄 README 重抓），或把結論交給試用站以真站頁面掃描確認；本機 CT 全綠不代表真站不會發生。陷阱：Chrome 只在某個 unicode-range 子集的字被畫出來時才下載它，`font-display: swap` 換上前後量到的是兩種字型，所以 helper 在 mount 前就把 `fonts.css` 列的每個 face 載完，spec 量測前不必另等 `document.fonts.ready`。副本把同一子集的 400–700 合成一條規則，550 這類非 100 倍數的字重會走可變軸，和 Google（挑最近的一條規則）畫得不同；src 目前沒用到。Chrome 的 text-spacing-trim 會壓縮行尾的全形標點，這類斷行也只有正式字型量得到。

雲端 CI 畫出來的結果與本機不同：PR 在 Linux 上跑 CT，系統字型由 `visual-guards/fonts/install-on-linux.sh` 換成寬度接近 macOS 的；`main` 在 macOS 上跑，也不會與本機完全一樣。不要用截圖像素或寫死的量測寬度當期望值。線、陰影這類繪製結果讀 `getComputedStyle`；寬度類期望用相對比較（餘裕 ≥ N、A 不與 B 重疊）或直接以該尺寸掛載的獨立對照；只有 CSS 定死的值（框寬、0、固定欄寬）可以手寫。推上前在本機注入 `letter-spacing: 0.5px` 模擬字型變寬，確認守衛仍綠（本檔其他段落的「每字加寬 0.5px」就是這個）。CDP 的 `synthesizeScrollGesture` 在雲端不會捲動，不要當成守衛的前提。

## 輸入欄位 16px（iOS 聚焦放大）

iOS Safari 在字小於 16px 的 input／textarea／select 聚焦時會放大整頁，放大後頁面可以左右拖；owner 在聊天回覆請示卡、請示頁「稍後再看」的自訂數字都踩過。`styles/global.css` 有一條 `@media (hover: none)` 全域規則：欄位 `font-size: max(16px, 1em)`（1em 是繼承來的大小，大欄位不縮），選擇器刻意是 (0,1,1)：蓋過元件單一 class 的 `font: inherit`／小字，讓給兩個 class 以上、刻意指定字級的規則。新元件不用再各自補 16px；但若用兩個 class 以上把欄位設成小於 16px，就會繞過它。舊的逐元件 16px 規則（chat-search、chat-groups 等）仍在，沒有刪。守衛：`chat-reply-to`（回覆後聚焦的輸入框）與 `reply-desk`（稍後再看的數字與單位）在觸控 390 量聚焦欄位的字級 ≥16，桌面維持原字級。Chromium 不會模擬這個放大，量的是字級本身。

訊息框（`.chat__input`：聊天室、任務卡、傳承卡、請示卡）的提示字是 13px、一行、太長以「…」截斷（owner：字太大、太長截斷就好）；只縮 `::placeholder`，欄位本身的字級不動，否則觸控上會掉到 16px 以下、iOS 聚焦放大。textarea 的提示字省略號兩個引擎各取一處：Chromium 讀 textarea 自己的 `text-overflow`（所以 `:placeholder-shown` 要設），WebKit 讀 `::placeholder` 的；只設 `::placeholder` 那份，Chromium 會硬切、沒有「…」。守衛 `composer-placeholder` 在 320／390（觸控）／1440 中英用長名字量畫出來的提示字只佔一行、字級 13，觸控欄位字級 ≥16。

## 同一行的圖示與文字置中

按鈕與欄位的行高繼承頁面（`global.css`），不要設回 `normal`，也不要用沒寫行高的 `font` 簡寫：`normal` 的行框跟著字型走，中文的退路字型上下不對稱，字會比旁邊的圖示低約 1px。`lint:tokens` 會擋。單行輸入框的高度用 `min-height`，不用 `height`：設了 `height`，兩個引擎都不理行高，中文一樣低 1px 以上。`lint:tokens` 會擋寫在 `<input>` 上的 class；class 由 prop 傳入、寫在 `style`、或選擇器沒有寫到欄位自己的 class（`.box input`）時它看不到。原生選單（`select`）相反，要寫 `height`：Safari 自己畫的選單不理 `min-height`，會縮成 23px。Safari 的中文提示字在這兩種寫法下都低約 1.3px，改 `::placeholder` 的行高沒有作用。

圖示與文字用 `align-items: center` 對齊，不要用 `margin-top`、`vertical-align` 或 `transform` 補幾 px：補的量只在一種字級、一種引擎上剛好。包著圖示的 `<span>` 要是 flex，行內元素會讓圖示站在基線上、偏高。文字會換行、圖示要對第一行時，讓第一行與圖示的框一樣高（`.lore-dir-card__name` 用上下 padding 補到 28px），不要把圖示往下推。

守衛 `icon-label-centring` 用正式字型在 Chromium 與 WebKit 量畫出來的像素；新的排法加一列進去。框的座標看不出瀏覽器畫的時候取整，不要只比 `getBoundingClientRect`。

## 浮層與 CSS ownership

絕對定位浮層不可用以視窗左緣為座標的 vw 夾寬度。讓父容器提供 `left:0; right:0; width:auto`，再以 max-width 收上限；量浮層自己與中間 scroll container，不要只量被壓回視窗寬的 flex parent。`documentElement` 沒橫溢出不代表沒 bug，祖先的 `overflow-y:auto` 可能把溢出吸進自己的 scroll container；CT 也要重現真實祖先鏈，裸掛會多出餘裕而假綠。

使用某個 block class 的元件要自己 import 該 block 的 stylesheet；不可依賴 transitive import。最後一個間接 importer 消失時，仍使用同一 class 的另一個 dialog 會一起變成原生樣式；styleOwnership test 是必要護欄，因為 jsdom 與 tsc 都看不出 class 字串和 stylesheet 的關係。

## 篩選欄位的 pill 樣式今天有兩份逐格相同的拷貝（T-93）

`.id-filter`（`idFilter.css`）與 `.tasks__filter`（`tasks.css`）逐屬性相同。這是刻意的取捨——元件自己帶著外觀，才不會依賴宿主頁的 stylesheet（同一節「用了哪份 CSS 的 class，就要自己 import 那份 CSS」）——但代價是**改其中一份不會有任何東西提醒你另一份還是舊的**。

⇒ 動這幾格的 padding／radius／border／字級時，兩份一起看；只改一份就會讓兩頁的篩選欄位在同一個畫面上長得不一樣，而測試與 lint 都不會叫。

清除鈕只有一份：`filter-panel.css` 的 `.filter-panel__clear`，長在篩選面板的底部。

請示頁的時間膠囊 `.reply-card__waited-pill`（`replies.css`）沒有拷貝：任務卡清單的步驟時間（空檔與工作兩顆）與任務已歷時直接用同一個 class；空檔那顆多一個詞，寬度由 `.task-step__time--waited` 放開。改它的寬度、高度或字級，請示頁與任務卡一起變，兩邊的守衛（`reply-desk`、`taskcard-sections`）都要跑。

## 卡片的 label/value 列

欄位跟卡片標題靠字級、顏色與間距分開（owner `c-bebcc9ee0f2a`，看過分隔線與淡底面板後選這個）：`.card-meta` 上方 10px、12px 字、`--color-text-muted`，label 與值 chip 也是 12px muted；不加框、不加線。到期日的快到期／逾期顏色是兩個 class 的規則（見 tasks-and-outsource.md），照舊勝過 muted。

任務卡、請示卡（請示頁、聊天室、任務步驟裡；相關任務、處理時間）、金鑰卡、收藏卡、傳承卡的 label/value 列都是 `card-meta.css` 的 `.card-meta`／`.card-meta__label`／`.card-meta__row`，各元件自己 import（styleOwnership 有登記）。曾經請示卡的列比任務卡的低、顏色不同、欄距不同：那是 `replies.css` 自己抄了一份（baseline、10px 欄距、沒有 opacity）。不要在各頁的 stylesheet 再寫一份格線或 label 樣式；值的樣式（chip、時間）才放在各頁。label 欄寬是那張卡自己最長的 label（owner `c-bdab6c478b65`）：`grid-template-columns: max-content minmax(0, 1fr)`，所以每張卡最長的 label 離值正好一個欄距（12px），較短的 label 只差它比最長的短的那一截；值在同一張卡內對齊，不同種卡之間不對齊。一張卡的所有列必須在同一個 `.card-meta` 格線上：要成組或要當定位基準的列是 `grid-template-columns: subgrid` 的子元素（任務卡的到期日列 `task-card__due-row`、展開才有的產物／建立者 `task-card__more`、產物列 `task-card__artifacts-row`），不要再包一個 `.card-meta`，否則那幾列自己一欄、label 跟其他列對不齊。要跟列一樣寬的東西（手機的到期日 popover）以 subgrid 列為定位基準，不要用 label 欄寬去算寬度。label 一律一行（`white-space: nowrap`），較長的 label（主題的用詞）只會撐寬自己那張卡的欄。label 仍要短：同一張卡裡一個長 label 會讓那張卡的短 label 離值很遠（owner：「離好遠」，所以英文是 Previous／Key／Accessed／Retired）。標記完成那列（`task-card__forced-done`）是 flex 列，不在這個欄上。不要加回各卡共用的最小欄寬，也不要在 JS 量寬。請示卡「相關任務」的值有期限時是兩行（期限一律在第二行），所以那一列不是垂直置中：label 與值都貼列頂，兩邊各有一個零寬、跟優先序 chip 同字級同上下內距的撐高元素（`::before`），第一行因此有沒有優先序都一樣高、label 置中在第一行上（換任何字型都成立，不要改成量出來的 padding-top）。CT `card-meta-rows` 在 320／390／1440 中英（各加每字 0.5px）量五種卡（任務卡畫出到期日、手冊、產物、建立者、前任、識別鍵每一列）：每張卡只有一個 `.card-meta`；label 顏色、透明度、字級跟任務卡相同、一行、在列的左緣；同一張卡的值在同一個 x，等於最長 label 的寬加欄距（±1px）；每列 label 欄右緣加欄距就是值的左緣；label 到值的距離不超過欄距加它比最長 label 短的那一截；一行的值跟 label 垂直置中（貼列頂的 label 置中在值的第一個 box 上）。沒有值的列寫 `t.common.emptyValue`（「-」，跟時間同一個樣式，不斜體、不灰）：金鑰卡沒讀過的最後存取、舊任務沒有建立者、沒有撰寫人的傳承、標記完成沒填的理由（owner：沒有值就顯示「-」）。任務卡的負責人與請示卡的開卡人不在這些列裡，是第一行下方的 `PersonBlock`（見〈卡片共用的樣子〉）。任務卡的到期日另有規則：可編輯時寫「未設定」可點、不可編輯時整列不畫；負責人寫「未指派」；傳承的失效理由沒有就不畫那一列——這三處不是「-」。

## 卡片上重複的樣子只有一份

owner `c-c6bd1f555f89`：五種卡片（任務、請示、金鑰、收藏、傳承）重複出現的樣子要抽成共用的一份，免得改一處漏一處。現在共用的：label/value 列與值 chip（`card-meta.css`）、人名 chip（`MemberChip.tsx`）、第一行下方的人（`PersonBlock.tsx`＋`person-block.css`：任務卡負責人與請示卡開卡人，34px 頭像可點開聊天室、粗體名字、灰字職責或外包任務，沒有尾端控制：任務卡的轉派鈕在第一行右端；CT `card-meta-rows` 量它在卡內、頭像 34px、名字一行、字的樣子跟任務卡同一份）、複製編號 chip（`IdChips.tsx` 的 `CopyIdChip`＋`id-chip.css`；跳轉編號是 `TaskIdChip`，兩者的「#」都由 `idChipText` 加）、時間（`lib/dateFormat.ts` 的 `formatAbsolute`、到期用 `lib/dueDate.ts` 的 `formatDue`）、沒有值的「-」（`t.common.emptyValue`）、整張卡是開關（`lib/cardToggle.ts`）、頁面工具列（`PageToolbar.tsx`）、第一行的狀態圖示與圖示鈕（`card-head.css` 的 `.card-head__status-icon`／`.card-head__icon-btn`，任務卡的大小；各頁只留狀態顏色；任務卡與傳承的狀態圖示是 `InstantHint` 的按鈕（`onActivate` 開選單，選單開著時 `hint` 傳空字串），hover 立刻顯示狀態名；刪除鈕是同一顆加 `--danger`，沒有外框，任務產物列的移除也是）、文件的鉛筆＋版本紀錄（`DocHeadIcons.tsx`：`EditIconButton`、`HistoryIconButton`（lucide file-clock，`icons.tsx` 的 `FileClockIcon`）、成對的 `EditHistoryIcons`＝`.card-head__icons`）。`lore.css` 檔頭列出的其餘幾樣還是拷貝。新卡片或改這些樣子時，先找共用的那一份；CT `card-meta-rows` 量五種卡的列，並以任務卡為基準量另外四種卡的編號 chip。

## 頁面工具列與筆數那一行

收藏與金鑰頁卡片清單上面那一列是 `PageToolbar.tsx`＋`page-toolbar.css`：左邊筆數（`msg.sharedDocListedCount`／`msg.secretListedCount`，樣子跟傳承頁的 `.filter-panel__summary` 一樣），右邊「＋ 新增」（`page-toolbar__btn`），右緣跟卡片右緣對齊（owner `c-0bd2716c5a31`、`c-ad3914549d2e`）。傳承頁那一列是 `FilterPanel` 的 `summary`（右邊是篩選漏斗），不是這個元件；任務頁與請示頁是 `list-head.css`（單選 chip＋漏斗＋顯示方式一列，筆數在下一行）。

筆數屬於下面的結果，不屬於上面的工具列（owner：「寧願貼比較下面 因為這數字是跟下面結果的」，所有頁面）：五頁的筆數離第一筆結果都是 8px。任務頁與請示頁筆數在工具列下一行，離工具列 20px（`.list-head` 的 row-gap）；收藏、金鑰、傳承的筆數跟按鈕／漏斗同一列，貼在那一列的下緣（`align-items: flex-end`／`align-self: flex-end`），那一列離清單 8px。五頁的筆數都是 12.5px、行高 1.4。8px 是宿主頁自己收的：頁面欄的 gap 不變（卡片之間、錯誤訊息還要用），工具列用負的 `margin-bottom` 把它收到 8px（`.tasks > .list-head` −14、`.replies__head` −6、`.shared-docs > .page-toolbar` −6、`.secrets > .page-toolbar` −10、`.lore > .filter-panel` −14）；改頁面 gap 要一起改這個數。`FilterPanel` 自己仍不加外距（`filter-panel.css` 檔頭）。筆數還不知道時那一行照樣保留高度。守衛：`shared-docs-list-narrow` 與 `secret-note-clamp` 在 320／390／1440 中英量筆數一行、在左緣、在新增那一行的範圍內、貼在列的下緣、離第一張卡比離列的上緣近，新增在卡片右緣；`replies-filter-panel`（請示頁、任務頁、傳承段落頁）與 `lore-row-head-narrow`（傳承目錄與段落頁）量筆數離清單比離工具列近。

## lazy fetch

lazy prompt 的 fetch function 若由 wrapper inline 建立，不得直接放進 effect deps。用 ref 保存讀取函式，deps 只放真正的 cache key；in-flight 與 loaded key 分開，只有文字成功到手才蓋 loaded key。重繪不能取消仍有效的讀取，失敗要落 error state 並提供 retry。測試要在讀取途中用新 element 觸發 rerender、覆蓋成功、失敗重試與收合再展開。

## column flex 的 `align-items: flex-start` 會讓子元素被自己最寬的內容綁架(T-4aa0)

`flex-direction: column` 下,`align-items` 決定子元素的寬度；`flex-start` 讓它採
fit-content,下限是 min-content。子孫只要有不肯縮的 `<pre>` 或寬表格,子元素就會撐破
父容器的寬度限制。任務卡在真實祖先鏈量到 +148 @390；拿掉該宣告後 `<pre>` 回到
自己的內部捲動。

- 數字要註明真實祖先鏈：裸掛同一 bug 只有 +104，補上 `.app__main` 的 22px padding
  才是 +148；裸掛量測會低估真畫面。
- `min-width: 0` 治的是 flex item 的自動最小尺寸，不是這裡的 cross size；實測整條
  祖先鏈都無效。
- 不要從視覺上最明顯的區塊猜兇手；逐一隱藏子元素，看哪個消失才讓溢出消失，才是因果
  判定。按鈕移除後遺留的 `flex-start` 也可能成為同一顆地雷。

## 用了哪份 CSS 的 class,就要自己 import 那份 CSS(T-7526)
使用某個 block class 的元件要自己 import 該 block 的 stylesheet；不可依賴 transitive import。
styleOwnership test 防止最後一個間接 importer 消失後 dialog 變成原生樣式；jsdom 與 tsc
都看不出 class 字串和 stylesheet 的關係。

正職與外包詳情面板共用 `.mp-identity__actions` 的 column 外殼與 row buttons；更改在前、停止在後，沒在跑時只顯示喚醒。改 row/column 時手機 media query 要按新形狀重新驗跨距與均分，不能只驗「元素仍存在」；REST 仍是 `/restart`，退場的是 UI 用語，不是凍結 wire。

喚醒先開與更改相同的設定 dialog，預設保留原執行環境、模型、思考強度與已釘機器；落地順序是 model，再一支 activate，機器由那支 activate 的 machine_id 帶著（外包只在選到不同機器時帶）。喚醒不要先 relocate：已停好的外包會把 relocate 當成「停止後的重啟」當場派出 START，接著的 activate 再殺一次、再派一次。睡著的已釘機器照原樣帶，不能 fallback 到第一台線上機器；只有沒有固定機器時才預設第一台線上機器。

兩邊都沒有「只儲存，不喚醒」（owner `rc-baa00a00dbc9`）。released worker 的身分文字與入口共用，依 worker.status 判定；released 不畫生命週期卡或 dead action，offline 對照仍要保留。

## hover 提示

owner 裁定：hover 提示一律立刻顯示、樣子一致。

- 元素的提示寫 `data-hint`，不寫原生 `title`（瀏覽器約等一秒才顯示）。`lint:native-title` 會擋；iframe 例外，它的 `title` 是名稱。
- `HintLayer`（`main.tsx`，全站一份）顯示 `data-hint`：滑鼠移上去與鍵盤聚焦就顯示，觸控不顯示，disabled 的按鈕也顯示。
- 提示跟元素畫面上的字相同、而且沒有被截斷時不顯示，改顯示外層元素的提示（沒有就不顯示）。呼叫端不必自己判斷。
- `data-hint` 對螢幕閱讀器是看不到的。提示說了畫面文字與 `aria-label` 都沒說的事時，另外寫同一句 `aria-description`；不要寫成 `aria-label`，它會蓋掉元素自己的文字。
- 手機也要讀得到的說明用 `TitleWithInfo`（ⓘ）／`InstantHint`（點一下釘住）。兩種提示共用 `HintBubble` 的外觀、定位與「同時只有一個」。
- 元件測試與 CT 不經過 `main.tsx`，要看提示就自己掛 `HintLayer`。

## 說明收進 ⓘ

設定列的說明一律放進 ⓘ，包括後果與警告（會刪除、要重新安裝、會被停下、會被別人看到）；設定列的標題底下不放說明文字。留在畫面上的只有四種：錯誤、空狀態、目前狀態（可編輯、開著／關著）、正在進行的步驟該怎麼做（掃 QR code、輸入驗證碼）。危險操作靠它自己的確認對話框把後果講清楚，不靠列上的字。狀態用標籤或狀態那一句（例如全域情境列的「可編輯」用 `.set-badge`），不要跟著說明一起收進 ⓘ。

ⓘ 只放讀者需要知道、又沒辦法從標題或控制項自己推出來的說明。只是把標題或控制項重講一遍的說明，**刪掉文字**，不留 ⓘ，也不留灰字：

- 要加 ⓘ：單位或語意不明（「Codex 第一次通知」的數字是第幾次自動整理對話，不是百分比）、範圍或生效時機（「機器登入有效期」已發出的憑證維持原到期時間、「動畫」只影響這台裝置）、後果（「備份保留份數」超過的會永久刪除）、標題看不出它是什麼（「系統互動」是每位成員開機都會讀的系統說明）。
- 不加，刪掉：說明只是換句話重講標題（「任務結案」→「任務結案時給 agent 的收尾指示」）、子頁或控制項已經看得到（「帳號安全」→「修改密碼、兩步驟驗證、通行密鑰」，點進去就是這三列）、選項自己說得清楚（「外包上限設定」→「設為無限則不限制」，旁邊就是「無限」）。

一列一個 ⓘ、一個泡泡：說明與後果寫成同一段（一兩句），中英文各自照自然的語序排，不要把後果另外拆一個 key 掛在標題下面。寫給一般站長看：這個設定對他代表什麼、會發生什麼事，用白話；不寫內部機制與術語（token、憑證換新、warden、前任回收、DB、API、cache、記憶壓縮）或欄位、函式名稱。

說明放在標題後的 ⓘ，一律用 `TitleWithInfo` 畫標題與 ⓘ；沒有說明的列不傳 hint，`SetEntryText`、`RowText` 就不畫 ⓘ，列按鈕也不帶 `aria-describedby`。

- ⓘ 是 InstantHint 的 span（`role="img"`、名稱「關於 標題」），不是 button：可以放進列按鈕或 `<label>` 裡，點擊不冒泡、在 label 裡不會聚焦欄位，Esc 走 `useEscapeLayer`，所以對話框裡的 Esc 只收提示。
- 放進列按鈕時，按鈕用 `aria-labelledby` 指向標題（與狀態標籤），否則列的讀名會變成「標題 關於 標題」；並傳 `descriptionId`、按鈕用 `aria-describedby` 指向它：按鈕裡不能有可聚焦元素（與 presence-and-badges.md 的圓點同一條），所以列裡的 ⓘ 不進 Tab 順序、`aria-hidden`，說明改成按鈕的 description（隱藏的 span），滑鼠 hover 與手機點一下照舊。代價是看得見畫面的鍵盤使用者 focus 列時看不到泡泡。放進 `<h2>` 時同理給標題自己的名字。`<label>` 裡的 ⓘ 要求欄位自己帶 `aria-label`。
- ⓘ 不單獨換行，靠的是標題文字尾端留 18px、ⓘ 用負的 `margin-left` 畫進那塊空間，自己不佔寬度，瀏覽器就沒有理由把它移到下一行；只有連「最後一個字＋ⓘ」都放不下的盒子才會掉下去。兩個數字要一起改。守衛在 `visual-guards/info-hint.ct.spec.tsx`（含逐寬度掃描），jsdom 看不出來。
- ⓘ 的高度只在 `info-hint.css` 決定，對齊標題大寫字母的正中央；各頁不要另外調它的 `vertical-align`、`margin` 或 `transform`，也不要把 ⓘ 拆出來跟標題並排在 flex 裡置中（那是對齊行框，不是對齊字）。`InfoHint` 與它的圖示因此不匯出，其他樣式檔的選擇器寫到 `info-hint` 時 `lint:tokens` 會擋。守衛同樣在 `info-hint.ct.spec.tsx`，Chromium 與 WebKit 都量。

## 文件的編輯與版本紀錄入口

owner `rc-fa64f94a725d`：每個有版本紀錄的地方都一樣——第一行（卡片或列的標題列）鉛筆之後緊接 file-clock 版本紀錄圖示，兩顆都是 `DocHeadIcons.tsx`，不必進編輯模式就能開；編輯入口一律是鉛筆圖示，不是文字鈕。用在：收藏卡（鉛筆、版本紀錄、上傳、刪除；「最後更新」是純文字）、檔案頁（編輯內容、版本紀錄、上傳新版本三顆圖示，標題旁的改名小鉛筆另外留著）、傳承卡（鉛筆、版本紀錄、收合箭頭）、DocCard、Insight、任務手冊 §3（§1、§2、負責成員只有鉛筆）、任務產物列（版本 ≥2 才有版本紀錄圖示）。開發者模式鎖住的文件在關著時沒有兩顆圖示；文件還沒讀到（讀取中或讀取失敗）時沒有版本紀錄圖示，鉛筆停用——讀不到的文件不能從這裡還原或回到預設內容（owner 裁定，開機文件也一樣）。兩顆圖示的讀名是「<動作> <文件>」（`subject`：卡片標題、「#編號 標題」、檔名），`data-hint` 只寫動作；一排卡片不能讀成一排同名按鈕。編輯中的 取消／完成編輯（儲存）仍是文字鈕。

未存的草稿與還原：DocCard／Insight／任務手冊的段落在編輯中把兩顆圖示換成 取消／完成編輯，版本紀錄開不了；收藏與傳承的編輯是視窗，蓋住卡上的圖示；檔案頁的編輯在頁面裡，編輯中版本紀錄與上傳新版本停用。所以還原或新版本不會在之後被存下的舊草稿蓋回去。不要把版本紀錄放回編輯列。

傳承的編輯是視窗（`LoreEditWindow`，`PreviewShell`，跟收藏的 `SharedDocEditOverlay` 同一個外框與按鈕位置），不是把卡片展開成 inline 編輯器；儲存後回到卡片。編輯視窗與版本紀錄視窗都畫在卡片的兄弟位置，不是 `<article>` 的子元素：卡片是 `role="button"`，按鈕裡不能套對話框（版本紀錄視窗沒有 portal，放進卡片就真的在按鈕的 DOM 裡；LorePage 測試量它不在 `role="button"` 之內）。視窗裡的點擊不會收合卡片，靠的是 `PreviewShell` 與版本紀錄面板自己的 `stopPropagation`，不是這個位置。

