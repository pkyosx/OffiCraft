---
paths:
  - "src/i18n/**"
  - "src/paint/**"
  - "paint-guards/**"
  - "scripts/**"
  - "src/lib/theme*"
  - "src/lib/paint*"
  - "src/lib/seasonal*"
  - "seasonal-test-alias.ts"
  - "src/lib/imageCap*"
  - "src/lib/stillCanvas*"
  - "src/lib/askPageTheme*"
  - "src/lib/pastelLook*"
  - "src/components/ThemeSettings*"
  - "src/components/theme-settings.css"
  - "src/components/FirstRunPage*"
  - "src/components/LoginPage*"
  - "src/components/ChannelJoinFlow*"
  - "src/components/ProfileDropdown*"
  - "src/AuthGate.tsx"
  - "src/api/auth.ts"
  - "src/styles/**"
---

# 首設與設定、i18n、主題包、用詞、應景主題與 pre-paint

## 首設與伺服器設定

real mode 的 AuthGate：有 token 直接進 App；無 token 先打一次公開 auth/status，未設密碼進 FirstRunPage，已設密碼進 LoginPage。auth/status 帶站台的 `display_language`：zh／en 就採用並寫進語言快取（跟登入 reconcile 一樣，站台的值蓋過快取），""（沒選過）保留快取，沒有快取就是預設的英文。強制模式下還沒加入加密通道的瀏覽器到不了登入牆，由加入頁（`ChannelJoinFlow`）從同一個 auth/status 照同樣規則採用；加入就是登入，所以加入頁看起來就是登入牆（owner 裁定：使用者不需要知道加入這件事）：表單、按鈕字樣與錯誤的呈現都是 `LoginPage.tsx` 的 `SignInForm`／`SignInCard`／`PasskeySignInButton` 同一份，登入牆有對應的錯誤就用登入牆那一句（`t.login.*`），不要在加入頁另加標題或說明加密通道的文字；加入成功後重新載入，帶著加入時拿到的 token 直接進 App，不再經過登入牆。登出（`resetPreferences`）不動語言。FirstRunPage 先出一張雙語的語言選擇卡（標題與兩個選項不隨語系變），選了就切換畫面語言，再顯示啟用碼與密碼；表單下方可回到語言選擇。啟用碼可由 query 預填（換語言也保留），activate（連同所選語言）成功後直接保存新 token，並以 history.replaceState 移除網址中的 code。網址帶 `?login=`（host 上 `ocserverd login-link` 印的一次性登入連結）時，掛載當下就移除它，並在 "checking" 兌換——已有 token 也照樣兌換（手機上殘留的舊 token 不可默默吞掉有效連結）：成功換上新 token 進 App；失敗時原本有 token 就保留它進 App、不顯示提示，沒有 token 才回登入牆並顯示失效提示（429 顯示節流訊息）。兌換一次頁面載入只送一次——碼是一次性的，StrictMode 重跑 effect 再送一次會把好連結變成拒絕。遠端 http 頁面不會走到兌換（見 pre-paint）。mock mode 不走這面牆。不能用加密通道的瀏覽器不能登入（owner 裁定，不論是否強制加密）：判斷只有 `browserChannel.ts` 的 `channelSignInBlock` 一份，登入牆、首次啟用頁、加入頁與 guard 的已登入檢查都呼叫它；"checking" 先讀 auth/status 再判斷，擋下時頁面只有那一句、沒有表單，也不兌換 `?login=`；已登入的由 guard 在畫面掛上前清掉 token。站台沒有通道（`password_join_disabled`）時不擋；加入過程的其他失敗不算。探測金鑰時只有瀏覽器拒收金鑰（DataCloneError）、讀回的金鑰不見或簽不出來才算存不了；其他儲存錯誤重試一次仍失敗、或超過 `CHANNEL_ABILITY_CHECK_TIMEOUT_MS` 沒結果，都當作無法判斷而不擋（登入牆要等探測完才出現）。

設定 › 主題沒有分頁，是上下兩張帶標題列的卡（`.doc-card__head` 的外框）：「外觀」（標題列右邊是恢復預設，先確認）與「主題庫」（右邊是匯入、新增；列表不畫縮圖，免得為了縮圖下載主題包）。外觀這張卡就是 `ThemeAppearancePanel`（選主題、時間表、動畫、應景主題開關、恢復預設），兩個宿主：設定頁直接展開它（owner：「直接展開好了，不用再另外跳」），沒存的列由 ThemeSettings 持有、進出匯入／編輯畫面仍在，離開頁面才丟；ProfileDropdown 的 preferences（「主題」標籤下）放一整列可點的 `ThemeEntryRow`（畫面上那套的縮圖、名稱、名稱下一行的小標——時間表那一格「依時段」、應景主題蓋過時「應景」——與箭頭），點了開「主題設定」對話框（`ThemeAppearanceDialog`，裡面就是這張卡，標題列只留恢復預設，不重複「外觀」）。preferences 另有語言與版面。主題庫的列不能點選套用（owner 2026-11-05）。對話框 portal 到 body；從 preferences 開時選單同時收起（不然它疊在對話框上），對話框由 ProfileDropdown 在收起狀態下繼續 render，關閉時焦點回到頭像按鈕。settings 經 getServerSettings/patchServerSettings 即時生效，載入失敗就不渲染設定區，不捏預設。settings 只帶「現在選哪一套主題」（display_theme）、是否顯示應景主題（display_seasonal_theme）與依時間切換的時間表（display_theme_schedule），主題本身不在其中——見「主題編輯與清單」。密碼 set/change 不走會把 401 轉成登出的 typed client，而走 credentialPost；成功後換上 server 新 token。

跨分頁、跨裝置：別處存了設定（`settings` delta，也包含重新連線與回到前景時的 resync），i18n provider 用 refreshServerSettings 重讀 settings 與主題清單並套用，跟登入 reconcile 同一條路。本分頁自己的設定或主題寫入還沒落地時，重疊的讀取不採用（可能是寫入前的值），全部寫完再讀一次。新增、刪除主題不推送（owner 裁定），「外觀」那張卡（兩個宿主）每次掛上時重讀主題清單。時間表的列只有在沒被改過時才跟著別處的更新換；改過、還沒存的列留著，自己按存檔則採用 server 存下的結果。

## i18n

English labels and headings in Settings use sentence case: capitalize the first word and preserve proper nouns and acronyms. Examples: `Security settings`, `Boot`, `User language`.

Locale 是 zh/en 封閉聯集；xian 是主題，不是語系。出貨的預設語言是英文（`i18n/defaultLanguage.ts`）；vitest（`src/test/setup.ts` 的 vi.mock）與 Playwright CT（`default-language-test-alias.ts`）都把它換成中文，因為大多數測試比對中文字。測預設本身的測試要拿回真的模組（`i18n/index.test.tsx` 的 `importWithShippedDefaultLanguage`）。mobile 的 720 斷點由 useIsMobile.ts 與 CSS media query 各自使用，改動時要兩側同改。

可帶參數的文案要拆成可覆寫的靜態葉子，由 i18n/compose.ts 組裝；不可在 dictionary 直接放 interpolation function。句中參數用 lead/tail，只有空格差異用 sp；狀態映射也用靜態可覆寫葉子。compose 測試要釘住 zh/en 的逐字輸出。

給一般使用者看的畫面文字與錯誤訊息，只寫使用者正常使用時會遇到的事：不出現試用站、規格名稱、函式名稱、內部錯誤碼這類開發或維運才碰到的概念（那些放給開發者的文件）。同一段說明只放一處，選單列已經說清楚的，點進去的畫面不再重複；罕見情況的說明（例如用 127.0.0.1 開啟時）只在那個情況真的發生時才顯示。設定列的說明另見 css-layout-traps.md〈說明收進 ⓘ〉。

⚠️ **這條規則今天沒有被遵守，也沒有任何東西在執行它 —— 這是一筆已知欠款，不是現況的描述**（Kyle 2026-09-06 裁定，T-93 第二輪）。實量：本包之前 `locales/{zh,en}.ts` **各有 22 個** dictionary interpolation function（`origin/main` 與當時 HEAD 同數；量法 `grep -cE '^\s+[A-Za-z_][A-Za-z0-9_]*:\s*\(.*=>'`），本包再加 8，成為各 30。**唯一在乎這件事的機制 `scripts/gen-message-keys.mjs` 只是把 function leaf 排除在白名單外，它不會叫**，所以違反這一句從來不會有任何東西變紅。

代價是具體的：**那 30 個葉子的文字，主題包永遠改不動**。這正是這一句存在的理由，也就是說那個能力今天在 30 個地方是壞的。

⇒ **不要把這一句改成「描述現況」**——那等於把一個已知缺陷升級成設計。也**不要要求下一張碰到它的票當第一個還債的人**：在一張跟 i18n 無關的票裡搬 30 個葉子（外加補 `compose.test.ts` 的 EXPECTED 列），是拿那張票去付別人的欠款。**新的帶參數文案照現況寫沒有錯，直到有人專門開一張票把 30 個一起搬完為止；那張票還沒有被開。**

themeIdentity 子樹是主題自己的身分名稱，產生 message key 時整支跳過；nav.office 仍可覆寫。匯入 wording 遇到未知 code 要丟棄並在 UI 顯示一次 warning，不可把整包判錯，也不可靜默吞掉；真正非法的 token、保留 id 或注入仍拒絕。既存主題包套用時只改既有 string leaf，不因白名單變小而清洗。

## 主題編輯與清單

主題有自己的資源，不搭 settings：清單 `GET /api/themes` **只回 id 與 name**，完整 bundle 一次一套（`GET /api/themes/{id}`），寫入與刪除也是一次一套。理由是量：bundle 內嵌圖片，整組回傳是幾百 KB 到 MB 級，那正是拆家要消滅的東西。

⚠️ **清單列不是 bundle**。需要 colors／wording／avatars／navIcons／backgrounds 的地方一律去取那一套；`ThemeListItem` 與 `ThemeBundle` 是兩個型別，**不要為了少一個型別而合併成「欄位都 optional」的一個**——那會把編譯期錯誤換成一個安靜的空主題。走捷徑用手上已有的 bundle 前，必須先確認它的 id 就是要的那個 id。

wording 值逐字保存，只對「是否為空」做 trim 判斷；句子片段的邊界空白不可被編輯器吃掉。

用詞清單必須一次 render 全部列，不做 virtualization、overscan 或只渲染 N 列的上限。這保留鍵盤 Tab/讀屏順序、瀏覽器 Cmd+F、整頁複製與列印。清單本身仍是固定高度 scroll box；aria-setsize/posinset 依目前搜尋結果更新。大清單測試要縮小 query scope，不要改用 id 查詢而失去 label 綁定的驗證。

匯出主題時跳過仍是裸 alias 的 token，避免把內建跟隨值烘成固定值；alias 名單由 theme token generator 推導，不手抄。主題包本來就可以只填部分 token（沒填的吃 office `:root` 的值，那是深色值）；新增一個「主題可以不填」的 token 時，在 `themes/office.theme.json` 把它寫成純 `var(--既有 token)` alias（例如 `--color-step-*` 跟隨各狀態原本借用的 token），沒填的主題包就跟著自己的那個 token 走，不會吃到 office 的深色實值。

## 內建主題的來源

theme.css 內建主題（office、office-light）的顏色以 repo 根目錄 `themes/<id>.theme.json` 為唯一來源；`theme.css` 各內建區塊裡的 `--color-*` 宣告是 `scripts/gen-builtin-themes.mjs` 產生的，只改值、補缺、刪多餘，註解與非顏色的行（canvas、radius、font、color-scheme）照手寫保留。改顏色就改 JSON 再跑 `npm run gen:builtin-themes`、`npm run gen:tokens`；直接改 theme.css 的值會被 drift-builtin-themes 擋下。theme.css 仍是 token 白名單與各 lint 讀的那份文字，所以白名單照舊從它產生。office 以外的內建主題不可用 `var()`（gen-theme-tokens 會把它收成假的 alias），產生器會拒絕。這兩套的主題檔不會被 seasonal 的 glob 打包出貨。

新增或移除內建主題的顏色 token 時，`scripts/gen-builtin-themes.test.ts` 寫死了兩套各有幾個 token；它以子程序跑產生器、再讀 theme.css 與主題檔，不 import theme.css 或 token 清單（themeTokenMeta），拿改動的模組名去搜找不到它，只跑改動會載入的測試時看不到它紅。改完跑 `grep -rlE "theme\.css|themeTokenMeta|themes/|check-token-roles|themeTokens" scripts src --include='*.test.*'`（在 frontend/ 下）找到的每一支，數量變了就同步更新那支的期望值。

有幾支 CT 版面守衛直接 import `themes/*.theme.json`，拿主題用字當期望值或長字串壓力案例，所以只改主題 JSON 的用字時 vitest 與 tsc 全綠、雲端 CT 才紅。改 `themes/` 的用字前，在 frontend/ 下先 `grep -rln "themes/.*theme.json" visual-guards`，把找到的守衛用 `npx playwright test -c playwright-ct.config.ts <檔案>` 在本機跑過；找到的是 `visual-guards/stories/` 底下的 story 時，playwright 跑不了它，要跑 import 那支 story 的 `*.ct.spec.tsx`；守衛若拿主題用字當長字串壓力案例，改成在 story 裡另外疊上長標籤，不要讓守衛失去原本量的情況。

打包內建主題（`BUNDLED_BUILTIN_THEMES`：辦公桌 `modern-office-desk-*` 與 OffiCraft 插畫風 `officraft-illustrated-*`）也是內建主題，但不是 theme.css 區塊：它們帶背景圖與頭像，以整份 `themes/<id>.theme.json` 出貨，由 `lib/bundledBuiltinThemes.ts` 的 glob 各自出貨成一個 JSON 檔（`/assets/<id>.theme-<hash>.json`），app 裡只放網址，第一次要畫或預覽時才 fetch（seasonal 的 glob 與 paint guard 的 `SEASONAL_THEME_FILE_URL` 都以檔名前綴排除它們，加新前綴時要跟這支 glob 一起改），畫法跟自訂主題一樣疊在 office 底上，pre-paint 也一樣讀 `LS_THEME_PAINT`／`LS_SCHEDULE_PAINT`。`isBuiltinTheme` 只指 theme.css 那兩套（`data-theme` 畫的）；打包內建主題用 `isBundledBuiltinTheme`，選單與主題庫用 `PICKER_BUILTIN_THEMES`。⚠️ 主題檔（打包內建主題與應景主題）一律走 `lib/themeFileFetch.ts` 用 fetch 取，不可改回 dynamic import：瀏覽器對同一個 URL 的失敗 dynamic import 會快取，之後再 import 都立刻失敗、不發請求，網路恢復也重試不回來。glob 要用 `query: "?url&no-inline"` 加 `eager: true`——不 eager 的 `?url` 仍會替每個檔多產一個 JS chunk，同樣會被那份快取卡死；少了 `no-inline`，小於 `assetsInlineLimit`（4 KiB）的主題檔會變成 data: URL 塞進主程式，所有頁面都要先下載它。請求本身只在 `lib/themeFileRequest.ts`：vitest 由 `theme-file-request-alias.ts` 把它換成讀磁碟（網址是 dev server 的 `/@fs/…`），所以 stub 全域 fetch 的測試看不到主題檔的請求；不要把主題檔的請求改回直接呼叫全域 fetch。載入的主題檔在執行時只核對 id（跟 `GET /api/themes/{id}` 一樣不跑文法驗證）；出貨的檔由 `bundledBuiltinThemes.test.ts`／`seasonalTheme.test.ts` 用 bundle 文法驗。它們的 id 是保留 id：前端 RESERVED_THEME_IDS 與驗證文法、server 的 displayThemeAllowed／reservedThemeIDs 都擋自訂主題用它；只有 paint 記錄的驗證（`allowBundledBuiltinId`）放行，否則它們的快取畫面永遠過不了驗證。

瀏覽器原生控制項（日期輸入的日曆圖示、下拉選單、捲軸）跟著 `color-scheme` 畫，不讀顏色 token：office 區塊寫 `color-scheme: dark`、office-light 寫 `light`；主題包沒有這個欄位，`applyThemeToRoot` 依包裡的 `--color-bg` 亮度在根元素寫 `color-scheme`（讀不出顏色就不寫），並記進 ledger，換主題時跟 token 一起清掉。少了它，深色主題上的日曆圖示是黑色、看不到（owner `c-fc36b24d278c`）。

## 圖片與背景

「狀態」是成員 presence 為 online 時的 activity.state（idle／waiting／busy）；waking、stopping、offline、stopped 或沒有 activity 一律畫預設圖（owner 裁定）。只有辦公室聊天區跟著狀態換頭像：正職名單（MemberCard）、外包清單（OutsourcePanel）、聊天標題列（ChatArea）、成員／外包詳情（MemberDetailPanel／WorkerDetailPanel；成員詳情也能從監控頁打開，同一個元件照樣跟著換）。這幾處用 `lib/avatarKind.ts` 的 `memberAvatar(row)`，row 取自已經在聽 `member` SSE 的那份清單（useMembers／useOutsourceWorkers／per-id worker 讀取），不另開一條路。其他畫面一律畫預設圖（owner 裁定）：監控、任務卡、傳承、收藏用同檔的 `memberDefaultAvatar(row)`；請示頁（`RepliesPage.tsx` 的 `renderAsker`）與任務步驟裡的請示卡（`TaskReplyCard.tsx`）例外，沒走 `memberDefaultAvatar`，自己算 `kind` 並只取 `avatarUrl`（外包發問者改用 per-id 讀取的網址），一樣不傳狀態。請示頁因此維持讀 light 名單，light 也不帶 `avatar_state_urls`。主題包的 `avatarStates` 不進 pre-paint（paint 記錄沒有頭像，驗證器以 null 拒收），所以它的驗證放在 `lib/themeAvatars.ts`。

主題包的 backgrounds 只接受 canvas。圖片共用 magic bytes 與嚴格 base64 驗證，SVG 永拒；MIME 是 PNG/JPEG/WEBP，頭像（`avatars`、`avatarStates`、成員個人頭像）另收 GIF；topbar 等有文字的區域不可順手開背景圖。

頭像的順序是成員自己那個狀態的圖 → 成員自己的預設圖 → 主題那一類那個狀態的圖（`avatarStates`）→ 主題的那一類（`avatars`）→ 該類的內建圖（`Avatar.tsx` 的 `BUILTIN_AVATARS`，只有特助有：帶耳機小章魚 logo，四邊各留 8% 邊，墊在填滿整格（含邊）的深海藍純色 `#12557c` 上（每個主題都一樣），所以亮色主題也不會跟頭像框、頁面糊在一起）→ 人形圖示，載入失敗就往下一個。內建圖 `src/assets/assistant-avatar.svg` 與辦公桌三套（`scripts/desk-theme-ids.json`）的 `avatars.assistant`（同一張圖連同底色轉成的 128px PNG，主題包不收 SVG）都由 `npm run gen:assistant-avatar` 從 `public/logo.svg` 產生，不手改；`--check` 只比 SVG（Chromium 轉出的 PNG 跨版本不保證逐位元相同）。應景主題與 OffiCraft 插畫風自帶的特助頭像不換（owner rc-3e19e3bbd185），所以「特助是同一張 PNG」的測試只涵蓋辦公桌三套（id 手寫在測試裡），沒帶的照順序落到內建圖、一樣有深海藍底。CT `avatar-kind` 量內建圖在 18／34／38／40px 上緣、下緣都是 `#12557c`，且跟辦公桌主題的 PNG 逐點相同。頭像、導覽圖示與 canvas background 各有 decoded／encoded 兩層上限，每一對的兩層都要同步調整；ThemeSettings 的導覽圖示 picker 必須走 isValidNavIconValue。主題包的 `avatars.owner` 是 CEO 頭像，只有預設圖：右上角帳號按鈕（20px；主題沒有就畫 18px 的 `CircleUserIcon` 線條圖示，兩者同一個中心，CT `topbar-narrow` 量）、帳號選單標頭與收藏卡上 owner 的「建立者」chip（沒有就是人形圖示）用它。owner 自己的個人頭像（settings 的 `owner_avatar_url`，`hooks/useOwnerAvatar.tsx`，App 經 `OwnerAvatarProvider` 給整棵樹）排在它前面，三處都一樣；帳號選單標頭的頭像就是上傳入口，跟成員詳情的頭像同一顆鈕的樣子、開同一個「頭像」視窗（`AvatarSettingsDialog`，只有預設格），不另加編輯記號（owner 裁定）；主題編輯器的 CEO 列有一行提示說個人頭像優先。`avatarStates.owner` 拒收（owner 沒有 activity 狀態），所以兩個欄位的角色清單是兩份：Go `avatarKindAllowed`／`avatarStateKindAllowed`、TS `AVATAR_KINDS`／`AVATAR_STATE_KINDS`；只改一份會讓 owner 漏進 `avatarStates`。六個上限的數字只寫在 Go（`avatar_bundle.go`），由 `bin/gen-shared-values` 產生給前端，imageCap.test.ts 用 bin/tests/fixtures/image-cap-cases.tsv 的手寫案例驗前端的閘；ThemeSettings 的背景 picker 必須走 isValidBackgroundValue。CSS 同時保留 background-color 與可選的 --canvas-bg-image，窄版不因背景產生 layout overflow。

動態的 canvas（animated WebP、APNG）可以只畫第一格：provider 套上主題後把它轉成一張靜態 blob 圖寫進 `--canvas-bg-image-still`（同一套鋪法、記進 ledger，換主題時一起清），CSS 有它就優先用它。何時轉由外觀卡的「動畫」決定（原名「背景動畫」；localStorage 鍵 `oc.bgMotion`、`data-bg-motion`、i18n 鍵 `themeBgMotion*` 沿用舊名，改鍵會讓既有裝置的選擇與主題用詞覆寫失效）：自動（預設）只在觸控裝置（`(hover: none)`，主要輸入無法 hover）轉，不看寬度與方向——手機橫放、平板照樣靜止，用滑鼠的電腦縮到手機寬度照樣播放；版面的 720 斷點與它無關。靜止是任何裝置都轉、播放從不轉。這個選項只存在這台瀏覽器的 localStorage（`oc.bgMotion`），不送 server、不跟著 settings 同步，登出（`resetPreferences`）也不清；provider 以 `bgMotion`／`setBgMotion` 提供、寫到根元素的 `data-bg-motion`，改了立即生效；恢復預設也把它改回自動。選項文字只寫「自動／播放／靜止」，「自動」的意思寫在名稱下的提示行（`themeBgMotionSub`），select 用 `param-select` 依內容定寬、手機寬也跟名稱同一行；不要把說明塞回選項，也不要套 `ts-pick-row`（會把 select 擠到下一行）。「自動」的條件在 TS 只寫在 stillCanvas.ts 的 `AUTO_STILL_QUERY`、CSS 只寫在 global.css 那條 media query，改一邊要改另一邊。pre-paint 不轉，所以開頁到轉好之前會先畫一下動畫；轉檔失敗或第一格全透明就一直畫動畫。同一個選項也管頭像：`Avatar.tsx` 對選中的圖呼叫 `stillFrameUrl`（data: 與同源網址都行，先讀檔判斷是不是動畫——WebP 動畫旗標、APNG 的 acTL、GIF 超過一格——不是就照原圖），轉好前與失敗時照畫動畫。`--canvas-bg-image-still` 不可在 theme.css 宣告預設值，否則 fallback 永遠不生效。

## pre-paint

pre-paint 最先做的事是把遠端（localhost／127.0.0.1 以外）的 http 頁面以 `location.replace` 換成同一網址的 https；這時 main.tsx 也呼叫同一個 replace 並且不 render，所以 `?login=` 的碼不會在遠端 http 上兌換。判斷本機的規則在 `lib/httpsRedirect.ts`，必須與 shared/base_scheme.go 的 `IsLoopbackHost` 完全一致（JS 的測試表抄 Go 的案例），改一邊要改另一邊。

外部請示卡的對外頁（`/ask`）不讀這個瀏覽器存的任何主題：pre-paint 只畫 `lib/pastelLook.ts`，讀到卡之後由那一頁自己上色，見 chat-and-reply-cards.md〈外部請示卡〉。

pre-React 上色的三道守衛分工固定：記錄驗證、build artifact 形狀、真實瀏覽器逐幀載入。fixtures 由 paintFixtures.ts 統一，stub server 使用的 JSON twin 要由測試 deep-compare。

逐幀守衛必須在登入態、server 認得的主題與 VITE_USE_MOCK=false 下執行，並斷言 settings 真的回 200、主題真的套上；沒有前提就 setup error，不可空跑變綠。正向案例要同時驗顏色、字體、canvas 圖與 canvas mode 在 React mount 前出現；探針必須讓 runner 以非零 exit code 失敗，取樣數要達最低門檻，不可只判 >0。stub server 要同時服務 settings 與 themes 兩面，且延遲要一起套用：只延遲其中一面，量到的閃爍視窗會比真實短。

stub server 的埠不可寫死：playwright-paint.config.ts 用 allocateFreePorts() 向 OS 要沒人用的埠，spec 端一律由 PAINT_GUARD_OK_URL／PAINT_GUARD_UNKNOWN_URL 讀回來，沒有預設值——預設值就是釘死的埠，兩份工作副本同時跑就會搶同一個。settingsStub.mjs 的 listen 失敗一定要自己講出失敗原因（埠被佔用就說埠被佔用、說它自己沒壞），否則 runner 只會印「web server 起不來」，跟 stub 本身壞掉長得一模一樣。

注入案例要用 server 不認得任何主題的 stub，否則合法的 server theme 會偽裝成 pre-paint 洩漏。paint 記錄只在真的拿到 bundle 之後才寫；拿不到就不動它——用空值覆蓋等於自己清掉快取的畫面，下一次 pre-auth 載入就會閃。pre-paint 與 i18n 只能透過 api/auth 的 TOKEN_KEY 與 themePaint 的 LS_THEME、LS_THEME_PAINT、LS_SEASONAL_THEME、LS_SEASONAL_PAINT、LS_THEME_SCHEDULE、LS_SCHEDULE_PAINT 取儲存鍵，不可在 source 或探針硬寫 key。

## 應景主題

應景主題的檔案與時段是資料，放在 repo 根目錄 `themes/`（`seasonal-schedule.json` 與它指名的 `*.theme.json`）；TS 不寫日期或 id。時段以觀看者當地時間計，起點含、終點不含。時段重疊時，以 seasonal-schedule.json 裡排在前面的那一筆為準（owner 裁定）。畫面上的主題 = 時段內且 `display_seasonal_theme` 為 true 時是應景主題，否則是時間表當下那一列或 display_theme（見「依時間切換主題」）；display_theme 從不被改寫，應景主題不進主題清單，server 也不接受它當 display_theme。邊界由排到下一個邊界的 timer 切換，不輪詢；頁面重新可見、取得焦點或回到 online 時也重讀時鐘（timer 不計睡眠時間）。應景主題檔載入失敗時，有那一列驗證過的快取記錄（`LS_SEASONAL_PAINT`）就照樣畫它（顏色與背景），沒有才改顯示使用者自己的設定（時間表那一格或 display_theme）。失敗的那一列在頁面重新可見、取得焦點或回到 online 時重取——只在這三個事件，不排 timer、不退避，同一個 id 同時只有一個請求；重取期間畫面不動，bundle 真的到了才換上（失敗標記跟 bundle 同一次更新才清，先清會閃一下 office 底）。主題檔回 404 代表站台已換版、這個網址不會再出現，`themeFileFetch` 會呼叫 `reportStaleAsset()` 走換版偵測（見 data-layer.md），重取照舊保留給網路失敗。載入中則不顯示 display_theme 的自訂主題。應景主題的 id 在前端的 RESERVED_THEME_IDS 裡：新增與匯入的自訂主題不可用它；但 server 不保留它，所以已存在 server 上、用這個 id 的自訂主題仍可編輯儲存——驗證文法（validateThemeBundle／validateThemeBundleWith）只擋內建 id，應景主題自己的 paint 記錄也要經過它。

seasonal-schedule.json 每一筆是 `{id, start, end}` 加上二選一：`theme`（整個時段一個主題檔，主題包的 id 要等於這筆的 id），或 `schedule`（2～6 列 `{start: "HH:MM", theme: "<x>.theme.json"}`，規則跟使用者時間表相同，該檔的 id 要等於檔名主幹 x）。`seasonalEntryProblem` 是形狀的唯一判準，`seasonalTheme.test.ts` 拿它與 bundle 文法驗真實檔案。有 `schedule` 的時段依觀看者當地時間挑列（`seasonalPickAt`，同 `lib/dayParts.ts` 的 `activeDayPart`：當天第一列之前是前一晚最後一列），只 lazy 載那一列的檔；列與列的邊界跟時段邊界走同一個 timer（`nextSeasonalBoundary` 只算開著的時段的列），不重新整理就換。兩個時段前後相接時（例如 12/31 跨年夜接 1/1 元旦），後一個時段在交界那一刻的那一列，同樣在交界前 10 分鐘取進記憶體，到點直接換、不先閃回使用者自己的設定；它的記錄要等它上畫面才寫，取到時只重寫前一個時段的記錄。時段內使用者時間表不生效（應景主題仍優先）；顯示應景主題關掉就回到使用者自己的設定。某一列載入失敗照上面那條：有快取畫快取，沒有就只讓那一列改顯示使用者的設定，直到重取成功。

`lib/seasonalSchedule.ts` 會被 pre-paint 的 esbuild 單獨打包，不可放 `import.meta.glob` 或其他 Vite 專屬語法（esbuild 把 `import.meta` 換成空物件，模組初始化就丟 TypeError；那發生在 prePaint 的 try/catch 之外，整段 pre-paint 不會執行）；theme 檔只經 `lib/seasonalTheme.ts` 的 glob 拿網址、要用時才 fetch，時段外不會被抓。應景主題有自己的 paint 記錄（`LS_SEASONAL_PAINT`，PaintRecord 陣列，這個時段看過的每一列一筆，以主題包 id 對，只有當下那一列帶圖、其他只留顏色——下一列的 bundle 照樣提前 10 分鐘取進記憶體，到點切換不等網路，切過去時記錄跟著升降；應景主題不在畫面上時全部只留顏色——時段開始前 10 分鐘預取的第一列也是，時段一開始由畫面上那頁補上它的圖；別的時段的記錄不留；讀的時候也收舊版的單筆），不寫進 `LS_THEME_PAINT`，所以時段結束時選定主題的快取還在；時段內 pre-paint 只畫當下那一列的記錄或什麼都不畫，時段外記錄被清掉。從深色列換到淺色列時，`color-scheme` 由新那包的 `--color-bg` 決定，舊那包的 inline 屬性由 ledger 整批清掉——兩條路徑都有測試釘住。

測試不可跟著真實日期變：vitest 與 CT 用 `seasonal-test-alias.ts` 把 schedule 換成空的，應景行為用明確的時段測；paint guard 跑的是帶真實 schedule 的 build，所以每支 spec 都先釘住 Date（`frameProbe.pinClock`）。不要改用 `page.clock`：它連 requestAnimationFrame 一起假造，取樣器會記到瀏覽器從沒畫出來的幀。

## 依時間切換主題

時間表 `display_theme_schedule` 是 `{start: "HH:MM", theme}` 的清單，空清單是關閉；否則 2～6 列、start 不重複，theme 是內建 id 或已存在的自訂主題，server 依 start 排序存。畫面上的主題 = 應景主題（時段內且開著）＞ 時間表當下那一列（start 最晚且不晚於觀看者當地時間的那列；當天第一個 start 之前是前一天最後一列）＞ display_theme；display_theme 不被時間表改寫。到點切換與應景主題共用同一個 timer 與 visibilitychange／focus／online 重讀；當下那一格的主題、或畫面上的 display_theme 還沒取到時，這三個事件也會重取。刪除自訂主題時 server 在同一個 transaction 移除用到它的列、剩不到 2 列就清空，收據的 `display_theme_schedule` 是刪完的結果，前端照收，不自己重算。

預設外觀是跟著內建套組 `officraft-illustrated`（06:00 早上／11:30 中午／16:00 下午／18:30 晚上，OffiCraft 插畫風四套）、應景主題開著，display_theme 是 `officraft-illustrated-morning`（關掉時間表時顯示的那套）；前端在 `lib/themeSchedule.ts` 的 `DEFAULT_THEME_SET`／`DEFAULT_DISPLAY_THEME`，時間表 `DEFAULT_THEME_SCHEDULE`（`lib/themeSets.ts`）從 `theme_sets.json` 那個套組取，不另寫字面值。⚠️ 預設只在新站與明確的動作（打開「依時段切換」、恢復預設）生效：沒有存值的設定不會被前端補成預設，已存在的站外觀不變。server 端新站的寫入者是 migration 00136：只在還沒認領（沒有 `auth.password_hash`）、而且外觀仍是 00120／00134 剛寫下的辦公室預設時換成這個套組，其他站一律不動；它寫的時間表字面值是 `theme_sets.json` 該套組的雙胞胎，由 `TestMigration00136` 對照。舊版升級時，migration 00120 把當時還在 office／office-light（或沒選過）的站各換一次成辦公室套組（辦公桌三套、display_theme `modern-office-desk-day`），00134 再把時間表正好是那三格的站標成跟著 `office`；之後再選回 office 就留著；00120 不寫應景主題開關——沒設過就讀成開著，關掉過的站升級後維持關（owner 裁定）；同一個 migration 刪掉以辦公桌 id 存成自訂主題的舊匯入。已釋出的 migration 不能改，要開新號。「主題設定」的「恢復預設」先確認，再以一次 settings PATCH 寫回這三項（時間表以 `DEFAULT_THEME_SET` 套組寫入；`restoreDefaultAppearance`），成功後把這台裝置的動畫改回自動，不動自訂主題。mock 的新站是這份預設；要舊樣子（沒選過主題、沒有時間表）的測試在 `__resetMock()` 後呼叫 `__setMockNoAppearance()`。

套組（theme set）是有名字的時間表，分內建與自訂。內建套組的唯一來源是 `server/ocserverd/theme_sets.json`（server go:embed，前端的 mock 與測試 import 同一份；一筆是 `{id, name: {zh, en}, day_parts: [{start, theme}]}`，名稱寫在檔裡、不進 locale）；自訂套組是 owner 的，`PUT /api/theme-sets/{id}` 建立或取代（body 就是匯出檔，形狀同上、沒有 `builtin`），`DELETE` 刪除，內建 id 兩者都 422，上限跟自訂主題一樣 100。⚠️ 內建套組的 id 永遠不以 `set-` 開頭：前端新建的自訂套組 id 都是 `set-` 加 8 個隨機 base36 字元（`newCustomThemeSetId`），內建 id 撞到某站已存的自訂 id 時，那個自訂套組會刪不掉也改不了（`TestDecodeThemeSets` 守這條）。`GET /api/theme-sets` 先列主題都存在的內建套組、再依第一次存的順序列全部自訂套組，每列帶 `builtin`；清單不推送，面板打開時讀（provider 的 `themeSets`／`refreshThemeSets`；要當下最新的清單用 `readThemeSets`，同樣採用它），只採用最後發出的那次讀取，跟本分頁寫入重疊的讀取不採用、寫完再讀；讀不到時選單旁與主題庫都顯示讀取失敗，清單還沒讀到時選單空白、停用，不先顯示「自訂」。套組的格式規則只有 server 一份（`canonicalThemeSet`＋主題存在），前端的 `themeSetProblem` 逐字複製 server 的 422 訊息，給 mock 用，也給匯入在寫入任何東西前先擋下壞掉的套組；其他情況畫面顯示 server 回的訊息。settings 的 `display_theme_set` 是時間表跟著的套組 id（內建或自訂），"" 是自訂或沒開；跟著內建套組時 server 開機以這一版的套組內容展開時間表，這一版沒有那個 id 就讀成 ""、時間表維持上次存的；跟著自訂套組時以存著的內容展開。寫 `display_theme_set` 由 server 換成該套組的時段，手寫 `display_theme_schedule` 會把它清成 ""，兩個一起送是 422（先於時間表本身的檢查）。PUT 正在跟著的自訂套組，server 在同一次寫入把時間表換成新的時段並送 `settings` delta；刪掉正在跟著的套組，`display_theme_set` 變 ""、時間表留著。外觀卡的「套組」選單只讀 provider 的 `themeSet`（server 的值），不從列推算：列改過還沒存、或 server 說 "" 時顯示「自訂」。「套組」那一列只有名稱與選單；時段下面那排是「新增時段」與分割的「儲存 ▾」（owner rc-837e253f230a）：「儲存」存時段，▾（「更多儲存方式」，`aria-haspopup="menu"`／`aria-expanded`）開一個 `role="menu"` 的小選單：「儲存時段」、只有跟著自訂套組而列改過時才有的「更新「<名稱>」」、「存成新套組…」。選單打開時焦點在第一項、上下鍵移動，Home／End 到第一／最後一項，選一項、按 Esc（`useEscapeLayer`，焦點回到 ▾）、按 Tab（焦點照瀏覽器移到選單前後的控制項，CT 量）或點選單外面就關；「更新「<名稱>」」的名稱截成一行加刪節號，完整文字在 `data-hint`／`aria-label`；CT `theme-set-select` 用接近上限的長名稱在 390／1440 量選單在對話框內、沒有橫向捲動。存檔成功不顯示任何字，只有失敗與檢查不過才有訊息。「存成新套組…」問一個名字（中英文都填它；對話框標題是「存成套組」、名字空白時確認鈕停用），先重讀清單，以 `newCustomThemeSetId` 存目前的列，再送 `display_theme_set` 跟著它；「更新「<名稱>」」以同一個 id 寫回。PUT 是建立或取代，所以「更新「<名稱>」」與重新命名走 `saveThemeSet(set, "replace")`：先重讀清單，套組已不在就不寫；寫的當下才被刪掉（收據 `created: true`）就再刪掉它；兩種都以 `ThemeSetGoneError` 顯示「這個套組已經不在了」。刪除收到 404 也顯示同一句並重讀清單。主題庫的「套組」群組列出全部套組，自訂的可重新命名、匯出、刪除（先確認）；內建的三個按鈕都停用。匯出檔是 `{set, themes}`：`set` 是 PUT body（不帶 `builtin`），`themes` 是它的時段用到的每一套自訂主題的完整 bundle（內建主題不放）；只有套組本身的舊匯出檔讀成沒有主題的檔。群組頂端「匯入套組」全在前端、用既有的 PUT（`lib/themeSetImport.ts` 的 `planThemeSetImport`）：先重讀主題與套組清單；檔裡每一套主題走跟匯入主題檔同一個驗證（`importedBundle`），保留 id、同一個 id 列兩次都擋下，略過的未知用詞代碼跟匯入主題檔一樣顯示一次 warning；時段用到、檔裡沒有、這站也沒有的自訂主題列出來擋下；檔裡的主題這站沒有那個 id 就用原 id 新增，有而內容相同就沿用，有而內容不同就先找這站同名、內容相同（不計 id）的主題沿用，沒有才以 `nextCustomThemeId` 新增一套，兩種都把套組的時段改指它（自訂主題 id 各站都是 `custom-N`，幾乎一定撞；不先找的話，重匯同一個檔每次都多一份主題與套組）；讀不到站上的主題就拒絕匯入、不猜；時段換過之後，這站有名稱與時段都相同的套組（不計 id）就說「已經有同一個套組」、不寫；套組 id 沒人用就用它，否則換一個新的 `set-` id；主題總數與套組數的上限也先算。這些都在寫入前決定，有一項不過就什麼都不寫；寫到一半失敗時，訊息列出已經新增的主題。匯入後不自動跟著那個套組。打開「依時段切換」與恢復預設都送 `display_theme_set: "officraft-illustrated"`（`DEFAULT_THEME_SET`），列與選單採用 server 回來的值；打開時寫入失敗，開關維持關、顯示儲存失敗。刪除自訂主題時，server 在同一個 transaction 從自訂套組拿掉用到它的時段、剩不到 2 段的套組刪掉，收據帶 `theme_sets_updated`／`theme_sets_deleted`（套組清單由選單與主題庫在主題清單變動時重讀）；正在跟著的若是內建套組且時間表變了，`display_theme_set` 變 ""；若是自訂套組且還剩 2 段以上，就繼續跟著、時間表是它剩下的時段。登出（`resetPreferences`）清掉 `themeSet` 與套組清單。

時間表沒有「未設定」的第三態，登入 reconcile 一律採用 server 的值。`setThemeSchedule` 不是樂觀寫入：server 收下、當下那一格的主題取回之後才切換，所以存檔當下不會閃內建主題；被拒就 reject，畫面照舊。

pre-paint 讀 `LS_THEME_SCHEDULE`（`parseThemeSchedule` 驗過，不合格就當沒有時間表）挑出當下那列；自訂主題的畫面在 `LS_SCHEDULE_PAINT`（PaintRecord 陣列，一套一筆），每筆都經 `readValidatedSchedulePaint` 走同一個驗證器，id 對不上就不畫。開頁、reconcile、喚醒時只取當下那一格的主題（`scheduleBundles`），下一格在它開始前 10 分鐘（`SCHEDULE_PREFETCH_LEAD_MS`；開頁時已在這 10 分鐘內就立刻）先取，所以到點不等網路；應景時段的列用同一套規則（owner rc-56f6d5f48fe1）。記錄每取到一套就寫或更新那一筆，表中其他 id 已有的記錄留著、不在表中的 id 刪掉，所以去過的格子下次開頁不閃；從沒看過的那套開頁時會先短暫畫 office，這是接受的代價。⚠️ 只有當下那一格與下一格的記錄帶背景圖，其他看過的格子只留顏色與字體（`tieredPaintRecords`／`colourPaintRecordFor`），格子移動時跟著升降；Safari 的 localStorage 約 2.5M 字元、寫入被拒時整個 key 會被清掉，三套辦公桌都帶圖就會超過（測試以真實主題檔、經 provider 走完每個出貨套組的一天，量整個 origin 的字元數，上限 office 1.6M、`officraft-illustrated` 2.5M）。⚠️ 應景主題在畫面上時（時段內、開著、當下那一列沒有載入失敗，或失敗但有快取記錄），只有應景主題當下那一列帶圖：`LS_SCHEDULE_PAINT` 每筆都只留顏色，`LS_THEME_PAINT` 若在就換成同一套只留顏色的記錄（讀的人本來就收沒有圖的記錄，所以換而不刪，時段結束時顏色還在）；開頁時存著的舊整筆記錄也照這條改寫。應景主題離開畫面（時段結束、關掉、那一列載入失敗又沒有快取記錄）就回到上面的分級：手上有 bundle 的格子立刻帶回圖，其他的等它被取到（當下那格、或下一格開始前 10 分鐘）時帶回。改分級時先寫要拿掉圖的那一邊，再寫要帶圖的那一邊。測試以真實感恩節主題檔量測時段內（辦公室套組、與帶 1 MiB 背景的自訂 display_theme 兩種）與時段開始前 10 分鐘（辦公室套組與 `officraft-illustrated` 兩種）整個 origin 的字元數，上限 2.5M。只有顏色的記錄 pre-paint 照樣畫對顏色與 color-scheme，圖等 bundle 到了才出現。時間表開著時 display_theme 不在畫面上：`LS_THEME_PAINT` 清掉（不留一份跟某格重複的大記錄），它的 bundle 也不取，等它真的上畫面（時間表關掉、應景時段結束而沒有時間表）才取（`loadDisplayBundle`）。display_theme 在畫面上而 bundle 取不到時（reconcile 之後也一樣），只要那套還在（自訂主題在主題清單裡，或是打包內建主題）就照畫 `LS_THEME_PAINT` 裡同 id 的記錄，不退回 office 底；server 已經沒有那套時照舊丟掉記錄。應景時段內同樣不取，記錄留著但只留顏色（見上）。應景時段開始前與結束前 10 分鐘也各預取一次（時段第一列、時段結束時使用者那一格）。喚醒跨過邊界、那套還沒取到時先畫它的快取記錄再取。某套取不到就保留它已快取的那筆，不用空值覆蓋；但整筆寫入被拒（容量滿）時要移除這個 key，因為留下的舊紀錄可能早於上次編輯，下次開頁會先畫改之前的顏色——寧可不畫。「主題設定」面板裡「依時段切換」開著時只顯示時間表、不顯示單選的「主題」選單，兩者不會同時出現，所以不會有「選了沒反應」的狀態；從對話框開時，關掉對話框就丟掉沒存的列。面板的縮圖要自訂主題的 bundle：每次掛上一套只取一次（`useThemeSwatches`），失敗就畫空白，不重試；preferences 那一列的縮圖直接用 provider 手上畫在畫面上的那套（`shownThemeBundle`），不另取。`lib/themeSchedule.ts` 與 `lib/dayParts.ts` 會被 pre-paint 打包，同樣不可放 Vite 專屬語法；`dayParts.ts` 不 import 任何東西，因為 seasonalSchedule.ts 要用它，而 themeBundleCore 又 import seasonalSchedule。
