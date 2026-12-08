# frontend/ — React SPA

進入 frontend/ 時 nested-load。本檔只放前端共通路由與驗證；repo-wide 憲章見根目錄 AGENTS.md。

## path-scoped 規則

細規則在 frontend/.claude/rules/，依主題拆成七份。每份都必須保留 paths frontmatter。

- paths 的 glob 相對 rules 檔所在的 frontend/ 目錄；寫 src/...，不要寫 frontend/src/...。
- 漏掉 paths 會變成無條件全域載入；glob 太窄或 base 寫錯會讓真正需要它的人完全看不到規則，而且不會警告。
- 判不準時往寬寫；新增規則先檢查實際 source path 能命中。

| 規則檔 | 主要不變量 |
|---|---|
| data-layer.md | API seam、錯誤 envelope、SSE reconcile、共享 settings snapshot |
| presence-and-badges.md | presence 視覺映射、未讀 badge、自報 telemetry、機器時效 |
| chat-and-reply-cards.md | 排程 custom、聊天跳轉、composer、回覆卡與任務跳轉 |
| tasks-and-outsource.md | 任務篩選/錨點、TaskCard、外包面板、任務手冊 |
| overlays-and-modals.md | 全幅閱覽、Esc 分層、DocCard、差異呈現 |
| css-layout-traps.md | 長 token、nowrap、浮層邊界、CSS ownership、lazy fetch、動作列 |
| theming-and-i18n.md | 首設與設定、i18n、主題包、用詞編輯、內建主題來源、應景主題、依時間切換主題、pre-paint |

各規則檔只留讀碼才能知道的契約與護欄；事故日記、票號、一次性量測、mutant 數字與過時清單不在這裡。

## verify

純前端 UI 改動的本機順序是 headless build → preview:4173 → Playwright。開 PR 後，以雲端那一輪全綠作為可合併判準；不上 production 驗證。Monitor.tsx 的 mock 是純前端資料，不代表 telemetry backend。

每個工作樹各自 `npm ci`，不要用符號連結共用別的工作樹的 `node_modules`：`npm ci`（`make build-frontend-deps`，多個檢查會先跑它）會沿著連結把對方那份整個清空。

Playwright CT 的 story 檔只匯出被 mount 的元件，spec 要讀的資料另放一個模組。Playwright 會改寫 `mount()` 碰到的匯入；spec 從同一個模組同時 import 元件與一般值時，產生的登錄檔會把同一個名字宣告兩次，建置失敗（`Identifier '…' has already been declared`），訊息卻接著 `No tests found`，看起來像找不到測試，清 `.cache` 也沒用。spec 要比對的原字串也不要從 DOM 抓回來：`innerText` 會把 TAB 正規化成空格，比對會跟自己吻合。
