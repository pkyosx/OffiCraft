---
paths:
  - "src/components/MarkdownPreviewOverlay*"
  - "src/components/AttachmentStrip*"
  - "src/components/AttachmentDeleteDialog*"
  - "src/components/DeletedFile*"
  - "src/components/ChatGalleryPanel*"
  - "src/components/DocComments*"
  - "src/components/doc-comments.css"
  - "src/lib/docComments.ts"
  - "src/lib/docCommentFrame.ts"
  - "src/components/ComposerAttachmentPreview*"
  - "src/components/md-preview.css"
  - "src/components/ConfirmModal*"
  - "src/components/*Modal*"
  - "src/components/*Popover*"
  - "src/components/DocCard*"
  - "src/components/DocUsage*"
  - "src/components/TaskManualsPage*"
  - "src/api/docCap.ts"
  - "visual-guards/manual-doc-usage.ct.spec.tsx"
  - "src/components/BootDocPage*"
  - "src/components/SettingsPage*"
  - "src/components/DiffView*"
  - "src/components/diff-view.css"
  - "src/components/DiffScreen*"
  - "src/components/DiffPage*"
  - "src/components/DiffModalHost*"
  - "src/components/AttachmentModalHost*"
  - "src/hooks/useAttachmentOpener.tsx"
  - "src/lib/attachmentLink.ts"
  - "src/components/ShareLinkButton*"
  - "src/components/diff-screen.css"
  - "src/lib/diffLink.ts"
  - "src/components/DocumentHistory*"
  - "src/components/HistoryWindow*"
  - "src/components/ContentView*"
  - "src/components/VersionContent*"
  - "src/components/SharedDocVersions*"
  - "src/components/SharedDocDetail*"
  - "src/components/SharedDocsPage*"
  - "src/lib/contentKind.ts"
  - "src/lib/formatContent.ts"
  - "src/hooks/useVersionPayload.ts"
  - "src/hooks/useShareHref.ts"
  - "src/components/TaskArtifactVersions*"
  - "src/components/task-artifact-versions.css"
  - "src/lib/escapeLayers.ts"
  - "src/components/InstantHint*"
  - "src/components/HintLayer*"
  - "src/components/InfoHint*"
  - "src/lib/useEscapeLayer.ts"
  - "src/lib/escapeLayerOwnership.test.ts"
  - "src/lib/lineDiff.ts"
  - "src/lib/wordDiff.ts"
  - "src/lib/shareLink.ts"
  - "visual-guards/image-zoom-pan.ct.spec.tsx"
---

# 全幅閱覽 overlay、Esc 分層、DocCard、差異呈現

## 檔案內容：一個判型、一個 body

「這個檔案是什麼」只有一個答案：`lib/contentKind.ts` 的 `contentKindOf(mime, filename)`（markdown、json、xml、yaml、csv、text、html、image、video、pdf、binary）。mime 先說話；mime 是空的、`application/octet-stream` 或 `text/plain`（server 把 .yaml/.py/.sql 存成 text/plain）時才看副檔名，副檔名清單是封閉的。HTML 只認 served mime 是 `text/html`，因為頁面是讓 frame 去載 serve route。`isInlineDisplayableMime` 不併進來：它是 server `isPreviewableAttachment` 的鏡像，回答的是另一個問題。

畫 body 的只有 `ContentView`：markdown 渲染（`.md-preview__md.doc-md`）、JSON 縮排（原生 JSON.parse）、XML 縮排（原生 DOMParser，混排內容與命名空間照寫）、YAML 與其他文字照原樣、CSV 排成表格（RFC 4180；解析失敗或超過 `CSV_MAX_ROWS`／`CSV_MAX_CHARS` 時照原樣加一行說明）、HTML 是 sandbox iframe 載分享連結、PDF 是不帶 sandbox 屬性的 iframe 載分享連結（Chromium 不在 sandbox frame 裡畫 PDF；擋 script 的是 server 對非 HTML 回應一律加的 CSP sandbox）、影片是原生控制列的 `<video>` 載 mint 出來的 `?sig=` 分享連結（不用 `?token=` 位址：投放與 AirPlay 會把媒體位址交給另一台裝置），下方一排播放速度 0.5×／1×／1.25×／1.5×／2×，換來源時回到 1×、在瀏覽器原生控制列改速度時按鈕跟著變，瀏覽器播不了，或停下來等資料 90 秒都沒有新資料時（連線一直不通時 Safari 不會報錯），改顯示宿主的 `unavailable`、overlay 不把影片 bytes 當文字讀（serve route 對每個附件都接 Range 回 206，Safari 播影片與拖動進度條靠它）、其他檔指向「在新頁面顯示」。不加任何語法上色或解析依賴。用它的面：全幅閱覽 overlay、收藏檔案頁、兩個版本閱讀器（經 `VersionContent`）、DocumentHistoryModal 的內容分頁、DocCard 閱讀模式與唯讀上半、任務手冊 SOP、Insight 卡（後三者傳 `padded` 保留 `.doc-md` 自己的 padding）。外殼（下載、分享鈕、註解、縮放、pager、Esc）留在各自的面。class 名沿用 `md-preview__` 前綴，由 md-preview.css 擁有、ContentView 自己 import。

🔴 frame 的位址永遠是 mint 出來的 `?sig=` 分享連結（`hooks/useShareHref.ts`），不是帶 `?token=` 的 `authedAttachmentUrl`——後者會把 owner 的 token 放進 agent 寫的頁面看得到的地方。PDF 也不用 token 位址嵌入。

## 全幅閱覽

MarkdownPreviewOverlay 是唯一的全幅面，props 是互斥的 url+attachmentId、source、imageSrc 或 diffParams（diffParams 是一份比較，由 /diff 網址的兩個位址指名）。url 自己 fetch，保留下載與以 att- blob id mint 的分享連結；text/html 例外，不 fetch 內容，而是把 mint 到的分享連結（`?sig=`）放進 body 裡的 iframe（`referrerpolicy="no-referrer"`），iframe 的 sandbox 與 server 對 sig-only HTML 加的 CSP sandbox 都只給 `allow-scripts allow-popups allow-popups-to-escape-sandbox`——兩者取交集，CSP 少了 popups 頁面裡的連結就開不了新分頁；不給 allow-same-origin，否則 agent 寫的 script 會跑在 studio 的 origin、拿得到 owner 存的 token；連結還在 mint 時是載入中，mint 失敗是「無法預覽」；source 是聊天本文，不 fetch、不可下載或分享；imageSrc 是尚未上傳的圖片 bytes，只能下載。

分頁（pager）是 optional，而且「下一張是誰」永遠由呼叫端回答，overlay 自己不猜：它只收到 index、total 與 onGo，換到哪一張是呼叫端重新 render 的結果。呼叫端要翻的那份清單，就是使用者當下看得見的那一份 —— 例如相簿面板翻的是套完 tab 與上傳者篩選後的結果，附件列翻的是那一列的完整顯示順序（圖片與下載列一起，因為畫面上的計數要對得上使用者數得出來的東西）；已刪除的檔案打不開，兩處都跳過、不算進計數。清單只有一項時不要傳 pager：傳一個 1/1 會畫出兩顆永遠按不動的控制項，還會白掛一組方向鍵監聽。⚠️ 相簿面板今天還沒有照這一句做（它無條件傳 pager），所以**不要拿它當這一句的參考實作**；那是 T-123 記下來、還沒有人去修的落差，不是這一句寫錯了。方向鍵只在圖片模式生效，文字內容的方向鍵留給捲動，兩顆 chevron 則兩種模式都能翻。

圖片縮放必須改變 layout：用圖片 width/height 乘 fit box 與 zoom，不能只用 transform；量測 fit 前要移除 inline 尺寸，resize 在所有倍率重算，並解除 stylesheet 百分比 cap。pointer drag 與原生捲動共用 scrollLeft/scrollTop。滾輪交給 frame 的原生捲動；只有按住 Ctrl 或 ⌘ 的滾輪（Chromium 與 Firefox 的觸控板雙指開合也是帶 ctrlKey 的 wheel 事件）才縮放，並擋掉瀏覽器的整頁縮放。縮放控制（−｜百分比｜+）在 header 裡、緊接在分享／新分頁／下載左邊，中間一條細分隔線；它不能放進 scroll container，否則放大後拖到角落時會跟著內容跑出畫面。這一組在任何寬度都跟旁邊的圖示鈕同高（32px）、同框線與底色，手機也一樣，不另放大成觸控尺寸（owner 裁定）；百分比格固定 56px 寬，數字變長變短時 −／+ 不會左右移，點它回到 100%，≤350px 時不顯示；它的讀名以畫面上的數字開頭（`resetZoomLabel`：「125%，重設縮放比例」），`data-hint` 只寫動作。縮小到 100% 以下時 frame 固定在 100% 時 frame 自己的高度（inline `height`），panel 與 header 不跟著縮，−／+ 不會在指標下移動。這個高度是 `measureFit` 連同 fit box 一起量的 frame 高度，不是圖片的 fit 高度：矮寬圖在 100% 時撐住 frame 的是 stylesheet 的 min-height（最多 360px），用圖片高度會讓 frame、panel 縮小、header 往下掉。resize 時跟 fit box 一起重量。只在 100% 以下固定：放大時 frame 照常隨圖片長高到 max-height，固定住會讓 125% 的圖在 360px 的 frame 裡捲動。矮視窗的兩條高度 cap 都要扣除 overlay chrome。

有 pager 時（附件列有多個附件、相簿面板，都會傳 pager）header 還有位置計數。計數跟標題包在 `.md-preview__lead` 裡，緊接在標題後面；桌面上 lead 是 `display: contents`，標題、計數在左，縮放組仍緊接在動作左邊、× 在最右。≤720px 的圖片 header 第一列是標題＋計數（lead 變成一列 flex，長檔名在自己那一份寬度裡兩行截斷，計數留在右邊），第二列是縮放組＋動作，× 在最右。計數不放第二列：390 寬時計數＋縮放組＋動作放不進一列，會掉出第三列。計數不可放回 header 的縮放組後面：它的 `margin-right: auto` 會跟縮放組的 `margin-left: auto` 平分空白，縮放組離開動作、手機上動作掉到第三列。非圖片的 header 不受影響（lead 是 `display: contents`）。兩顆 chevron 在 panel 左右緣、垂直置中於 panel。

≤720px 時 `.md-preview` 左右內距是 16px（上下仍是 32px）：圖片 header 第二列的縮放組加上全部動作（含刪除），用 32px 的內距在 390 與 320 都會掉出第三列；CT `delete-attachments` 量。

CT `image-zoom-pan` 在 1440／390／320 量縮放組與圖示鈕同高同列、緊接在它們左邊，量 50%／100%／400% 時百分比格與整組寬度不變；縮到 50% 時 frame、panel、header 的位置與高度跟 100% 相同（高圖 900×700、1440×900，矮寬圖 1600×400 在 900×700、1440×900、390×844）；矮寬圖在 1440×900 放大到 125%、200% 時 frame 跟著長高；50% 時 resize 後 frame 換成新視窗 100% 的高度；有 pager 時在 1440／390／320 量計數在標題後、縮放組緊接動作、× 在最右、手機上只有兩列、沒有橫溢出、chevron 離 panel 緣 11px 且垂直置中。

單指 touch 交給圖片自己的原生捲動，避免 double-apply；雙指由 overlay 接管，frame 用 touch-action: pan-x pan-y，並以 non-passive touch handler 改 zoom。iOS 的 gesture 事件與 touch 事件用互斥旗標；不可用 user-scalable=no 或 maximum-scale=1 禁掉整頁縮放。

外殼是同檔的 `PreviewShell`（portal、panel、header、×、Esc 層、開關時的 focus），收藏與傳承的編輯視窗也穿它，不再手抄 `.md-preview` markup。外殼只能按 × 或 Esc 關閉，點遮罩不關閉（owner 裁定）；手機沒有 Esc，所以 × 一定要點得到。開著時外殼把 document 的捲動固定在頂端：iOS Safari 轉回直向時會自己把 document 捲動一個工具列高，document 一旦捲動，fixed 的外殼畫在原處、點擊卻判在新位置，畫面上的 × 就點不到。cockpit 的頁面都在自己的容器裡捲動，document 本來就不該捲。例外是文字欄位有焦點時的捲動不拉回：那是 iOS 把欄位推到鍵盤上方，拉回會讓欄位被鍵盤蓋住。關閉後不再管 document。CT `md-preview` 量開啟前已捲動、開啟中被捲動都回到頂端，欄位有焦點時不拉回，關閉後放手。header 在桌面是一行（圖示＋檔名在左、控制鈕在右、× 最右）；≤720px 時控制鈕留在第一行靠右、× 仍在最右，檔名換到第二行佔滿 header 寬、最多兩行後省略（owner：手機上圖示越來越多，檔名被擠到看不到）。所有穿 PreviewShell 的 header（檔案預覽、比較、收藏編輯、傳承編輯）共用這份排法，CT `share-link-dialog` 在 320／390／1440 中英量。圖片預覽的 header 多了縮放組（`md-preview__header--image`），≤720px 時反過來：檔名在第一行，縮放組與控制鈕在第二行靠右、× 仍在最右。overlay portal 到 document.body，避免宿主 stacking context 困住它；需要 click-outside 的 caller 以 .md-preview 選擇器辨識，不再靠 ancestor contains。render 與 CT 查詢從 document.body/page 找 overlay。圖片、文件都要戴共用 .doc-md；source 開 breaks，url 不開。圖片展開鈕只在有本文的 incoming bubble，位置由 bubble padding 讓位。

### 文件註解

url 模式的 markdown 文件把獨立成行的圖片畫出來，走的就是使用說明頁那條 `resolveImageSrc={authedAttachmentUrl}`（同一個 SAFE_IMG_SRC_RE 閘）；source 模式（訊息本文）不傳，`![…](…)` 照舊是字。

註解模式開在 url 模式的文字文件（`isTextKind` 為真的每一種：markdown、JSON、XML、YAML、CSV、純文字）與 HTML（圖片附件沒有），開不開由 overlay 的 `commentable` 一個條件決定。文字文件的選取與點圖都是在 bodyRef 裡找；HTML 在另一個 origin 的 iframe 裡，選取、點圖、Highlight、泡泡都碰不到它，面板拿到 `frameRef` 就全部關掉，改用 `lib/docCommentFrame.ts` 的 postMessage 協定：只收 `event.source` 是這個 iframe 的訊息，格式、型別、長度不符一律忽略不報錯；頁面送 `ready` 之後才送 `mode`／`commented`（`commented` 每次草稿變動都重送），註解模式下頁面送來的 `pick`（`data-oc-anchor` 的 id 與 label）開一則 `kind: "anchor"` 的草稿，點清單上那則的原文就送 `focus`；頁面送來的 `select`（選取的文字與它在頁面 viewport 裡的框；`text` 是空字串＝沒有選取；新版 script 另帶選取前後各最多 60 字的頁面文字 `before`／`after`，選用欄位、仍是 `v: 1`——已交出去的頁面永遠是舊 script，兩邊都是 200 字內的字串才收，否則當作沒帶）跟文字文件的選取走同一條路：頁面送 `ready` 之前的 `select` 不收、每次 `ready` 都清掉先前的選取；框換算到 iframe 的位置，「加註解」浮鈕夾在 iframe 的框內（頁面給的框可以是任意數字，不夾會蓋到送出鈕或面板上）；存成沒有 kind、帶 `page: true` 的文字註解（有 `before`／`after` 就一起存）。引言格式與文字文件相同，但那段字是頁面 script 說了算、不一定是 owner 選到的字，所以每一行照位置 label 的規則跳脫（再加行首區塊符號），送出的訊息裡不會變成連結、粗體、程式碼或標題；文字文件的選取照舊不跳脫。文字上限是聊天本文的 4000 字，超過整則忽略。iframe 裡的文字標不了色、也定位不到，所以這種註解沒有泡泡、沒有跳轉鈕。頁面 script 在註解模式下：click 時頁面上有選取（拖曳選取的結尾）就擋掉預設動作與 pick，所以選取落在標記位置或連結裡時是選取優先、連結不會打開；Chromium 從連結上開始拖曳不會選字而是拖連結，所以從 `a[href]` 開始的拖曳由 script 自己用 caret 位置畫選取；沒有選取的單擊照舊（標記位置是 pick，連結照常打開）。點在標記位置裡面的 `summary`、`button`、`input`、`select`、`textarea`、`label`、可編輯（`contenteditable`，值不是 `false`）的元素或 `[data-oc-interactive]` 上時 script 完全不動（不擋預設、不擋傳遞、不 pick），頁面上留著選取也一樣（點在控制項裡的 click 不可能是從外面拖進來的選取結尾），`<details>` 照常開合、頁面自己的 handler 照常跑；只算夾在點擊目標與標記位置之間的控制項——控制項包住標記位置、或標記位置本身就是控制項，照舊 pick；連結比控制項更靠近點擊目標時照連結的規則走。頁面沒送 `ready`（沒貼 script）時清單空白處只提「對整份文件加註解」。頁面那一半是 `cli/ocagent/doc_comments_snippet.html`，`ocagent upload --help` 原樣印出、overlay 的測試原樣執行，改協定兩邊一起改。面板最上面的「對整份文件加註解」對所有文件都在，存成 `kind: "document"`。呼叫端要傳 `docComments`（收件人＋任務產物資訊）；沒傳就沒有「註解」鈕。收件人由開啟的那個面決定、overlay 不猜（owner：「從哪邊開，就是回在哪個聊天室」）：聊天室裡的附件列、圖庫與訊息本文連結都回給這個聊天室的對象——包括別的成員寄給他、出現在他串裡的訊息，不是寄件人；請示卡裡的連結與它的提問／回答附件回給開卡人；任務卡裡的連結與任務產物回給負責人。收件人的 roster 是四態，聊天室、請示卡與任務卡都由 `lib/docComments.ts` 的 `docCommentRecipient` 判（owner 與空 id 回 null；listed 由各面自己的名冊給，任務卡是 members 加 live workers）：收件人是 server 蓋的身分（system、`hook:`、`sched:`，見 `lib/syntheticSender.ts`）是 not-member，顯示「不是成員寄出的」而不是「已離開」；live 名冊（members 或 live 外包 workers）查得到是 active；名冊還沒載完（呼叫端的 rosterSettled 為 false）是 pending——送出鈕停用但不說對方已離開，因為查不到可能只是還沒到；載完仍查不到才是 left、顯示原因。送出的本文格式由 `lib/docComments.ts` 的 `formatDocCommentMessage` 獨占——它是給 AI 讀的固定格式，不走 i18n、不讓主題用詞覆寫；引言要寫在清單項的續行，因為 Markdown.tsx 把清單項第一行當 inline 讀，寫在第一行的 `>` 不會變成引言。註解續行開頭的區塊符號（`>`、`#`、`-`/`*`/`+`、`1.`、fence、`---`）與檔名裡的 `\`、`[`、`]`、反引號都以反斜線跳脫，Markdown.tsx 照 CommonMark 把反斜線後的 ASCII 標點當字面字元，否則註解裡的一行 `> …` 或 `2. 原文：` 會畫成另一段原文或另一項。文字註解在知道位置時多兩行：`N. Where: line 42`／`lines 57–59`（原始檔的行號，HTML 是 `of the HTML source`），`Original:` 移到續行；引言後一行 `Context:` 是前後各約 40 字、選取以【】包住、空白收成一格、被截的那端加 `…`（頁面給的字照位置 label 的規則跳脫）。兩樣都不知道的（舊草稿、舊 script 的頁面）逐字是原本的 `N. Original:` 形狀。圖片、位置、整份文件的註解只有一行 `N. Where: …`、沒有 `Original:` 與引言（owner 核可：每則的位置都在 `Where:` 那一行）：圖片是 `image [alt 或檔名](src)`，markdown 文件裡點的圖前面加 `line 8, `；位置是 `block "label" (#id)`，原始檔裡剛好一個標籤帶這個 id 時前面加 `line 42 of the HTML source, `；整份文件是 `whole document`。行號只在對得上時給：markdown 靠 `Markdown` 的 `markSourceLines`（預設關，只有這個 overlay 打開，各區塊帶 `data-src-line`）；選取在一個區塊內時，把該區塊的原始行拿掉 renderer 當結構吃掉的記號（blockquote 每一行的 `>`、清單項第一行的清單記號；別處的 `*`、`-`、`1.` 是畫面上的字，不拿）再去空白，跟畫面上的區塊文字逐字相同才縮到畫面上第幾次出現的那一處所在的行，否則報整個區塊——行內標記、跳脫字元、連結網址會讓原始行裡多出畫面上沒有的字，照次數對會指到網址那一行；從每一行行首連續拿記號會拿到畫面上的字，兩邊字串碰巧相同時行號會錯。跨區塊報首區塊起到末區塊止。純文字與 YAML 的 `<pre>` 就是原文，數換行；JSON、XML、CSV 畫面不是原始行，只給 Context。有單獨 CR 換行的檔案（編輯器把它算一行，renderer 與這裡的行數不算）不給行號。HTML 在送出時才讀原始檔（讀不到就只給 Context、照樣送出）：整份原始檔掃一次，去掉標籤、跳過頁面 script 也讀不到的區域（註解、`<head>`、`<title>`、`<script>`、`<style>`、`<noscript>`、`<template>`），得到頁面文字與每個字在原始檔的位置——不先切視窗，data: URI 圖片整個在標籤裡、不影響前後文；在這份文字裡（空白不算）選取字前後各約 12 字跟 `before`／`after` 對得上的剛好一處才給行號，頁面回報空字串的那一側要剛好是開頭或結尾；註解、標籤或上述元素沒有閉合時不給行號。選取字被標籤切開或寫成 entity 仍找得到：entity 用瀏覽器自己的解碼（textarea），跟頁面顯示的字相同，`&nbsp;` 解成空白、比對時不算。掃描是手寫的線性掃描、不用 regex 比對整個標籤：沒加引號、數百萬字的屬性值（未加引號的 data: URI 圖片）會讓 regex 爆堆疊；引號只有緊接在 `=`（中間可有空白）之後才開始一段屬性值，跟瀏覽器的 tokenizer 相同——沒加引號的值裡的 `'`（`title=Don't`）當成引號會吞掉後面的標籤與字；一次送出的多則註解（含位置註解）共用一次讀檔與掃描，掃描或比對拋例外時那幾則不給行號、照樣送出。位置註解的行號：同一次掃描記下每個開始標籤（註解與上述隱藏元素裡的不算）的 `data-oc-anchor`，用瀏覽器自己的 parser（inert 的 template）讀屬性，entity 與引號跟頁面 script 讀到的相同；剛好一個標籤等於這個 id、而且瀏覽器自己的 parser（DOMParser，不跑 script、不載入；scripting 關著，noscript 裡的也成了元素、也算）讀整份原始檔也剛好一個元素等於這個 id，才給那個標籤 `<` 所在的行；零個（頁面 script 加的）、兩個以上（分不出點的是哪個）或兩邊數目不同（掃描讀法跟瀏覽器不同的地方，例如瀏覽器提早結束的 head、textarea 裡的字）不給。行號不存進草稿，每次送出時重找，舊草稿照樣送。頁面自己的 script 增刪改的字不在原始檔裡：script 刪掉了一份前後文相同的同一段字時，行號可能是被刪的那一處。從聊天訊息（附件列、訊息本文連結、圖庫、放大閱讀、看原訊息）或帶聊天訊息 id 的請示卡打開的，`DocCommentTarget.replyTo` 帶那則訊息 id，送出時引用回覆它；任務產物、任務卡、請示頁的摘要列沒有訊息 id，不帶。送出成功只從草稿刪掉送出的那幾則（依 id），另一個開著的同份文件在送出途中加的註解要留著。標色用 CSS Custom Highlight API，不改 Markdown 畫出來的 DOM（React 還管著那些節點）；圖片註解（`kind: "image"`，存 alt 與 src）例外地由 effect 在 `<img>` 上設 `data-doc-comment`——React 沒有 render 那個屬性，reconcile 不會動它，cleanup 會拿掉。存下的 src 是文件寫的位址：同源就去 host、去掉 authedAttachmentUrl 加的 `?token=`（會進聊天訊息）；送出時 `Where:` 行寫 `image [alt 或檔名](src)`，alt 走檔名同一套 escapeLinkText——放在連結文字裡，因為 Markdown.tsx 在連結外不認反斜線跳脫的 `[`。圖片的行號在點圖時從 `<img>` 自己的 `data-src-line` 取（markdown 的區塊圖片獨佔一行，`markSourceLines` 開著時 renderer 給它那一行）並存進草稿；沒有這個屬性（非 markdown、舊草稿）就不寫行號。找原文時忽略空白，因為選取文字在區塊之間帶換行、DOM 文字節點沒有；文字文件的註解存下選到的是第幾次出現（`occurrence`，同一套忽略空白的掃法），標色標那一次，舊草稿沒有這欄就標第一次。位置註解送出時 `Where:` 行寫 `block "label" (#id)`，label 與 id 是頁面給的字，空白收成一格，`\`、`[`、`]`、反引號、`*`、`_`、`<`、`>` 與 URL scheme 後的 `:` 都以反斜線跳脫，label 裡的 `"` 也以反斜線跳脫（否則會提早結束引號），送出的訊息裡不會變成粗體、程式碼、連結或自動連結，引號也不會被拆開；畫面上只當純文字。頁面送來的 `pick` 遇到正在寫、已有字的註解，或改到一半的舊註解就忽略：頁面可以自己送，換了框會讓打到或說到一半的字接到別的位置。寫到一半的字不會不見：按「加註解」、按另一則的鉛筆、送出、離開註解模式、關掉文件都先把開著的框存進清單（`withOpenBoxes`），只有「取消」與 Esc 丟掉；空白的框不留東西。卸載時存的那次要從 localStorage 讀回清單再併，不能用元件手上的，否則剛送出的會被寫回去。每一則新註解換一個新的 `<textarea>`（key 是它的 id），還沒辨識完的語音才不會落進下一則。輸入框的 focus 在點擊裡以 `flushSync` 之後做，iOS 才會跳鍵盤。Enter 儲存走 `lib/composerKeys.ts`，跟聊天輸入框同一套。草稿存 localStorage（以附件 id 為鍵，讀寫都包 try/catch）；沒有 kind 的一則就是文字註解，那也是舊版存的形狀，讀取不能要求它帶 kind。註解面板以 attachmentId 為 key：pager 換到另一份時整個重掛，否則上一份的註解會出現在下一份、存進下一份的草稿、掛在下一份的連結下送出。

註解泡泡（只有文字文件的註解模式、只算草稿裡還沒送出的）：Highlight 不能點，所以泡泡是 DocComments 以 portal 放進 bodyRef（文件的捲動容器）的絕對定位 `<button>`，跟著內文一起捲。同一段原文（定位到同一個 Range）或同一張圖的註解合成一顆，多則時顯示數字；數字走 `data-count` 的 `::after`、圖示是 svg——bodyRef 裡不能多出文字節點，否則 `locateExcerpt` 會把泡泡上的數字當成原文、選取也會帶進去。文字泡泡放在註解模式下 body 多出的右側留白（md-preview.css 的 `padding-right`），垂直對齊原文最後一行（`getClientRects` 最後一個有寬度的框），兩顆會重疊時往下錯開——錯開要照量到的位置由上往下走，不是照清單（加註解的先後）順序，否則先註解下段、再註解上段時上段的泡泡會被推到下段旁邊；圖片泡泡在圖片右上角。位置在註解變動、視窗 resize 與 ResizeObserver（body 與它的內容）時重算；圖片晚於文字載入、把下面的段落往下推時，只有 ResizeObserver 會觸發。泡泡的名稱帶那段原文的前 20 字（多則時是則數），螢幕報讀才分得出哪顆是哪段。點泡泡：手機上註解清單收合時先展開（收合鈕只在 720px 以下出現，`aria-controls` 指向清單；按「加註解」也要先展開，因為輸入框在清單裡），清單捲到那顆泡泡的第一則、焦點移到那則的原文鈕，並加 `doc-comments__item--flash` 1.5 秒；點清單上一則的原文：文件捲到那段原文（第二個 Highlight `oc-doc-comment-focus`，priority 1）或那張圖（`data-doc-comment-focus`），同樣 1.5 秒。找不到原文的那一則沒有跳轉鈕。

### 附件連結

訊息本文裡指向單一附件的同源連結（`/api/chat/attachment/att-<12hex>`，query 不看，例如文件註解訊息的開頭與圖片引言）由 `AttachmentModalHost`（App 根，跟 `DiffModalHost` 同一個模式：context 在 `hooks/useAttachmentOpener.tsx`，沒有 provider 就是普通連結）在原頁以 url 模式開這個 overlay。與比較連結不同，**所有點擊都攔**（含 ⌘/ctrl/shift 與中鍵）：serve route 要 token，新分頁一定 401，而 token 不能寫進 href 或網址列；只剩右鍵選單的「在新分頁開啟」攔不到。連結本身沒有 mime／檔名，也沒有回附件 metadata 的 route：型態先用 `attachmentMimeForName(連結文字)` 判（跟 server 同一張副檔名表）；判不出可預覽的型態（圖片引言的連結文字是 alt，常常沒有副檔名）就對 serve route 送 HEAD（Go ServeMux 的 `GET` pattern 也接 HEAD，token 只在請求裡），等回應時 overlay 以 `typePending` 顯示載入中、不 fetch 內容，回應的 Content-Type 決定型態；HEAD 失敗才是「無法預覽」加下載。連結本身答不出收件人，由畫出連結的那個面以同檔的 `AttachmentLinkCommentsContext` 提供，開啟請求帶著它、host 轉成 overlay 的 docComments：ChatArea 包住訊息本文、放大閱讀與看原訊息給聊天室對象；請示卡（`ReplyCardBody.tsx` 的 `ReplyCardLinkComments`，聊天內嵌、任務步驟內嵌、請示卡頁三處共用，卡上的提問／回答附件列也讀它）給開卡人；TaskCard 整張給負責人。最內層的 provider 勝出，所以任務卡裡的請示卡回給開卡人；請示卡一律自己提供（解不出開卡人就是 null），不繼承外層。沒有 provider 或值為 null（續接摘要、使用說明、未指派的任務、開卡人是 owner）就是唯讀閱覽。收件人的 roster 狀態要跟著名冊即時變（名冊載完、對方離開時送出鈕跟著變）：opener 回傳一個 refresher，連結在 context 值變動時呼叫它，host 只更新還是同一次開啟的那份、值相同就不動；docComments 不放進觸發型態探測的 state，否則每次名冊變動都會重送 HEAD。型態還在問（`typePending`）時沒有註解鈕。從連結與從附件列打開同一份附件是同一份草稿（鍵是附件 id）。

### 刪除與已刪除的檔案

刪除附件只有 `AttachmentDeleteDialog` 一個視窗：先問 server 檔案出現在哪裡，問到之前不能刪；兩個入口（預覽標題列、圖庫的「選取」）都開它。預覽標題列的「刪除檔案」要呼叫端傳 `canDelete`：聊天、請示卡、任務產物、圖庫與內文連結都傳；收藏的頁面不傳，收藏的檔案只能在收藏刪。

列出已存檔案的地方，遇到 `deleted` 一律畫 `DeletedFile`（檔名、「檔案已刪除 · M/D 前可復原」、復原），不畫縮圖、不能打開。M/D 是期限那一刻的當地日期，「前」不含當天，所以那句話說的時間內一定還能復原。期限到了不會有任何事件，`DeletedFile` 靠自己的時鐘收掉按鈕。會跟著 chat／reply_card／task 事件重讀的畫面，復原後不用另外處理（已回覆或已過期的請示卡、請示頁上打開的卡，平常不隨事件重讀，靠 `cardFilesMayHaveChanged` 認出點名自己的事件）；不會重讀的（產物版本閱讀器、續接摘要、內文連結）要傳 `onRestored` 自己重讀。檔案刪除或復原時，每個聊天室只收到一個 `chat` 事件，`filesChangedIn` 點名是哪幾則訊息：`useChat` 只重讀手上有的那幾列，不重讀最新一頁與已讀，也不算未讀變動。

內文連結本身不知道檔案被刪：讀不到時由 `AttachmentModalHost` 問 `listAttachmentUses`，不要拿 404 的文字判斷。

## Esc 分層

只有 lib/escapeLayers.ts 綁 window keydown。useEscapeLayer(onEscape, ref, active) 以 DOM 包含關係找最內層；互不包含的面以後註冊者為 tie-break。被包住的面一定傳自己的 root ref，關閉中的常駐面以 active=false 退出。

InstantHint（含 ⓘ）也是一層，以觸發點為 ref：提示開著時 Esc 只收提示，再按一次才輪到它所在的對話框。document 上的 keydown 也不要綁。`HintLayer` 的提示（`data-hint`）不佔層：Esc 照常交給對話框，提示靠 `onEscapePressed` 跟著關。

層內要吞 Esc 就在 handler 判斷；input 自己的 Escape handler 也要 preventDefault，否則取消編輯會再關掉宿主面。這套 layer 不是 focus trap；不要在每個 modal 另綁 window listener。

## DocCard

DocCard 是設定頁可編輯長文件的共用外殼：標題、字數、版本入口、超上限阻擋、儲存確認與錯誤列；body 由 renderBody 提供。BootDocPage 使用它但保持唯讀，不能長回自己的 editor。新能力一律 optional，不傳就保留既有 caller 行為；不要加回已退場的 above、factoryReset、boot-doc.css 或 reset 分支。還原只在版本紀錄的預設內容列提供；版本紀錄是閱讀模式下鉛筆後面的圖示，編輯中不畫。

`doc.readOnlyHead` 是文件本身帶的唯讀上半，由 DocCard 畫在編輯框上方（編輯中也留著），不經 renderBody —— BootDocPage 不准提到那個 prop，它的測試會 grep 原始碼。沒有 readOnlyHead 的文件行為完全不變。

編輯框裝的是**可以編輯的那一半**，送出的也是它；boot document 的唯讀上半在 wire 上沒有欄位，前端沒有辦法送。字數與 cap 判的是**存下來的整份**：`usage.size` 減掉編輯框實際裝著的那段字數，就是草稿沒有涵蓋的那一半，要加回去，所以編輯框只裝半份時螢幕上的數字仍然是 server 會拿去判的那個。編輯中字數讀 draft，超上限在送出前擋下，server 失敗顯示原話。沒有上限的文件（使用者自訂）不傳 `usage.cap`：標題列只顯示字數，存檔不受長度阻擋。

🔴 **上面那句「送出前擋下、失敗顯示原話」只對 DocCard 成立，對任務手冊那張卡是假的（T-100）。** 那張卡走的是 `DocUsage`，**只借了讀數，沒有借前置阻擋**：`TaskManualsPage` 的 `saveError` 是**布林值**、server 的訊息進 `console.warn`，畫面只給一句固定的「儲存失敗，請稍後重試」——而超上限重試多少次都不會成功。對照組是 DocCard：它有 `overCap`、送出鈕會 `disabled`，而且另外畫一列說出被拒的理由。讀數這一側也不會提醒：`DocUsage` 的 className 恆為 `doc-card__usage`，**超上限不換樣式**，所以「18001 / 18000」就這樣走過去。**這是刻意留著的缺口，不是還沒做完**（本包只補讀數，不改存檔行為）。⇒ **在那張卡上不要把這條規則讀成「已經有人擋住了」**；要改那條路徑請回頭讀 `DocUsage.tsx` 檔頭。

🔴 **那段計算不在 DocCard 裡（T-100 起）**：它是 `api/docCap.ts` 的 `shownDocSize`，DocCard 與任務手冊編輯器共用的 `DocUsage` 都呼叫同一支。收成一支的理由是它會**在一邊悄悄算錯**——一邊讀草稿、另一邊讀已存檔字數，兩個數字都長得像對的。要改讀數的算法就改那一支，不要在任一個呼叫端補一份。

樣式（`.doc-card__usage`）由 settings.css 擁有。**任務手冊的 SOP 現在也用它**（透過 `DocUsage`），Insight 仍走 member-detail.css 的 `.mp-insight__size`、且只顯示**已存檔**字數（打字當下不會動），不要順手改。
⚠️ 這個 class 有 `white-space: nowrap`，不是裝飾：任務手冊第三塊的標題列是一條會收縮的 flex 行，390px 下實測把「15796 / 18000」擠成三行。護欄在 `visual-guards/manual-doc-usage.ct.spec.tsx`，jsdom 看不到。

## 差異呈現

lineDiff 只負責行結構，wordDiff 只負責相鄰取代列的 token，DiffView 只負責畫面。DiffView 永遠 render 完整 result.rows，不讀 hunks、不畫 @@；options 只暴露它真正擁有的 maxLines。相同版本與過大版本要是兩種不同空態，過大態要報行數。

token 標亮只在兩側有共同非空白 token 時做，每側有上限；顏色由真瀏覽器守衛驗，jsdom 只驗 tint 的結構位置。

## 分享鈕與比較的對外連結

一份比較有兩種網址：沒有簽章的內部連結要登入才打得開，帶 `?sig=` 的對外連結誰都打得開。簽章只由 server 現鑄（`GET /api/diff/share-link`），而且只有 Owner 能鑄：兩支 mint route 的 floor 都是 owner、不在 MCP 上，成員與 `ocagent diff` 只做內部連結（owner 裁定 rc-30d61cdbd301）。回的是 server-relative path，由瀏覽器補 origin——跟附件分享連結同一套 `lib/shareLink.ts`。呼叫端手上原本的 `sig` 一律不回送：簽章是這個呼叫的產出，不是輸入。

檔案（overlay url 模式，要有 attachmentId）與比較（overlay 的 diffParams 模式、未簽章的 /diff 獨立頁）的分享只有一個控制項：`ShareLinkButton`。標題列一顆分享箭頭圖示鈕（`ShareArrowIcon`，照 owner 選的樣式手畫，不是 lucide，別換回 share-2）（沿用宿主的圖示鈕 class，跟旁邊的圖示同大小），按了開一個小視窗：標題「分享「名稱」」、右上 ✕、一行「任何取得此連結的人皆可檢視，無須登入。」、唯讀的連結欄（過長以…截斷）、連結欄右邊兩顆同高的圖示鈕：複製（「複製連結」→ 打勾與「已複製」，字在讀名、提示與給報讀的 `role="status"`）與 QR Code；下面沒有按鈕列。視窗的底與外框是 `confirm-modal` 的 class、標題列自己畫（跟頭像設定的 `AvatarSettingsDialog` 同一種做法），不用 ConfirmModal 元件：它的按鈕在下面一排，這裡兩頁都用 ✕ 關（owner）。開窗就鑄連結，讓按複製時 writeText 落在點擊裡（Safari 不接受 await 之後的剪貼簿寫入）；複製早於鑄好就等那一次鑄造。鑄造失敗是「無法產生連結」、剪貼簿失敗是「複製連結失敗」，不可以退回閒置的樣子；再按複製會重鑄。視窗畫在按鈕旁、沒有 portal：留在 `.md-preview` 的 DOM 裡，Esc 由最內層的它收（overlay 不關），產物 popover 的 click-outside 也認得它。關閉後 focus 回到分享圖示。沒有到期選項，連結跟著簽章金鑰走（見 lib/shareLink.ts）。不要為某一個面另做一份「複製分享連結」。

QR Code 圖示把同一個視窗的內容換掉（不是疊第二個視窗）：左上返回箭頭、同一個標題（最多兩行）、右上 ✕、一個大的 QR Code，內容就是連結欄裡的連結；沒有說明、連結、按鈕列或其他文字（owner：「不要一堆解釋」）。返回回到連結、focus 在 QR Code 圖示；兩頁的 ✕、Esc、點視窗外面都整個關掉。連結還沒鑄好或鑄造失敗時圖示停用；連結超過 331 字元（`QR_MAX_LINK_LENGTH`，由來寫在它上面）時沒有圖示，也不說明。站台網址是 localhost 或 127.0.0.1 時手機掃了也打不開，所以也沒有圖示，說明那一行是「此連結僅能在這台電腦上開啟。」。QR Code 最寬 320px，每格是整數 px、至少 3px（`share-link.css`）。

CT `share-link-dialog` 在 320／390／1440 中英以長檔名量：頁面與視窗都沒有橫向捲動、標題換行、連結欄截斷、複製與 QR Code 圖示跟連結欄同高、分享圖示與旁邊的圖示同大小；✕ 在兩頁都在右上、不被標題壓到；在 320×568／390×844／844×390／1440×900 以長檔名、一般與最大的 QR Code 量：整個 QR Code 頁不必捲動就全看得到、每格整數 px。

**這個控制項只畫在「確定有 session」的地方**，因為 mint route 要 owner 授權：studio 裡的 modal 是結構性的（`DiffModalHost` 在 AuthGate 內，獨立頁不掛這個 overlay）；獨立頁以 `params.sig === undefined` 當閘——main.tsx 把帶簽章的網址掛在 AuthGate 之前，那位讀者可能根本沒有帳號，不能給他一個按了會失敗、又能重鑄連結的按鈕。

## 產物版本閱讀器

TaskArtifactVersionsModal 是任務產物「被換過幾次、換掉的是什麼」的唯一讀面；內容分頁經 `VersionContent` 走 ContentView（md 渲染、JSON/XML 縮排、CSV 表格、HTML 以那一版自己的分享連結開 frame），讀取在 `hooks/useVersionPayload.ts`，收藏的版本紀錄共用同一支，形狀沿用 DocumentHistoryModal（左版本清單、右內容／差異），由產物列在 versionCount > 1 時的版本紀錄圖示（`HistoryIconButton`）開啟。它 portal 到 document.body，所以產物 popover 的 click-outside 述詞要認得它的 root，跟 .md-preview 同一格。

「目前版本」一律在開啟時向 server 讀（listTaskArtifacts——T-92 之後 getTask 只回 artifact_count，一列都不回，拿不到版本讀面要的 kind／url／mime），不得改讀 popover 手上的 SSE 快取——差異說的話必須等於伺服器現在的狀態，這條與文件閱讀器同一條判準。server 說產物已不在任務上就照實講，不拿手上最後知道的那份當現況。

差異依產物型態分三種畫面，不是一種畫面留三個洞：兩份文字餵共用的 DiffView（不新刻比對元件、不改 DiffView／lineDiff，要放寬上限只能由呼叫端傳 DiffViewOptions.maxLines）；圖片與非文字檔改成前後切換；連結列出舊網址與新網址。

「這份 bytes 是不是文字」問的是回應本身的 Content-Type，不是產物列上的 mime——列上的 mime 與 bytes 的 content type 是兩句話，讀的是後者；尤其不可拿 live 產物的 mime 去判某一版，那是另一個版本的事實。不是文字的回應不讀 body。

版本 wire 的 `url`／`mime`／`filename`／`is_image` 都由 server 從那一版自己的 blob 解出，跟 live 產物走同一條解析：file/image 版本的 `url` 是 blob 端點；link 版本的 `url` 是從它自己的 `text/uri-list` blob 讀出來的目標。兩張產物表的 `url` 欄都已被 00086 移除（T-92），沒有欄可抄——當年照抄那一欄（對 file/image 是空字串）會讓每個檔案版本在前端讀成 gone。

🔴 但 mime 不是唯一判準：`text/*` 是文字、`image/*` 是圖片，兩者皆非時再看檔名副檔名，命中一份封閉的文字副檔名清單就當文字讀。副檔名要從哪裡拿，兩側不對稱：版本的 `filename` 由 wire 從它自己的 attachment_id 解出，是那一版自己的事實；live 產物在 T-92 之後**沒有 filename 欄**，而它的 `name` 是**作者寫的標題**（`artifactDisplayName` 第一順位就回 stored name，T-92 又讓寫入必填），常態上根本沒有副檔名——只讀 `name` 會讓一份 `.md` 報告的 live 側判成 opaque，差異分頁整個消失。所以 live 側的檔名改從**下載回應自己的 `Content-Disposition`** 取（`filename*=UTF-8''…` 優先、`filename="…"` 次之；那個 header 是 server 對每個非圖片附件都會寫的），兩邊任一看起來是文字就當文字。清單本身仍是封閉的，不因此放寬。理由是 agent 上傳的報告回來是 `application/octet-stream`——那是上傳端「不知道」，不是「這是二進位」；只信 mime 會把報告、log、spec 這些最常見的產物全部推去前後切換，永遠 diff 不到。清單是封閉的，不在清單上的仍然不讀 body。

沒有還原面，server 也沒有還原動詞；舊版要回來是往前 replace。它還留著左清單、右內容的 split 外殼（含可選的「目前版本」列與「已不在任務上」狀態），沒有改成下面那個清單→閱讀的視窗。

## 收藏版本紀錄

SharedDocVersionsModal 用的是文件版本紀錄的同一個視窗（`HistoryWindow.tsx`：`HistoryListWindow` 清單、`HistoryReaderWindow` 閱讀；DocumentHistoryEntry／DocumentHistoryModal 也從這裡畫）。清單列保留的舊版本；點一版：內容預設、右上角切逐行差異（兩邊都是文字才有）、底部 返回版本列表／還原。還原一律經 ConfirmModal，失敗顯示 server 的原話、兩層都不關，進行中 Esc 與背景點擊無效。圖片版本只顯示圖與檔名、沒有差異；連結版本列出那一版與目前的網址。「目前」在開啟時向 server 讀。
