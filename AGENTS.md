# officraft — builder AGENTS.md

This file is read by coding agents (Claude Code, Codex) working in this repo.

⚠️ Claude Code skips every AGENTS.md in a session, silently, when any CLAUDE.md, CLAUDE.local.md or .claude/CLAUDE.md exists in the working directory or any directory above it (including outside the repo; the user-wide ~/.claude/CLAUDE.md does not count). Do not add any of those files anywhere in this repo, and check the machine's parent directories when an agent seems to ignore these rules.

## 讀法與範圍

這份檔案只放 repo-wide、讀碼不一定看得出的不變量與工作邊界。`server/`、`cli/`、`frontend/`、`conformance/`、`e2e_test/` 的域內規則，讀各自的 `AGENTS.md`；`frontend/.claude/rules/` 的規則依 `paths:` 條件載入。不要把域內細節或會頻繁變動的清單複製到這裡。

`.claude/rules/` 與 `paths:` 是既定的隨需載入邊界；`@import` 不會節省 context，不要用另一套拆檔方式取代它。

## 核心不變量

1. **乾淨身分、不借權**：agent 與 warden 只用自己的 scope token；owner token 不外借，warden 不代辦 agent 的個人行為。遇到向上借權或繞過治理 choke 的設計，停下並對齊 owner。

2. **參考邊界**：身分、auth、scope、治理面對齊 vibe-clicking 的成熟行為；presence／lifecycle 依 officraft 的 state model，不要把兩套模型混成一套。

3. **狀態來源分層**：`desired_state`、角色、機器意圖等 durable intent 存在 DB；online 是 member 或 warden 自己持有的 live SSE 連線 projection，不能從 DB flag、別人的回報、session 或 pid 推算。`waking`／`stopping` 是由連線事實與時間錨點衍生的狀態。

   member 與 warden 使用同一套 online 判定；member 的起停決策留在 server，warden 是執行手。`presence_state()` 是唯一的 lifecycle→visual 衍生入口，不要在畫面或另一個 service 再造一份。現在沒有自動 relocate；換機器要依明確的下線、改意圖、再上線流程處理。權威細節在 `docs/design/state-model.md`。

4. **授權單一化**：caller 身分永遠取自 verified token 的 `sub`；`member_id`／`agent_id` 只表示 target，不能表示 caller。principal 由單一 resolver 分類，路由在 `server/ocserverd/routes.go` 宣告最低 `requires`，不得由各 handler 各自猜權限。

   owner 與 admin agent 才能做治理操作；普通 agent 只能做被授權的自身操作。per-role 文件（Insight）的 self-role 寫入與跨 role 寫入依同一授權模型，沒有 role 的 worker 不能藉空字串取得寫入權；read 不因 caller 是誰而放寬。warden 不是治理 principal。每條 route 都要在註冊時通過 boot-time fail-closed assertion；漏寫或寫未知 floor 不能靠「目前沒有 agent 知道這條路」當安全邊界。

   - **同一事實的複本檢查(開發)**:改動一段敘述或契約前,先找**同一事實在樹上的其他表示**(生成物、schema、DTO、測試、seed 或對外文件);修一份不等於修好事實。能選 canonical source 就讓其他位置指向它;必須保留拷貝時,在**同一個 commit** 更新並從各讀者入口驗證。⚠️ **會漂移的量(份數、編號、清單、版本)不要寫進文字**——那一格的規則本體是下面的〈文件鐵律〉,本條不重述、不摘要。

9. **reviewer code-hygiene checklist(每次 land-flow review 必查)**:review 一個 land 前,除既有 §7 manifest 審查外,逐條過這七點——(a) 有無**該清而沒清的 legacy 碼 / 過時 doc** 被留下?(b) 本次改動有無**建在過時或錯誤的概念**上(疊在已漂移的碼/doc 之上)?(c) 動到的碼,其 **context doc 有沒有隨碼同一波更新**(§6)?**特別地:凡動到 agent 互動面(MCP 工具、`ocagent` CLI、agent 要照做的流程),`seeds/`(global context)必須同一批更新**——agent 只知道 seed 教的做法,seed 不更新=新能力對全 fleet 隱形(owner 定調 2026-07-12;反例:attachment 送端 land 了、seed 卻還教舊法)?(d) 一旦發現 **doc↔碼 misalignment** → 照 §6 的關鍵護欄辦(不自裁就是開卡問 owner;開卡見 `seeds/system_interaction.md` §2.2),不自裁哪個對。 <!-- defers-to: rule:conflicting-authorities@6a56076a857f -->(e) 這次的改動有沒有在文件裡新增、或原封留下一份**「有哪些閘 / 哪些跑在哪」的列舉**?照下面〈文件鐵律〉辦。(f) 改動一段敘述或契約時,問**同一事實是否在別處還有表示**(生成物、schema、DTO、測試、seed、對外文件);若有,確認 canonical source 與其他讀者的指向/同步都在本次變更內(§6)。(g) 新增或改動的註解是否符合下面〈註解〉;只是重述程式的註解 = 擋下。人眼 review 是判準,不新增掃描型守衛。任何一點不過 = 擋下、align 清楚再放行。

5. **token 權威在 server**：server 決定要起哪個 member、mint 該 member 的 token，並在派工時交給 warden；warden 與 agent 都不 mint、不自 bootstrap、不自行決定 auth。過渡中的 pull bootstrap 程式碼不是設計目標，先讀相關 spec 再改。

6. **context 跟碼共存**：描述設計意圖的文件與程式碼一起更新；刪 legacy code 時同步處理其 context。doc 與 code 不一致時，不得直接假定 doc 過時；先查 authoritative source，必要時請 owner 決定。

7. **完整 manifest**：push 前逐一審 `git diff --stat`／`git show --stat` 的新增、刪除、移動檔案；任何說不出必要性的檔案都要停下查清。這道人工檢查防的是預期檔以外的密鑰、暫存物或 scratchpad 跟著一起上遠端；path denylist 與 secrets scan 是硬防線，人眼審 manifest 仍是第一道。

8. **正職與外包同一套**：功能、邏輯與畫面預設正職與外包相同；只有機制上做不到或會出錯時才區分，並寫明理由（「外包很快會離開、用處較小」不算理由；已離開名冊的成員不在此限）。兩邊共用的判斷只能有一份程式、兩邊都呼叫它；資料表、鎖、寫回、發布這類確實不同的存取可以分開。只把兩份判斷改成一致、再用並排測試保證結果相同，不算共用，也不拆成之後再合；交件前要說得出哪幾處真的是同一段、哪幾處只是判斷一致。

## Repo-wide 約定

- 可執行／可 import 單元的 folder、Go module／package、binary 名稱保持同名。`ocagent` 呼叫 shim 與 `com.officraft.ocwarden` launchd label 是另外兩個介面契約，改動需同步處理 host 端。
- 新 server endpoint 走 `RouteSpec` table-driven 路由，包含 handler 與 test；wire 變更遵守下面的 spec-first 流程。
- 對外 DTO 新增欄位預設 optional，避免破壞既有 client；需要破壞相容時先找 Seth／owner 對齊。之後還會加項目的分類（例如磁碟用量分項）做成「代號＋數值」的清單，加項目只改產生資料的一端、不改 spec；前端替認得的代號補名稱與顏色，不認得的照原文顯示。分類確定不會再變才用固定欄位。
- 狀態與動作的命名，要讓讀者光看名字就知道狀態轉到哪裡、由誰造成：動作名＝它造成的狀態（`mark_task_done`），中間狀態名＝它的下一站（`ready_for_done`）。同一個字不在兩個層級表示不同的事；改名時舊名直接移除，不與新名並存。
- 加密通道的密碼加入用 `github.com/bytemare/opaque`。它與它帶進來的密碼學套件（bytemare 的 `ecc`、`hash`、`hash2curve`、`ksf`、`secp256k1`，`github.com/gtank/ristretto255`、`filippo.io/edwards25519`、`filippo.io/nistec`）在 `server/ocserverd` 與 `frontend/channelwasm` 兩份 `go.mod` 都停在寫下的同一個版本：要升級，先讓 Owner 看過新舊版本原始碼的差異並同意，才兩份一起改；不接受自動升級，也不跟著別的相依順手一起升。這幾個套件也可能被別的相依要求（例如 `filippo.io/edwards25519` 也是 goose 要求的），升級別的相依時，Go 可能把它們一起拉高而不另外提示：升級任何相依之後，用 `go list -m` 確認這幾個套件在兩份 `go.mod` 的版本沒有變。範圍只有 opaque 和專為它帶進來的套件：`golang.org/x/crypto`（Argon2id 出自它）是 Go 團隊維護、其他功能也在用的官方子倉庫，照一般相依處理。
- 「多久檢查一次、多久重試一次」這類控制節奏的時間值，預設做成設定頁可調的參數（附預設值與可調範圍），不寫死在程式裡；提案時寫出預設值、範圍與為什麼是這個預設。
- shell 在 `set -o pipefail` 下，管線最後一段若會在讀完輸入前結束（`grep -q`、`grep -m`、`head`、`awk '…exit'`），前段還在寫就會吃 SIGPIPE，整條管線回 141；放在 `if`／`!`／`||`／`&&` 裡就被讀成「沒找到」。它只在前段輸出超過管線緩衝（約 64 KiB）或分次寫出時發生（bash 3.2 的 `printf '%s' "$VAR"` 會分段寫），所以會時紅時綠、重跑就過。判斷「有沒有」用 `grep -c … >/dev/null`（讀完整段輸入），或不經管線（`grep -q … <<<"$VAR"`、`[[ … ]]`）；前段輸出可能超過管線緩衝或分次寫出時，`$(… | head -1)` 也只在回傳碼不會被 `set -e` 或判斷式讀到時才用。
- commit message 以 `[why]` 說明動機、`[how]` 說明關鍵改法；署真實執行模型的 Co-Authored-By，不用不實名稱。

## 註解

先讓程式自己說話；程式與名稱已說清楚的事不用註解重述。只留三種：看程式看不出來的「為什麼」；陷阱警告（改這裡會壞掉什麼、且不會馬上被發現，包括「這是 owner 的裁定，不要改成另一種」）；對外看得到的後果（畫面、API 規格、帳單）。不寫票號、歷史經過、設計取捨長文（放 commit 或 PR 說明）。程式在讀的註解（守衛比對的標記、`//go:` 指令、`//nolint`）不是說明文字，不刪。不跟著既有的長註解風格加碼。

## 驗證、CI 與出貨

- **先查 source of truth**：任何「完成」「能跑」「現況是 X」都回到 git、實際輸出或 CI 讀回驗證；exit code 或工具回應成功本身不等於驗收完成。比較基準用 `origin/main`，不要把本地孤兒 `main` 當現況。
- **wire spec-first**：HTTP／MCP wire 先改 `spec/openapi.json` 並讓 owner 過目，再依生成流程更新產物；`spec/mcp-catalog.json` 是生成物，不是手改入口。行為面由 conformance 收官。
- **給使用者貼上的指令**：安裝、重新安裝、解除安裝與升級的指令只放網址與參數，邏輯一律寫在下載的腳本裡。改到指令的內容，或改到腳本在使用者電腦上做的事時，合併前把使用者實際會看到的完整指令，以及腳本的差異，開卡給 Owner 看過並同意。
- **完整與點名 CI 的判綠不同**：完整 `bash bin/ci.sh` 必須同時是 rc 0 且最後一行精確為 `[ci] all green`；`bash bin/run-checks.sh <target>...` 只看被點名項目的各自完成標記，不要套用完整 CI 的 marker。要跑哪些項目，以 `bin/lib/ci-round.txt`（全 repo 唯一寫下「有哪些檢查」的地方）與 `Makefile` 的具名 target 為準，不在文件裡另抄清單。
- **Actions 守衛是可執行權威**：不要在文件裡列 job 名稱、數量或 gate 對應；清單會在 workflow 變更後靜默過期，而不會提醒讀者。以 workflow 內的 `oc-job-role`、workflow 的 trigger／job `if`／`needs`／permissions 與 `bin/tests/auto-beta-guard.sh` 的檢查為準；job 不得用 `continue-on-error` 偽裝成功。expression 分隔符使用雙引號可能讓 workflow 啟動失敗而變成零 jobs；它與 shell／普通 YAML 字串、單引號字面值不是同一格，修改時讓 guard 驗證，不要做寬鬆的全域引號正規化。
- **PR 才是 land 流程**：從 `origin/main` 開分支，先跑與改動相關的本機檢查，再 push 分支、開 PR，讀回確認分支與 check；受保護的 `main` 不直推。合併判準看 PR 上的雲端整輪 checks，不能用本機綠代替；rebase 後以 `git push --force-with-lease` 更新分支，禁止裸 `--force`，並重新取得雲端結論。main／CI 綠也不等於已部署，部署要走 release 並從版本 source of truth 驗證。
- **release 先讀不可跳過的 CI 判決**：`bin/release publish --beta <tag> --target <sha>` 會讀「這顆 commit 自己那一輪 GitHub Actions」的判決（`GITHUB_RUN_ID`），要求那一輪的 `head_sha` 逐字等於 `--target`，且 `auto-beta` 的每一個 gate job 都出現且 `conclusion` 逐字 `== "success"`；任何一項不過（含讀不到／非 200／parse 不動）就不 build、不 package、不 upload、不 tag。它**不再自己重跑一輪 CI**，涵蓋範圍反而變大（多了 `bin/ci.sh` 沒有的 `macos-e2e`）。讀取時有 `GITHUB_TOKEN`／`GH_TOKEN` 就帶 Bearer、沒有就匿名（匿名配額 60/hr per IP，hosted runner 上不可靠）；**兩條路的判定式完全相同**；**token 被拒（401／403）⇒ 照樣拒發，不退回匿名重試**。`auto-beta` 的 `permissions:` 必須同時有 `contents: write` 與 `actions: read`（job-level 是整組覆寫，少一個就發不出去），由 `auto-beta-guard.sh` W3b 釘住。**沒有任何 flag／env 可以關掉這道閘**；`--dry-run`／`--no-settle` 不是 bypass。唯一沒有判決的路徑是**手動發版**（不在 Actions 裡就沒有那一輪）：印警告照發，是 owner 明示接受的代價。
- **CI 副本隔離**：同一份 clone 一次只跑一輪 `bin/ci.sh`；要並行就另開 clone。不要把 `.ci-lock` 當成可忽略的雜訊。
- **binary 與 TCC 例外**：binary 預設 fresh build、不 commit；唯一 owner 核准的例外是 `dist/officraft/officraft` 與其三份 manifest，依 `dist/officraft/BUILD.md` 和 `bin/check-officraft-dist` 驗證，不得擴張例外。
- **程序安全**：隔離站啟動時記下自己的 PID／port，收尾只處理自己捕獲的 exact PID；禁止 `pkill -f`、`killall` 或按程式名批次殺行程。

## Repo map

- `server/`：Go production server（REST、SSE、MCP、reconcile、migration、SPA embed）；先讀 `server/AGENTS.md`。
- `cli/`：`ocagent` 與 `ocwarden` 的自更新工具；先讀 `cli/AGENTS.md`。
- `frontend/`：React／Vite／TypeScript SPA；共通規則在 `frontend/AGENTS.md`，窄範圍規則在 `frontend/.claude/rules/`。
- `conformance/`：HTTP-only、語言無關的 wire 行為回歸權威；`e2e_test/`：隔離環境的 Playwright 流程，絕不碰 production。
- `spec/`：凍結 wire 契約；`seeds/`：runtime seed 資產；`themes/`：內建與應景主題的主題檔和應景時段（前端資料；改主題檔前讀 `frontend/.claude/rules/theming-and-i18n.md`〈內建主題的來源〉，CT 守衛與前端測試會讀這些檔）；`bin/`／`Makefile`：可執行檢查與建置；`docs/`：較長的設計與操作說明。

## 變更前自問

拿掉一段內容前，必須能回答：「誰會因為少了它而做錯什麼事？」能指出具體受影響主詞，就保留或移到真正對應的程式碼／域文件；只能證明可能過時、但無法自行判死的內容，列入疑似過時清單交人判斷。
