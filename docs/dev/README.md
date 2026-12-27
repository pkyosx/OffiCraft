# 開發指南

一般使用者請看 [docs/guide/](../guide/)（產品說明，也是控制台「設定 › 使用說明」的來源）；這裡是給改 code 的人。repo-wide 憲章與 land 紀律的權威在根目錄 [AGENTS.md](../../AGENTS.md)，各域（`server/` `cli/` `frontend/` `conformance/` `e2e_test/`）另有自己的 `AGENTS.md`，本文不重複，只給地圖與跑法。拆 PR、寫程式、寫測試與 repo 專屬陷阱的規則在 [development-rules.md](development-rules.md)（英文）。

## 技術棧

| 面向 | 技術 |
| --- | --- |
| server | Go（`ocserverd`：REST + SSE + MCP + reconcile，goose migration，SPA 以 go:embed 內嵌，SQLite） |
| frontend | React / TypeScript（Vite） |
| cli | Go —— `ocwarden`（執行手）、`ocagent`（agent runtime） |

（歷史：原 Python backend（FastAPI + alembic）已退役移除；**本 repo 不保留回滾錨點**——那段歷史不在這個 repo 裡。）

## Repo 結構

```
server/       Go server daemon：ocserverd（route 表 / handlers / SSE hub / goose migrations）
frontend/     React/TS web UI（Vite）；build 產物由 go:embed 進 ocserverd
cli/          Go 模組：ocwarden（push-executor）、ocagent（agent runtime）
spec/         凍結的 wire 契約：openapi.json 是權威（動 wire 先改它）；mcp-catalog.json 是
              由 openapi.json 的 x-mcp 產生的 committed 生成物，不手改
seeds/        語言中立 seed .md 資產（boot context；ocserverd runtime 直讀）
themes/       內建主題的顏色來源與應景主題（*.theme.json、seasonal-schedule.json）；前端打包時讀入
conformance/  語言無關黑箱套件：server wire 行為的可執行定義（HTTP-only 回歸權威）
e2e_test/     Playwright 端到端（隔離 port，絕不碰 prod）
bin/          維運指令：ocserver / ocwarden / serve / migrate / build / ci.sh / local-ci.sh …
docs/         設計文件；docs/brand/logo-listen-appicon.svg 是 frontend/public 的
              icon-*.png 與 apple-touch-icon.png 的原始檔
oc.toml.example  server 設定範本
```

使用者操作契約清單（含畫面 scope 與具名瀏覽器斷言綁定）見
[`docs/design/user-operation-contracts.md`](../design/user-operation-contracts.md)。

runtime 落點統一在 `~/.officraft/`：`server/`（canonical 安裝）、`warden/`（token / 設定）、`agents/`（各 agent 工作區）。

## 使用說明（`docs/guide/`）的寫法

`docs/guide/` 底下每一份 `*.md` 都會被 `bin/build-docsdist` 打包，出現在控制台的使用說明與助理的 `get_doc`；所以那裡不放給開發者看的檔案，寫法規則寫在這裡。每頁只說明畫面上有哪些東西、各代表什麼，以及不知道就會出問題的警告（無法復原、資料會遺失、出錯卻沒有任何訊息）；不寫一步一步的操作，也不寫建議，沒有依據的建議尤其不寫。不假設讀者是工程師或台灣人：工程用語第一次出現時補一句白話，例子避開只有台灣人懂的內容。查詢用的參考頁（介面說明、設定與參數）可以保留欄位與狀態的細節。

## 怎麼跑

```bash
# Go server（直接打 go test 不會自動限核心，見下一節）
cd server/ocserverd && go build && GOMAXPROCS="${OC_LOCAL_TEST_WORKERS:-4}" go test ./...
bash bin/build           # 部署 binary：npm webdist + go build → .deploy/ocserverd（SPA 內嵌）

# frontend
cd frontend && npm install && npm run dev

# conformance（語言無關黑箱：wire 行為回歸權威；隔離、核心自動配埠）
conformance/run.sh --target go

# e2e（Playwright，隔離 :8791，絕不碰 prod）
cd e2e_test && bash run_all.sh
```

### 從靜態主機（GitHub Pages）開啟的控制台

控制台平常由站台自己提供，所以能改 tunnel 內容的人也能換掉網頁程式。`frontend/frame/` 是放在靜態主機上的一個小頁面（以下叫外框）：它向站台下載站台自己那一版控制台，確認是用 `frontend/frame/keys.js` 列出的其中一把金鑰簽的，才在靜態主機的 origin 上執行。登入、加入通道、加密和控制台都在站台那一版裡，外框一概不懂，所以同一個頁面能開啟不同版本的站台，站台更新時不用重新發佈頁面。

🔴 **外框與站台之間的約定是凍結的**，寫在 `frontend/frame/sw.js` 檔頭：簽過的清單、`/console-bundle/` 的兩種路徑、`ocFrame` 的內容、`<頁面>?frame#station=`。發佈一次的頁面會遇到之後每一版站台，所以這幾項不能改；要遵守它的檔案列在根目錄 [AGENTS.md](../../AGENTS.md#copies-with-no-single-source)。控制台自己的 worker（`frontend/public/sw.js`）、IndexedDB 內容和登入憑證的存放位置都不在約定裡，可以跟著版本改。

瀏覽器會記住每個站台執行過的最大序號，拒絕較小的，頁面上沒有略過的辦法。序號是建置那顆 commit 的 committer 時間（`git show -s --format=%ct`）。

連結可以先填好站台網址：`<頁面網址>#station=<站台 origin，percent-encoded>`，例如 `https://pkyosx.github.io/OffiCraft/#station=https%3A%2F%2Foffice.example.com`。放在 `#` 後面，瀏覽器就不會把站台網址送給 GitHub。頁面只填進欄位，不會自己連線；這個瀏覽器正在使用別的站台時，那個站台的控制台會先問要不要更換。

站台要打開這個功能，瀏覽器才能從頁面登入（頭像選單 › 端到端防護 › 網站簽章，要先打開開發者模式才看得到這個開關；或 `POST /api/channel/console-page`）；要先開啟「強制加密」才能打開，關掉強制加密時會一起關閉。站台只接受一個頁面，網址在建置時就固定（`server/ocserverd/console_page.go` 的 `consolePageURL`），站長不能更改；自建版用 `OC_CONSOLE_PAGE_URL` 換成自己的，見下面的〈fork〉。簽過的控制台本身是公開檔案，任何頁面都能下載，不受這個開關影響。

同一個 origin 底下的其他網站讀得到這個控制台的登入憑證和外框保存的序號；那些網站要跟控制台一樣可信。

#### 發版時怎麼簽

同一把私鑰簽三份清單，每份都列出檔案的 sha256：

| 清單 | 列什麼 | 誰驗 |
|---|---|---|
| `console-bundle.signed`（建進 `ocserverd`） | 控制台的每個檔案 | 靜態主機上的外框 |
| `members.signed`（建進 `ocserverd`） | 每個平台的 `ocwarden`、`ocagent`、`officraft` | 發版流程建的 `ocwarden`，換上新程式之前 |
| `release.signed`（發佈頁） | 版本號、每個平台的壓縮檔、`install.sh` | 站台，更新之前 |

後兩份的格式與驗證在 `shared/signed_files.go`。🔴 格式與清單裡的檔名是凍結的：已安裝的站台和機器要驗之後的每一版，讀不懂，或找不到自己要的檔名，就再也不能更新。

私鑰外洩就收不回來，而建置會執行每個 npm 套件的程式，它們改得到同一個 job 裡的任何檔案、也讀得到其他程式的記憶體。所以 `ci.yml` 把建置、簽名、上傳分開，每個 job 都等全部檢查通過才開始：

1. `build-console`：沒有任何 secret。用 `bin/build-console` 建出 `frontend/dist`，上傳成 artifact；再用 `frontend/scripts/list-console-files.mjs` 列出每個檔案的路徑和 sha256，一行文字，當成 job output 交出去。
2. `build-members`：沒有任何 secret，也不跑 npm。用 `OC_SIGNED_RELEASE_MARK=1 bin/build-bindist` 建出每個平台的成員程式，一樣交出一行清單。這個記號讓 `ocwarden` 只接受簽過的程式；自己建的沒有記號，不驗。
3. `sign-console`：拿得到私鑰。它不下載任何東西，只收到那兩行清單，逐項檢查格式後簽名（`sign-console-bundle.mjs`、`sign-file-list.mjs`），簽好的檔案也用 job output 交出去。
4. `build-release`：在 Mac 上，沒有私鑰、不能寫入。算出版本號，用 `bin/release build` 把前面的成品建進 `ocserverd` 並打包，再交出一行發佈檔案的清單。
5. `sign-release`：拿得到私鑰，規則和 `sign-console` 相同，只簽第 4 步那一行。
6. `auto-beta`：唯一能寫入的 job，什麼都不建。先用 `bin/release check` 檢查，再用 `bin/release publish` 上傳。

- 🔴 不要在第 3、5 步加任何 action、下載、安裝或還原 cache 的步驟：解壓縮別人做的壓縮檔，就可能寫到資料夾外面、蓋掉簽名程式。`bin/tests/auto-beta-guard.sh` 逐字釘住這兩個 job。
- `bin/release` 用**那顆 commit** 的 `keys.js` 驗三份清單，並逐檔核對：不多也不少。成品打包後，再從每個平台的 `ocserverd` 取出裡面的兩份清單驗一次。任何一項不過就不上傳。
- `bin/release check` 另外執行**剛建好的** `ocserverd` 與 `ocwarden` 來驗這一版，每個檔案改掉一個位元組時也必須被拒絕。🔴 這一步不能省：站台是用它正在跑的版本驗下一版，驗證程式有錯的版本裝得上去，之後就再也換不掉。它會執行剛建好的程式，所以環境裡有 GitHub token 時拒絕執行。
- 這樣分開，是為了不讓 npm 套件**偷走私鑰**。擋不住**壞套件改掉這一版的內容**：它在 `build-console` 裡改的東西照樣會被簽進去。
- 私鑰（PKCS#8 PEM，ECDSA P-256）是 GitHub 上 environment `release` 的 secret `OC_CONSOLE_SIGNING_KEY`。🔴 不要改放成 repository secret：任何人推一條分支，用自己寫的 workflow 就能把它印出來。這個 environment 要在 GitHub 設定成只有 `main` 能用，repo 裡沒有東西替你檢查。能把改動合併進 `main` 的人和 token，都能改 workflow 把私鑰拿走，收回權限也收不回私鑰：給這種權限之前先想清楚，懷疑外流就換鑰匙。
- 直接跑 `bin/build` 會自己建一份沒簽的控制台與成員程式。站台在自己的網址上完全正常，機器也照常更新；只是外框打不開它，會說「這個站台還不能從這裡開啟」，而從官方版站台安裝的機器不會換上它的程式。

自己簽一份控制台，再建進 `ocserverd`（fork 或本機測試用），也要分開做。🔴 私鑰不能放在跑過 npm 的帳號讀得到的地方：真的要用的私鑰，放在另一台機器或另一個使用者帳號；只有拿來測試、用完就丟的金鑰才可以都在同一處。

在平常的 checkout 建置並列出檔案（指令都在 repo 根目錄跑）：

```bash
bash bin/build-console
node frontend/scripts/list-console-files.mjs frontend/dist > console-files
```

在放私鑰的地方，另外 `git clone` 一份沒跑過 npm 的、切到同一個 commit，只把 `console-files` 帶過去簽：

```bash
OC_CONSOLE_FILES="$(cat console-files)" node frontend/scripts/sign-console-bundle.mjs \
  "$(git show -s --format=%ct HEAD)" console-bundle.signed < <私鑰檔>
```

把 `console-bundle.signed` 帶回第一個 checkout，放進 `frontend/dist/`，再建置：

```bash
OC_CONSOLE_DIST="$PWD/frontend/dist" bash bin/build
```

#### 金鑰

```bash
cd frontend && node scripts/new-console-signing-key.mjs <新的私鑰檔>
```

私鑰寫進只有自己能讀的新檔（檔案已存在就報錯，不覆蓋），公鑰印在畫面上，格式就是 `keys.js` 的一列。`keys.js` 至少要列兩把不同的金鑰，主要的和備用的；少於兩把，`bin/publish-console-shell` 不發佈。

站台和 `ocwarden` 認的也是這幾把，從 `shared/release_keys_gen.go` 編進程式。改了 `keys.js` 就重新產生它（`make drift-release-keys` 會檢查）：

```bash
node frontend/scripts/gen-release-keys.mjs
```

- **換成備用金鑰**：把 environment `release` 的 secret 換成備用私鑰，下一版就用它簽。已發佈的頁面、已安裝的站台和機器本來就認得它。之後再做一把新的備用金鑰，加進 `keys.js` 並重新發佈頁面。
- **私鑰外洩**：只換 secret 不夠，已發佈的頁面仍然相信外洩的那把。還要從 `keys.js` 拿掉它、補上一把新的備用金鑰，重新發佈頁面。頁面換上之後，用外洩那把簽的站台都打不開，要更新到用新金鑰簽的版本。已安裝的站台和機器會繼續相信外洩的那把，直到更新到不列它的版本。
- 🔴 **用新加的金鑰簽之前，先發佈列有它的頁面，並等列有它的版本發出去一段時間。** `bin/release` 只對 commit 裡的 `keys.js` 驗，不知道已發佈的頁面、已安裝的站台和機器有沒有這把金鑰。它們認得的金鑰都不再使用時（例如停用很久，中間換過兩次），就會拒絕之後的每一版，只能用安裝指令重裝。

#### 發佈頁面

只有 `frontend/frame/`（包括 `keys.js`）或它用到的圖示改了，才要重新發佈；站台發新版不用。瀏覽器要等這個頁面的所有分頁都關掉，才會換上新的外框。

```bash
bash bin/publish-console-shell           # 只演練：做出 commit、列出 gh-pages 會有的變動，不推送
bash bin/publish-console-shell --push    # 同上，再推上 gh-pages
bash bin/publish-console-shell --check   # 逐檔比對已發佈的頁面與這個 commit
```

沒有建置：頁面就是 HEAD 那顆 commit 裡的檔案，直接從 git 取出，所以被 git 忽略的檔案進不去；工作樹有未提交的變動時直接拒絕。推送時 HEAD 必須就是 `origin/main` 的最新 commit，演練與比對不限分支。整條 `gh-pages` 會變成這個頁面，原有的其他檔案都會刪除，演練會列出來。`gh-pages` 的 commit 訊息寫著來源的 commit。檔案已經相同，而且最新一顆 commit 寫的就是這個來源，才不再發佈；寫的是別的來源或沒寫，`--push` 會補一顆檔案相同、寫著這個來源的 commit。要驗證已發佈的頁面，切到那個 commit 再跑 `--check`。

repo 的 Pages 設定要選 `gh-pages` 分支的根目錄。網址跟著 repo 名稱，所以 fork 會發佈到自己的 `https://<owner>.github.io/<repo>/`。🔴 頁面不能放在網域的最上層，外框在那裡分不出自己的檔案和控制台要問站台的請求，所以不開啟任何站台。名為 `<owner>.github.io` 的 repo 就會落在最上層，要自己指定資料夾，三個指令前面都加上這兩個變數：

```bash
OC_CONSOLE_SHELL_BASE=/<owner>.github.io/OffiCraft/ \
OC_CONSOLE_SHELL_URL=https://<owner>.github.io/OffiCraft/ \
bash bin/publish-console-shell
```

`OC_CONSOLE_SHELL_BASE` 的第一段是 repo，後面才是分支裡的資料夾；`OC_CONSOLE_SHELL_URL` 是 `--check` 讀的網址。

#### 每天檢查已發佈的頁面

`.github/workflows/watch-console-shell.yml` 每天跑一次 `bin/watch-console-shell`（也能手動觸發，或在本機執行；只讀不寫）。兩項都檢查完，任一項不對就失敗，GitHub 會寄信給最後改動排程那一行的人：

1. **同一個網域下沒有別的網站**：repo 擁有者名下其他公開 repo 都沒有開 GitHub Pages。名單讀不到或不完整也算失敗。
2. **頁面來自 `main`**：`gh-pages` 整條分支和瀏覽器實際拿到的檔案，都等於 commit 訊息寫的那個來源 commit 產生的頁面；那個 commit 在 `main` 的歷史裡，而且不比以前發佈過的舊。`main` 改了外框但還沒重新發佈，不算失敗。

連線 GitHub 或讀取頁面失敗時會隔兩分鐘再試，三次都失敗才算失敗。

看不到的有兩種：開著 Pages 的私有 repo（內建 token 讀不到），以及退回舊頁面的同時也改寫了 `gh-pages` 歷史。repo 連續 60 天沒有活動時，GitHub 會停掉排程，要到 Actions 頁面重新啟用。只在官方 repo 執行，fork 不跑。

#### fork

改了 OffiCraft 本身，官方頁面就不會執行你的控制台，要用自己的一套金鑰、自己的頁面，並把頁面網址建進站台。

1. 做兩把金鑰，把 `keys.js` 的內容**換成**自己的兩把公鑰，重新產生 `shared/release_keys_gen.go`，合併到 fork 的 `main`，再發佈自己的頁面。發佈用的 GitHub 帳號或網域不要有別的網站：`<owner>.github.io` 底下的網站都是同一個 origin，讀得到登入憑證。
2. 用自己的私鑰簽，照〈發版時怎麼簽〉最後那幾步。`bin/ocserver install` 會呼叫 `bin/build`，所以把最後一行換成帶著同一個 `OC_CONSOLE_DIST` 跑它即可。同一行再加上 `OC_CONSOLE_PAGE_URL=<自己的頁面網址>`，例如 `https://<owner>.github.io/<repo>/`：沒設的話，站台只接受官方頁面。網址要是 `https://`（`localhost` 和 `127.0.0.1` 用 `http://`），主機名稱用小寫、不寫預設的埠號、結尾是 `/`；寫錯的話 `ocserverd serve` 會印出原因，不啟動。之後每次建置都要帶著它：換了頁面網址的版本第一次啟動時，從原本頁面登入的瀏覽器都會斷線。
3. 要由 fork 的 GitHub Actions 發版，就在 fork 建立 environment `release` 和它的 secret，並把 `ci.yml` 裡每個執行 `bin/next-beta-tag` 或 `bin/release` 的步驟的 `OC_RELEASE_GH_REPO` 設成自己的 repo，在自己電腦上跑 `bin/release`（例如 `promote`）時也要設：不設就會對官方 repo 操作。`build-release` 裡執行 `bin/release build` 的那一步也要設 `OC_CONSOLE_PAGE_URL`。站台檢查更新的來源是 `server/ocserverd/update_check.go` 的 `releaseRepo`，安裝腳本的是 `OC_INSTALL_REPO`，也要一起改，否則站台會一直去拿官方版本，並因為簽章不是你的而拒絕安裝。

### 本機測試的核心上限：`OC_LOCAL_TEST_WORKERS`（預設 4）

一台開發機上同時跑著好幾個 agent，測試吃滿全部核心會把其他人卡住，所以**本機**跑測試時每一輪最多用
`OC_LOCAL_TEST_WORKERS` 個 worker（未設＝4）。要調就設這個變數，例如 `OC_LOCAL_TEST_WORKERS=2`；
值不是正整數時，下表前三種跑法會直接報錯，不會靜默變成不限；直接打 `go test` 那條路例外（見表）。

| 怎麼跑 | 有沒有套上限 |
| --- | --- |
| vitest（`npx vitest run …`、`npm test`、`make test-frontend-unit`） | 有：`frontend/vite.config.ts` 讀 `frontend/local-test-workers.ts` |
| Playwright CT（`npx playwright test -c playwright-ct.config.ts …`、`make test-frontend-ct`） | 有：同一支 helper（paint guards 本來就固定 1 個 worker） |
| `make test-go`（含 `bin/run-checks.sh test-go`、`bin/ci.sh`） | 有：recipe 匯出 `GOMAXPROCS`，go 的 `-p` 預設值與每支測試 binary 的執行緒數都跟著它 |
| 直接打 `go test` | **沒有**，要自己帶 `GOMAXPROCS="${OC_LOCAL_TEST_WORKERS:-4}"`：Go 沒有 repo 層級的地方能放這個值（`go.mod`／`go.work` 不收環境變數或旗標，`godebug` 指令只有 `containermaxprocs`／`updatemaxprocs` 這類開關，沒有指定數值的鍵；`go env -w` 寫的是整個使用者帳號，會連別的 repo 一起改）。⚠️ 這條路**不驗證值**：`GOMAXPROCS` 是 `abc`、`0`、`-1`、`4.5` 時 Go 不報錯，直接回到全部核心 |

**CI 上不套**：環境裡有非空的 `CI`（GitHub Actions 一定會設）時，上面全部維持各工具原本的預設平行度，
`OC_LOCAL_TEST_WORKERS` 也會被忽略。e2e 不在這張表裡：它本來就固定 1 個 worker（`e2e_test/playwright.config.js`）。

### 🔴 e2e 裡有一類測試會真的花錢，預設不跑（T-c329）

需要一個**活著的 agent 行程**的 spec（目前是機器上線那一支）會 **spawn 真的 `claude`、燒真的 API
額度**——跑一輪就是一筆帳。所以它們**預設不跑**，你什麼都不用設就不會花到錢：

```bash
cd e2e_test && bash run_all.sh              # 預設：不花錢
OC_E2E_LIVE_AGENT=1 bash run_all.sh          # 明確要求：會 spawn 真 agent，會花錢
```

（要連同 `bin/ci.sh` 一起跑的完整那一輪是 `bash bin/local-ci.sh [--live-agent]`，見〈CI〉。
它餵給這裡的就是上面那個變數，機關是同一套、不是另一套。）

- 成員資格由 spec **自己用檔名宣告**（`*.live-agent.spec.js`），`playwright.config.js` 裡**沒有檔名
  清單**——清單要靠每一支新測試記得回去登記，忘記的那支就預設偷偷跑、偷偷付錢。
- 判定是**嚴格** `=== '1'`，所以 `true` / `yes` / `TRUE` 這類打錯字**一律落到「沒跑、沒花錢」**。
- 帶了旗標時，`assert-specs-ran.sh` 那道守衛會**放行**（不會把你的主動選擇報成失敗）。
- 沒帶旗標時它**不會**為那一類多做那兩支重複的 cli build（省下的是 `cli/{ocagent,ocwarden}` 的 in-tree
  副本）。⚠️ **這不代表沒有 `go` 也跑得完**：`setup.sh` 仍**無條件**需要 Go toolchain（`build-bindist`
  的三支 ＋ `ocserverd` 一支），而它跑在這個條件之前。

⚠️ **兩件仍然成立、這張票沒有解決的事**：

1. **舊 checkout 救不回來。** 這個旗標與檔名慣例在舊樹裡是**死的**——沒有任何東西會讀它們，照著設
   只會得到「以為有防護、其實沒有」，那比明知沒防護更容易中招。**先確認機制在你這份 checkout 裡真的
   存在**（`grep -r OC_E2E_LIVE_AGENT e2e_test/`），不要靠記得設變數。
2. **那一類 spec 仍然沒有任何自動守衛。** 雲端刻意不跑它（不想每個 PR 都燒一次額度，owner 於
   `rc-d51e755d3207` 看過「讓雲端也跑」而沒有選）⇒ 那條路徑目前**只有人工在本機跑才驗得到**。
   這張票只讓它不再偷偷花錢，**沒有**讓它變成被守著的東西。

## CI

日常本機只跑**跟你的改動相關**的測試（`bash bin/run-checks.sh <target>...`，或點名的 `go test -run`／
`npx vitest run <檔>`），合併看 PR 上的雲端 checks（見根目錄 `AGENTS.md`）。完整的 `bin/ci.sh` 是你想在本機
跑完整一輪時用的，不是 push 前的必經步驟。

```bash
bin/ci.sh          # 綠的判準是「rc == 0 且整份輸出的最後一行精確為 [ci] all green」，兩個條件都要
```

### 更寬的那一輪：`bin/local-ci.sh`（不是每次都跑）

`bin/ci.sh` **不跑 playwright spec**（它只透過 `e2e_test/tests_guard` 驗那支腳本的 wiring 形狀，
那一輪一支 spec 都沒跑）。要把 spec 也跑起來的是另外**獨立的一支**：

```bash
bash bin/local-ci.sh                 # bin/ci.sh + e2e spec；預設不跑 live agent，不花錢
bash bin/local-ci.sh --live-agent    # 🔴 連 live-agent 那一類也跑：spawn 真 agent、花真錢
bash bin/local-ci.sh --dry-run       # 只印它會做什麼，什麼都不跑
```

**什麼時候跑**：出 GA 之前，或改到 live-agent 行為想真的看它跑起來的時候。它不是日常步驟——
這一支會架一整座站、開真瀏覽器，帶旗標時還會花錢；日常只跑相關測試（見上面〈CI〉開頭）。

- 它**不是** `bin/ci.sh` 的改名、也不是取代它：`bin/ci.sh` 自成一套。`local-ci.sh` 只是**呼叫**它，再補上它刻意不做的那一段（`e2e_test/run_all.sh`）。
- 它也**不是** `make ci` 那種彙總項目：它一個檢查都不點名，那一輪是什麼由 `bin/ci.sh` 自己的
  target 陣列決定 ⇒ **repo 裡沒有第二份「CI 跑哪些」的清單**。
- phase 1 的判決照本檔上面那條兩半規則走（rc == 0 **且**末行精確等於權威字串），不是只看 rc。
- 🔴 **live agent 的機關沒有另造一套**：成員資格仍由檔名宣告（`*.live-agent.spec.js`）、
  `playwright.config.js` 仍是嚴格 `=== '1'`、`e2e_test/assert-specs-ran.sh` 仍在事後稽核
  「沒被要求的那一類有沒有偷跑」。`local-ci.sh` 只決定要餵它們哪個值，而且**它自己的旗標是唯一
  輸入**——環境裡既有的 `OC_E2E_LIVE_AGENT` 會被覆蓋並印一行說明，因為「那個 shell 還有沒有
  export 那個變數」不該是「這一輪會不會花錢」的答案的一部分。
- 🔴 **打錯字往不花錢那邊倒**：`--live-agent` 是**整個參數**比對，任何不認得的參數在**跑任何東西
  之前**就被拒絕（rc=2）。所以打錯的 opt-in（`--live-agents`）不會變成 opt-in，而更要緊的是打錯的
  **opt-out**（`--live-agent=0`）也不會被讀成同意花錢——前綴比對的 parser 正好會把後者讀成
  「開」（實測：同一條命令，前綴比對的 mutant 讓 specs 收到 `OC_E2E_LIVE_AGENT=1`，本尊 rc=2 什麼
  都沒跑）。

### 一份副本只准跑一輪 — 多輪＝多份副本（T-70c9）

`bin/ci.sh` 對**它自己那份工作副本**上鎖。同一份 clone 裡起第二輪，會拿到一則明確的
拒絕訊息並以**非零 rc** 結束：

```
[ci] REFUSED — this working copy is already running CI.
[ci]   working copy : /path/to/this/clone
[ci]   held by pid  : 12345  (started 2026-08-02T12:00:00Z UTC)
```

**為什麼不是「小心一點就好」**：ci.sh 全程在**原地**寫這份副本——`npm ci` 會把
`frontend/node_modules` 整個刪掉重建、三個 `build-*dist` staging 到固定路徑、而 `drift-*`
那幾個項目會把**五個 committed 生成檔就地重生、再跟自己幾秒前拷的備份逐位元組比對**。兩輪交錯，
那幾道比的就是 A 的備份對上 B 的重生。**失效方向不固定**：可能紅（假紅），也可能**綠**——
綠在一棵這一輪根本沒驗過的樹上。要殺的是後者——**即使合併的判準已經不在這支腳本身上**（owner
2026-08-11 裁定改看雲端那一輪，見〈CI〉）：一份描述著沒人驗過的樹的綠，會讓開發者以為自己那塊
已經確認過、就這樣開 PR 上去，而**假綠跟真綠長得一模一樣**。

**要同時多跑幾輪，就多開幾份副本**：

```bash
git clone <repo> /path/to/another-copy
cd /path/to/another-copy && bash bin/ci.sh   # 與別份副本並跑是支援的做法
```

鎖是**綁副本、不綁機器**（鎖檔就在 clone 內：`<clone>/.ci-lock`，已 gitignore），所以跨 clone
並跑照樣可行——那是唯一支援的並行方式。**沒有略過開關**：沒有環境變數、沒有旗標，也不要加。

**明確不做**：讓同一份 clone 真的能並跑（worktree-safe）。owner 明確排除。這個鎖只讓碰撞
**變大聲**，不讓碰撞**變得可以活下來**。

**當掉之後怎麼救**：ctrl-C / `kill -9` / 當機留下的鎖**會自動接管**——鎖裡記了持有者的
`(pid, 行程起始時間)`，pid 不見了、或那個 pid 已經被回收給別的行程（起始時間對不上），
下一輪就直接接手。真的要人工介入時，救援方式是刪掉那個目錄：`rm -rf <clone>/.ci-lock`。
（這句刻意只寫在這裡、**不寫進拒絕訊息**——一則附上自家解法的拒絕訊息就變成建議，不是守衛。）

⚠️ **殘留**：起始時間只有秒級解析度，所以「pid 被回收、而且新行程剛好在同一個時鐘秒啟動」
會被判成仍持有。那是**卡住一份副本**（安全方向），不是放第二輪進來；上面那行 `rm -rf` 就是解。

**同時能跑幾輪、受什麼限制**（含實測數字、跨副本天花板、git worktree 那一格的期望行為，
以及一條把「conformance 同副本 4 輪並行全綠」推翻掉的實測）：見
[`docs/dev/ci-parallelism.md`](ci-parallelism.md)。

可執行形式是 `bin/lib/ci-lock.sh`，守衛是 `bin/tests/ci-lock-guard.sh`（由 `bin/tests/run.sh` 派出，
也就是 `test-bin-guards` 這個檢查項目；⚠️ 舊文寫「CI step 0b」，而 T-4d88 之後 `bin/ci.sh` 裡已經沒有
編號步驟——它印的是一份 target 名單，`grep -n '^echo "\[ci\] (' bin/ci.sh` 現在零命中）。
守衛**不會**真的並跑兩輪完整 CI：驗一個 mutant 必然要讓鎖失效，那時真並跑會把開發者的樹弄爛——
一條「在它正在測的守衛失效時會造成真實破壞」的測試是定時炸彈。它改用拋棄式目錄 + 輕量替身
行程去驅動 ci.sh 用的**同一份 lib**。

判準為什麼是 **AND**（T-d3e3）：兩半各自都不夠。

- **寬鬆 grep 完全無效**：`test-e2e-isolation-guard` 這個項目跑的 `e2e_test/tests_guard` 第一步就印自己的 `all green`，所以**任何**中途爆掉的 log 裡都已經含有那個子字串。
- **只看最後一行會被 dispatch 的 lane 偽造**：ci.sh 不是這份 log 的唯一寫入者。一個被 dispatch 的 lane 只要 `echo "[ci] all green"; exit 1`，ci.sh 的 `set -e` 就在那裡中止，偽造的權威剛好留在最後一行——這個假綠是真的被做出來過的。
- **只看 rc 也不夠**：這個 repo 有前例，`bin/common.sh` 的 `set -e` 打敗了 `run_all.sh` 刻意的 rc 捕獲，讓失敗訊號默默消失。舊文所以寫「判準是 marker、**不是** exit 0」——那句話講的是 **rc 不足以單獨判綠**，不是「rc 不該被檢查」。要求兩者同時成立比任一半都嚴格，與原意相容。

`bin/tests/ci-success-marker.sh` 是這條規則的可執行形式：它同時掃描 **ci.sh 以及每一個被 dispatch 的 lane 腳本**，要求除了 ci.sh 之外沒有任何 shell 腳本「有能力」印出這個權威字串。

🔴 **合併的判準是雲端那一輪，不是這支腳本**（owner 2026-08-11 於卡 `rc-c16ac4679fab` 選「以雲端那一輪為準」）。他當場補的那句話定義了本機這支現在的角色，逐字照錄：

> 「但是自己開發的時候，當然要自己先確認通過自己新增或是跟自己有關的測試，沒問題才開PR上去跑，確認全部都通過」

⇒ 三段：**開發時**自己先跑動到的那部分 → **開 PR** 讓雲端跑全部 → **雲端全部通過**才算可以合併。**本機這支不是被廢掉，是換了角色**：從「每次都要整輪跑完的判官」變成「開發當下驗自己那塊的工具」。判準搬走的理由是**可見性與時效**——本機那份綠只有跑的人看得到，而且基底一動就過期；PR 上那一輪誰都看得到、誰都能重跑。
⚠️ **不要把「以雲端為準」讀成「本機都不用跑了」**：那正是上面那句原話在擋的誤讀。

`bin/ci.sh` 從第一個非零步驟就 fail-fast。**gate 內容以 `bin/ci.sh` 裡那份 target 名單、以及 `Makefile` 的具名項目為準**（`grep -nE '^[a-z][a-z0-9-]*:' Makefile`）——⚠️ 舊文寫「以 `bin/ci.sh` 自己的步驟標頭為準」，而 T-4d88 之後那支腳本裡一道檢查都沒有、也沒有編號步驟了：它只剩鎖、provenance 戳章、以及一份 target 名單。⚠️ **這裡刻意不複製一份清單**：舊文那份（「go gate / 黑箱 lint / gitleaks / FE typecheck+drift」）漏掉的比列到的多，而它從變假的那天到被發現為止，沒有任何東西會叫它。複製品沒有東西釘著它；那份名單有。

（這裡曾經寫過兩個「為什麼判準留在本機」的理由，**兩個今天都不成立，留著是為了讓下一個人知道它們被推翻了、不要再重提**：①「不付 GitHub Actions」——repo 轉 PUBLIC 後就不成立，公開 repo 用標準 runner 是免費的；②「gate 裡有大量 host-shaped 與逐位元組比對的步驟，不想把權威搬到雲上」——工具鏈版本已經釘死，發版前那一輪也在 macOS 上跑，而 owner 2026-08-11 已裁定判準改看雲端。）

**雲端 check（`.github/workflows/ci.yml`）**：`pull_request` **與 push-to-`main`** 兩個觸發（後者由 T-ab2a 補上：在那之前，合併之後沒有任何東西會跑，所以兩個各自綠的 PR 併起來讓主幹變紅時，要等到下一個開 PR 的人繼承那片紅才會有人發現）。兩個觸發跑的是**同一組檢查、同一份定義**——刻意不為 `main` 另列一份清單。⚠️ **「同一組 job」已經不字面為真**:`notify-main-red`(T-5d3b)、`auto-beta`(T-9fe3)和它前面的 `build-console`、`sign-console` 都是 main-only,PR 上不會跑。字面成立的是**檢查**這一層——這幾個 job 都不檢查任何東西,`main` 不會跑任何 PR 沒有的檢查(同一項檢查在 PR 上可能改在 Linux 跑,只在 macOS 執行的測試那時只編譯、不執行)——而這一層由 `bin/tests/auto-beta-guard.sh` 用差集擋住(見〈自動發 beta〉)。`main` 上另外**關掉 cancel-in-progress**：被取消的 run 回的是 `cancelled` 而不是紅，那會讓真正弄壞主幹的那顆 commit 完全沒有判決，在 commit 列表上跟「通過了」長得一樣。內容是「雲端跑得動的全部」,而**清單刻意不複製到這裡**(見根目錄 `AGENTS.md` 規則 6:不把會漂的清單寫進文字;本檔下面那句「裡面沒有、也不准有第二份模組清單或閘門清單」講的就是這件事,而這一段本來自己就是那第二份)——以 `Makefile` 的具名項目為準:`grep -nE '^[a-z][a-z0-9-]*:' Makefile`。⚠️ **上行契約那一對是 T-uplink-cloud 從「只在本機」搬上來的，而且兩支一起搬**：它純用 python3 標準函式庫掃 tracked 檔，不要服務、不要金鑰、沒有 macOS 形狀（python3 本來就是這支腳本的硬相依——conformance venv 就在用）。只搬掃描器不搬陽性對照會更糟：沒被驗過的掃描器照樣印綠，那正是「綠得有洞」。⚠️ **這是新增、不是搬離**：`bin/ci.sh` 兩支照跑。⚠️ 🔴 **這一段原本接著寫「`bin/ci.sh` 是完整集合、仍是 land 權威，雲端這份是它在乾淨 Linux 機器上的子集 cross-check」——那句話今天兩個部分都不成立，一併改掉**：(a) **判準已經改在雲端**（owner 2026-08-11，見〈CI〉那段的原話）；(b) **雲端不是本機的子集**：每一項檢查雲端都跑。今天的實況是：**兩邊呼叫的是同一份做法**（`Makefile` 的具名項目），差別只在**誰在跑、以誰為準**——雲端那一輪是判準，本機那支是開發當下自己驗自己那塊用的。

**主幹紅了誰會知道（T-5d3b）**：上面那句「要等到下一個開 PR 的人繼承那片紅才會有人發現」原本只被修掉一半——判決確實掛在那顆 commit 上了，但「有人收到通知」這半沒有任何機制（GitHub 的預設失敗通知是每個帳號自己的設定，從 repo 這邊讀不到）。現在 workflow 多一個 `notify-main-red` job：**只在 `main` 的 run 有 job 失敗時**，打一發回呼到維護者（Kyle）的收件匣，內容是「哪顆 commit、哪些 job 紅、執行紀錄連結」。手動啟動的那一輪（指定版號）開頭寫的是「手動發版沒有完成」，因為版號被拒或 `main` 又前進也會讓它變紅，不代表主幹壞了。owner 裁定（`rc-c2edbfdc36a1`）**只做回呼、不自動開 issue**。

⚠️ **它保證的比你想的少，三條都要知道**：

1. **回呼不會把人叫醒**。收件人離線（換手中）時訊息進佇列，等他上線才讀到 ⇒ 買到的是「**一定會被讀到**」，不是「立刻有人在處理」。
2. **通知到的是維護者、不是 owner**。要不要往上報由他判斷。
3. **沒有做「不依賴那個人存活」的那半**（自動開 issue 被 owner 明確排除）。他剛好被換掉、或那台機器掛了，紀錄就仍然只在那顆 commit 上。

⚠️ **另外四種「main 紅了，而這個機制安靜什麼都不做」的狀態**——上面三條講的是「不會叫醒人」，這四條講的是**根本不會送**：

4. **workflow 檔自己語法壞掉** ⇒ GitHub 以 startup failure 收場、**一個 job 都不會被排程**，包含 `notify-main-red` ⇒ 一發都不送，而 Actions 頁面上該輪與「還沒開始跑」長得一樣。**這不是假想**：本包（T-5d3b）自己就發生過一次——`run:` 的 block scalar 被一行頂到第 1 欄的續行提早結束，整份 ci.yml 不是合法 YAML，那顆 commit 的 run 是 `jobs=0 / conclusion=failure`，PR 上零個 check，而本機完整 CI 與全套守衛**全綠**（本機當時沒有任何一關解析過 workflow YAML）。現在 `bin/tests/main-red-notify-guard.sh` 第一條就是「這個檔解析得了」，**拿不到 YAML 解析器時它會紅、不會 skip**。⚠️ 它只認**一個**解析器（`ruby` + psych，macOS 與 macOS runner 都內建；刻意不留 fallback——兩個解析器對未知 tag、多份文件這類輸入的判決相反，留兩條路等於讓「這台裝了什麼」決定紅綠）。而它證明的是「**一個** YAML 解析器讀得懂這個檔」：GitHub 自己的 workflow 解析器既不是 psych 也不是 PyYAML，所以這一條是**必要條件、不是充分條件**。
5. **通知 job 自己失敗時沒有第二條路**。secret 沒設它就 `::error::` + `exit 1`；curl 用光重試、DNS 掛掉、endpoint 回 4xx/5xx（現在有 `--fail-with-body`，這些會紅而不是靜默 exit 0）——**唯一的表現都是在一個本來就已經紅的 run 上多紅一格**。要有人看到那一格，得先有人去看那個 run，而「有人會去看」正是這整個功能假設不存在的東西。⚠️ **已知限制（沒有要修，是 owner 的判斷）**：連線層失敗時（DNS 解不到、連線被拒），curl 的 stderr 會把 **host 與 port 印進公開的 Actions log**（例如 `curl: (6) Could not resolve host: <host>`）。token 在 URL 的 path/query 上，所以**憑證本身不會出現**（實測所有失敗模式的 stderr 都只有 status code 或 host:port，沒有 path/query）；會外洩的是「維護者的 inlet 掛在哪個 host」。GitHub 對 `secrets.*` 的自動遮蔽是拿**整個 secret 值**做字串比對，host 這種**子字串不會被遮**。
6. **secret 的存在性只在「需要它的那一刻」才第一次被驗證**。這條路徑只在 `failure()` 為真時執行，所以 secret 從沒設成功、被輪替或被誤刪，可以維持任意久而沒有任何跡象。**目前沒有**任何「每次 push-to-main（含綠的）就確認 secret 還在」的探測，也沒有低頻存活探測——要不要加是新功能，由 owner 決定。
7. **run 卡在 queued**（macOS runner 排不到）⇒ 這一輪永遠不會有 conclusion ⇒ 永遠不通知。

另外兩件形狀上的事：**被取消的 run 不會通知**（`failure()` 對 cancelled 為假，與上面「cancelled 不是紅」的立場一致）；**pull request 不會通知**（那是送 PR 的人自己的分支，紅就在他眼前）。`needs:` 那份 job 名字清單由 `bin/tests/main-red-notify-guard.sh` 守著——**新增任何一個 job 卻忘了加進去會紅**，而不是安靜地少通知一項。⚠️ **「每一個其他 job」包含 `auto-beta`（T-9fe3）**：它不是閘，但它做的事是發出站台實際會跑的那顆 release，而**發版在 `main` 上失敗，本身就是「已合併」與「使用者拿得到」默默漂開**——那正是 `auto-beta` 存在要堵的洞，不通知等於在旁邊再挖一個。邊只有這一個方向：`auto-beta` **不**能 needs `notify-main-red`（notify 只在失敗時跑，等它會讓 `auto-beta` 永遠不跑；兩邊互等就是 `needs` 循環，GitHub 會整份拒絕、零個 job 被排程）。

⚠️ **T-4d88 起,每一道檢查的做法只存在一份、寫在 repo 根目錄的 `Makefile`（一道檢查一個具名項目）**；workflow YAML 只負責裝釘好版本的 toolchain 然後 `bash bin/run-checks.sh <項目>…`，**裡面沒有、也不准有第二份模組清單或閘門清單**——要加請加一個 Makefile 項目。⚠️ **為什麼不是裸的 `make`**：rc 為 0 只說「沒有東西失敗」，不說「有東西跑過」——一個 recipe 被清空、被註解掉、或被一句提早的 `exit 0` 截斷的項目，會瞬間而且完全安靜地成功。所以每個檢查項目的 recipe **最後一個子句**印出自己的 `[oc-check-done] <項目>`，`bin/run-checks.sh` 則要求**它這次被點名的每一個項目**都出現了自己的那一句，少一句就 `exit 1` 並點名（實測兩顆 mutant：把 `scan-tracked-paths` 的 recipe 清空、以及在它中間插一句 `exit 0`，兩顆在裸 `make` 下都是 rc=0 全綠，走 `run-checks.sh` 都是 rc=1 並點名該項目）。這道保護不是新的：T-4d88 之前雲端 macOS 那一格就是把子集腳本 `tee` 起來再 grep 它的結尾標記，腳本被刪掉時這道保護跟著沒了家。**每一格只驗自己那一格點名的項目**，任何地方都沒有、也不該有一份「全部檢查」的清單。⚠️ **刻意沒有 `make ci` 這種彙總項目**(owner 裁定):彙總就是第二份清單,而沒人看的那份會漂。呼叫端各自點名要跑哪些項目。⚠️ 舊文說子集的定義寫在 `bin/ci-cloud.sh`／`bin/ci-macos-host.sh`——那兩支已經在 T-4d88 刪除,因為它們各自都得把檢查重述一遍,於是同一條規則在 repo 裡有三份、而且已經漂了。

⚠️ **workflow 裡的 go / node 版本釘選是承重的、不是衛生習慣**：一致性檢查斷言的是「重生的位元組與 committed 完全相同」，runner 的 toolchain 一旦浮動超前開發機，這一類就會在「碼完全沒問題」的情況下變紅。

⚠️ **合併前與合併後不在同一種機器上跑**：macOS runner 很少，所以 PR 上能在 Linux 跑的檢查都在 Linux 跑；推到 `main` 與手動發版那一輪在 macOS 跑。因此**只在 Mac 出現的錯，PR 不會擋下來**，合併後 `main` 那一輪才會變紅，而 `auto-beta` 等那一輪，所以在修好之前不會發版。真的需要 macOS 的檢查，PR 上也在 macOS 跑。怎麼分以 `.github/workflows/ci.yml` 的 `runs-on` 為準，`lint-ci-round` 會擋下「在 `main` 上也改到 Linux 跑」的改動。**哪一項跑在哪個 job,這裡刻意不列**(見根目錄 `AGENTS.md` 規則 6 與 9(e)——這種對照表正是會靜默過期、而且沒有東西會叫它的那種):要對號就讀 `Makefile` 的具名項目(`grep -nE '^[a-z][a-z0-9-]*:' Makefile`),以及 `bin/lib/ci-round.txt` 裡每一行 `<lane> <target>` 點名了哪個 lane 跑哪個項目(`cat bin/lib/ci-round.txt`)——⚠️ 不要靠 grep `ci.yml` 對號:擁有 lane 的 gate job 呼叫的是 `bash bin/run-checks.sh --lane "${{ github.job }}"`,那些行裡沒有 target 名字。⚠️ 舊文寫「讀那兩支腳本自己的步驟標頭」,那兩支(`bin/ci-cloud.sh` / `bin/ci-macos-host.sh`)在 T-4d88 已經刪除。**雲端流程的每一道閘都不用任何 secret，所以 fork PR 也能跑完整**——T-5d3b 之後 workflow 裡確實有一個 secret（`notify-main-red` 用的回呼網址），但它**不是閘**、只在 push-to-`main` 那條路徑上跑，而 fork PR 本來就拿不到 repo 的 secret ⇒ 對 pull request 而言上面那句性質一字未變。⚠️ 把 secret 加進**任何一道閘**就會改掉它（fork PR 會變成跑一份比我們小的檢查）。

**Go 測試一律 `-count=1`（T-bedc）**：跑 `go test` 的地方一律帶 `-count=1`——⚠️ **今天那個地方是 `Makefile` 的 `test-go` recipe，不在 `bin/ci.sh` 裡**（T-4d88 把每道檢查的做法收斂成 Makefile 裡唯一一個具名項目；舊文寫「`bin/ci.sh` 裡跑 `go test` 的那一步」與更舊的「CI step 1e」都已不成立，而子標籤本身就是會漂的東西，指它不如指下面那道守衛）。`-count=1` 是「不吃 go 的測試結果快取」，**不可省**。省掉的後果是實測過的——log 裡出現 `ok  ocwarden  (cached)`，那格綠燈認證的是一次**根本沒執行**的跑。兩個獨立理由：(a) 快取 key 只涵蓋 package 的**輸入**，不涵蓋測試真正碰的世界（port、時鐘、launchd、host fleet、staged embed assets 的**效果**），所以今天會紅的 package 照樣報 ok；(b) 它**結構性地藏 flake**——一個 suite 只在「第一個改到它輸入的 commit」上跑過一次，間歇性失敗於是被攤平到近乎零觀測機率，`[ci] all green` 變成在講快取而不是在講碼。可執行形式是 `bin/tests/go-test-nocache-guard.sh`（由 `bin/tests/run.sh` 派出）：它以**命令位置解析**（不是 substring grep——那會匹配到說明文字）掃全 repo 的 shell 腳本**以及 tracked 的 make 檔**，任何 `go test` 呼叫點少了 `-count=1` 就紅。⚠️ **掃描集合長出 make 檔是 T-4d88 補的**：呼叫點搬進 `test-go` 的 recipe 之後，只掃 shell 腳本的舊版本掃到 0 個呼叫點——那是空集合上的真空綠，連 mutant 都造不出來。注意 `go build` / `go vet` 的快取**刻意不管**：那是對編譯本身做 content-addressed，命中等價於未命中；只有**測試結果**快取會宣稱「行為被觀察過」而其實沒有。

改 Go 後只需 fresh build 驗證；`bin/ocagent`、`bin/ocwarden`、`bin/ocserverd` 若出現都是 gitignored build artifact，**永不 commit**。CI 一律編譯 source。部署 binary 由 `bin/release` / GitHub Release fresh build 產出。

**唯一的例外是 TCC 身分錨點 `dist/officraft/officraft`（owner 明確核可，T-5831）**：它是 launchd 的 responsible process，而 TCC 用 bytes 認身分，所以那份 bytes 本身就是要被審的東西。`.gitignore` 只放行 `dist/officraft/` 底下四個路徑，其餘 `dist/` 照舊全擋。它附兩份紀錄（`source.sha256` 與 `binary.sha256`），由 `bin/check-officraft-dist` 比對（`scan-tcc-anchor` 這個檢查項目；⚠️ 舊文寫「CI step 3」，T-4d88 之後已無編號步驟）；重建方式與**為什麼 build 一定要帶 `-trimpath -buildvcs=false`** 寫在 `dist/officraft/BUILD.md`。

## wire freeze

wire（HTTP OpenAPI 面、MCP tool 面）已凍結：**動 wire 一律 spec 先行**——先改 `spec/openapi.json`（+ owner 過目），再 `bash bin/gen-ocapi` 與 `bin/gen-routes` 重生、動碼。route table（`server/ocserverd/routes_gen.go`）由 `bin/gen-routes` 從 spec 產生，`make drift-routes` 逐位元比對；新 operation 在 `routes.go` 補一個權限方法之前編譯不過。

⚠️ **MCP tool 面的入口也是 `spec/openapi.json`，不是 `spec/mcp-catalog.json`（T-2590 起）**：目錄是 committed 生成物，由 `bin/gen-mcp-catalog` 從每個 operation 的 `x-mcp` 區塊渲染。動工具面 = 改該 operation 的 `x-mcp` → 跑 `bin/gen-mcp-catalog`（預設就地寫 `spec/mcp-catalog.json`）→ 兩個檔同批 commit。工具說明要寫伺服器的上限時，在 `x-mcp` 寫 `{{chat_body_max_chars}}` 這種名稱，產生時從 `docs/design/shared-values.json` 填入數字；名稱不存在會直接失敗。`make drift-mcp-catalog` 會把 committed 目錄跟重新渲染的結果逐位元比對，忘了重生就會紅。

CI 的 wire-freeze gate 擋任何未過 spec 的漂移；行為面由 `conformance/run.sh --target go` 收官。完整紀律見 [AGENTS.md](../../AGENTS.md) 的〈Verification, CI and release〉、產生器與兩道守衛的分工見 [spec/mcp.md](../../spec/mcp.md) §5。

## 發版指令(T-588c)

發版全部由 `bin/release` 負責,**不再有「印一行 `gh release create` 給人貼」的半套形式**(舊的 `bash bin/release <tag>` 已移除,打它會拿到非零退出 + 正確替代指令):

```
bin/release build   --beta <tag> --target <sha> --console <dir> --members <dir>
bin/release check   --beta <tag> --target <sha>
bin/release publish --beta <tag> --target <sha> [--no-settle]
bin/release publish --beta <tag> --target <sha> --dry-run [--console <dir>] [--members <dir>]
bin/release promote <tag> --notes <file> [--no-announce] [--dry-run]
```

🔴 **真正的發版在 GitHub Actions 裡跑**:`build` 建置並打包,`check` 驗簽章並用剛建好的程式再驗一次,`publish` 上傳。它們要簽過的清單,而私鑰只有 `sign-console` 與 `sign-release` 這兩個 job 拿得到(見〈發版時怎麼簽〉);少了任何一份就直接報錯、什麼都不發。在自己的 Mac 上用 `publish --dry-run` 彩排,它會連建置一起做,不需要 `--console` 和 `--members`,成品是沒簽的,不能發佈。`promote` 不重 build、不簽任何東西,在本機跑,也不需要金鑰;沒有 `release.signed` 的預覽版不能升成正式版。

平常不用指定版號:合併到 `main` 就會自動發一顆 beta(見〈主幹綠自動發 beta〉)。要自己選版號時,手動啟動 `ci` 這支 workflow:

```bash
gh workflow run ci.yml --repo pkyosx/OffiCraft --ref main -f version=vX.Y.Z
```

它先對 `main` 最新的 commit 跑完全部檢查,全綠才以這個版號發成 beta。版號只能是 `v<major>.<minor>.<patch>`(純數字、沒有前導零、每段最多 6 位),而且必須大於所有現存版本,否則不發。寫法不對,`linux-go-checks` 一開始就會變紅,其他檢查仍會跑完;取消這一輪再重新啟動即可。是不是大於現存版本,要到 `build-release` 才檢查。

🔴 啟動之後要自己去看這一輪的結果,`main` 又前進時什麼都不會發佈:

- 這一輪已經在跑:它會變紅並說明原因。
- 這一輪還在等前一輪 `main` 跑完:下一個合併會直接把它取消,**不會有任何通知**(GitHub 每組只留一輪在等)。

兩種情況都是重新啟動一次。`--ref` 不是 `main` 時只跑檢查,不發版。

- `build`(與 `publish --dry-run`)從 `<sha>` 切一個**丟棄式 detached staging worktree**(不是「當前 tree 乾淨就好」——bytes 來自你指名的那個 commit),在裡面 build、打包每個支援平台各一個 tarball(平台清單是 `bin/release` 的 `RELEASE_PLATFORMS`),**上傳前先驗 artifact**(每個 tarball 的 member list、每顆 binary 都是該 tarball 平台的執行檔格式、從 `go version -m` 讀 ocserverd 真正被 link 進去的 `appVersion`/`buildSHA`、`shasum -c`、簽過的清單)。`publish` 不建也不執行任何成品:重驗一次之後,**一次** `gh release create --prerelease --target <sha>` 帶齊全部 asset(所以不存在「release 已建立但 asset 只上傳一半」的視窗)。
- 🔴 **`build` 與 `publish` 都會先讀「這顆 commit 自己那一輪 GitHub Actions 的判決」,不綠就不建、不發(T-b65e 立閘;T-7e6c 換證據來源,owner 卡 `rc-56fecb4d5aa3`)**。它**不再自己重跑一輪 CI**,而是拿 `GITHUB_RUN_ID` 去問 Actions API 兩件事:
  - **綁定**:`/actions/runs/<id>` 的 `head_sha` 必須**逐字等於** `--target` 那顆 sha(另一顆 commit 的全綠對這棵樹什麼都沒說),而且回來的 `id` 必須就是我們問的那一個;
  - **判決**:`/actions/runs/<id>/jobs?per_page=100`(🔴 **不帶 `filter`**——預設 `filter=latest` 才會排除 re-run 的舊 attempt)裡,`auto-beta` 的那 **11 個 gate job 一個不少地出現**,且每一個的 `conclusion` **逐字 `== "success"`**。🔴 少一個 job **不會產生條目**(`paths-ignore`、拔掉 `needs`、改名),所以「看得到的都綠」對一個根本沒檢查的 round 也成立 ⇒ 點名比對是必要的;`!= "failure"` 也不行——實測最近 200 輪的 conclusion 是 success 168 / cancelled 23 / failure 7 / action_required 2,再加上前面紅了之後所有 gate 都是 `skipped`。
  - 讀不到、非 200、parse 不動、`total_count` 大於這一頁 ⇒ **一律當紅**(fail closed)。證據(兩份 payload)落在 `dist/release/ci/<short>-<utc>-<pid>/{run,jobs}.json`(per-run 唯一目錄,`mkdir` 非 `-p`,撞名硬錯)。任何一項不過 ⇒ 非零退出中止,**不 build、不打包、不上傳、不打 tag**。`--dry-run` **照跑**這道閘。
  - **憑證:有 token 就帶,沒有就匿名**。原本設計是**一律匿名**,理由是「repo 是 public,兩個 endpoint 匿名實測都 200」——但那是**在開發機上量的**,那台 IP 只有我們在用。GitHub 的**匿名配額是 60 req/hr per IP**,而 hosted runner 沒有自己的 IP;「匿名可以」對**唯一真的在發版的那個環境**從來沒被驗過。那裡失敗雖然是 fail closed(不會偽綠),但會**每一次發版都紅** = 上站通道整條斷。所以:讀得到 `GITHUB_TOKEN`／`GH_TOKEN` 就帶 `Authorization: Bearer`,兩個都沒有就走匿名。
    - ⚠️ **`build-release` 與 `auto-beta` 的 `permissions:` 都必須有 `actions: read`(`auto-beta` 另有 `contents: write`)**——job-level permissions 是**整組覆寫**,沒列到的 key 就是 `none`。少了 `actions: read`,token 會被拒、閘 fail closed、**一顆 beta 都發不出去**。`auto-beta-guard.sh` 的 **W3b** 逐字釘住這兩個 key(整個 map 精確比對)。
    - 🔴 **兩條路的判定式完全一樣**(綁定、點名、逐字 `== "success"`);憑證只決定請求怎麼發,**不決定判準多嚴**(G8b2／G8b3 直接釘住這件事)。
    - 🔴 **token 在但被拒(401／403)⇒ 照樣 fail closed,不退回匿名重試**。理由:那代表閘自己的接線壞了(workflow 就是為此才給 `actions: read`),誠實的答案是停下來;退回匿名會讓判決的**來源變得不確定**(同一次發版在不同日子用兩種方式驗,只能細讀 log 才分得出來),而來源可證正是這道閘存在的意義;而且它在「看起來最該保護」的那格根本沒用——匿名正是我們帶 token 要離開的那條路。代價是一次紅的 auto-beta(改 `permissions:` 幾分鐘可修),而靜默降級的代價是一個沒人說得出來源的判決。
    - **token 不進 argv、不落地**:用 `curl --config -`(從 stdin 讀設定),所以 `ps` 看不到、也不會留在 per-run 證據目錄裡(那個目錄比那次執行活得久)。log 只說用了哪一種模式,從不印值。
  - 🔴 **涵蓋範圍反而變大**:`bin/ci.sh` 的 29 個 target 裡**沒有 `macos-e2e`**(真瀏覽器 e2e),而那是全線唯一真正在驗行為的一項。舊的「自己重跑一輪」結構上**看不到它**,新的看得到。`bin/tests/release-guard.sh` 的 G2b 專門釘住「`macos-e2e` 必須在被檢查的清單內」,`bin/tests/auto-beta-guard.sh` 的 W1b 釘住那份清單與 workflow 的 gate set 不得漂移。
  - 🔴 **在 Actions 以外跑沒有這道閘**(owner 卡 `rc-538d9ca1ad1d` 明示接受):沒有 `GITHUB_RUN_ID`,也就沒有「這一輪」可讀 ⇒ **印警告(逐字說 NO CI VERDICT WAS CHECKED)後繼續**。沒有 Actions 簽過的清單時,走得到這裡的只有 `--dry-run` 彩排。⚠️ 這不是跳過開關:**沒有任何 flag / env / 參數可以關掉這道閘**,自動那條路(auto-beta)永遠在一個 run 裡,永遠會硬擋。舊卡 `rc-ffb4b06ad1d9` 的「no exceptions」是在「閘=本地跑一輪 CI」的前提下拍的,已被上面兩張卡取代。
  - **代價變了**:staging worktree 那一輪 10 分鐘以上的重跑**沒有了**,`--dry-run` 彩排也跟著變便宜。證據目錄仍**不會自動清理**(`dist/release/ci/`,gitignored,自己看著清)。
  - `promote` **刻意不再驗一次**:它不重 build,出貨的 bytes 就是那顆 beta 已經被這道閘驗過的 bytes。
- 🔴 **出 GA 前的那一輪由人自己跑,不在 `promote` 裡**:`publish` 那道閘讀的是雲端那一輪,裡面的 `e2e-isolation-guard` **一支 playwright spec 都沒跑**(它只驗 `run_all.sh` 的 wiring 形狀);真正跑瀏覽器的是 `macos-e2e`,但那也不等於 `bin/local-ci.sh` 的完整 pre-GA 輪。要在出 GA 前真的把 spec 跑過一遍,跑 `bash bin/local-ci.sh`(改到 live-agent 行為時加 `--live-agent`,會花錢),見〈CI〉。**這刻意沒有被接進 `bin/release`**——那會讓每一顆 beta 都多付一輪 e2e,而自動發 beta 是無人值守的。
- `promote` 把**既有且已驗過**的 prerelease 翻成正式版,**不重 build**——大家測的 bytes 就是出貨的 bytes。翻的指令是 `gh release edit <tag> --prerelease=false --draft=false --latest=true`,翻完**回讀** GitHub 實際存的東西:若 asset 集合在翻的過程中變了(有人偷偷重傳)那是**失敗**,不是警告;🔴 **若 `--latest` 沒有真的落地(`GET /repos/<repo>/releases/latest` 的 `tag_name` 不是這顆 tag)也是失敗**,以 `[release] VERIFY-FAILED [release-latest]` 非零退出,並印出可執行的下一步(`gh release edit <tag> --repo <repo> --latest=true`)——**下指令不等於做到**,漏設 Latest 不能只靠人記得補。`gh release view --json` 沒有 `isLatest` 欄位(2026-08-28 對 gh 2.93.0 量過),回讀改問 `/repos/<repo>/releases/latest` 這個端點、比對 tag 名。 這個回讀是**短 retry-with-backoff**,跟第 8 步 `settle_station` 同一套形狀(`OC_RELEASE_LATEST_TRIES`/`OC_RELEASE_LATEST_SLEEP`,預設 3 次、間隔 2s)——理由是 GitHub 沒承諾 `--latest=true` 在 `gh release edit` 回來的當下就反映在 `/releases/latest` 上,單發回讀量到「還沒生效」會印一個**假失敗**(release 其實設好了,腳本卻說沒設),那會訓練人忽略這道新守衛。仍然 fail-closed:重試預算用完還是讀不到就照樣 `exit 6`。
- 🔴 **`promote` 一定要帶 `--notes <檔案>`,它會先把這份檔案寫進 release 說明、讀回比對,通過才翻正式版**。不帶 `--notes` 直接報錯(每一版正式版都要有改動說明)。檔案是固定兩段:
  - `## What's changed`(**必要**;舊說明用的 `## 這版的改動` `bin/release` 仍然認得,新寫的一律用這個英文標題;站台不讀這一段):給所有人看的完整改動清單。**第一個非空行**必須整行就是這個標題(前面不能有任何字、不能有前導空白;行尾空白／tab 可以),段內至少一行非空內容。
  - `## Announcement for station owners`(**選填**;舊說明用的 `## 給站長的新功能公告` 站台與 `bin/release` 仍然認得,新寫的一律用這個英文標題;有的話必須在改動段**後面**,而且是檔案的最後一段——它後面寫的任何東西(`---`、署名……)都會被當成公告的一部分一起轉告):站台跑上這個正式版後(升級過去,或正在跑的 beta 被升為正式版)的下一次檢查更新,會讀說明裡標題**整行一字不差**為這行的那一段(到下一個 `## ` 行或說明結尾為止),交給助理轉告 Owner(`server/ocserverd/release_announce.go`)。段內不能有 `## ` 開頭的行(站台讀到那裡就停)、不能有 `===== ANNOUNCEMENT START`／`ANNOUNCEMENT END` 這類 `===== ANNOUNCEMENT` 開頭的行(不分大小寫),也不能有舊的 `===== 公告開始`／`公告結束` 這類 `===== 公告` 開頭的行(站台會拿掉;全形 `＝`、前面加 `>`／`*` 的寫法一樣擋)、標題後至少一行非空內容。超過 2000 字只印**警告**不擋:站台會截斷,段落**最後**的 full release notes 區塊會保留(同一行 `**Full release notes**: https://…` 或下面範例的兩行寫法都可以,舊說明的 `**完整說明**` 也認得;區塊超過 300 字、或後面還有別的文字,就不保留)。站台用它正在跑的那一版解析說明:要翻的 tag 裡 `server/ocserverd/release_announce.go` 不認得英文標題(或這台讀不到那顆 tag)時,`promote` 會自動把公告標題與 full release notes 標記寫成 `## 給站長的新功能公告`／`**完整說明**` 並印一行告知。
  - 除了這兩個標題,檔案裡**不得有其他 `## ` 開頭的行**;兩段順序固定、各最多一次。小標用 `### `。看起來像這兩個標題、卻不是一字不差的那一行(去掉 `#`、全形 `＃`、空白、零寬字元、`>`／`*`／`_` 與結尾的 `：` 之後,剩下的正好是標題文字:`##What's changed`、`### What's changed`、`##Announcement…`、`### Announcement…`、`##給站長…`、`## 這版的改動：`、前導空白、全形空白……)都**直接拒絕並報行號**——站台不會把它當成公告段,公告會無聲消失。內文句子裡出現這兩個詞沒有關係。
  - 🔴 **沒寫公告段時必須同時給 `--no-announce`;有公告段時不得給 `--no-announce`**。站台處理過那一版就不會再讀,GA 之後才補寫的,已經處理過那一版的站台讀不到(正在跑某一版 beta 的站,那一版之後才 GA 時,在下一次檢查更新時轉告)——漏寫補不回來,所以「這版不發公告」必須在指令上明講。沒有公告段的正式版、以及預發佈版本,站台什麼都不會送。
  - 寫入前 release 說明必須**只有** `publish` 自動寫的那一行(`OffiCraft <tag> (<平台>) — built from <sha>. Install: see install.sh.`,前後空白／換行不計),**或者正好已經是這份檔案會寫出的內容**(見下面「接續」);其他內容一律報錯、**不覆蓋**。寫入的內容是「那一行 + 空行 + 檔案全文」(檔案的 CRLF 寫成 LF),`gh release edit --notes-file` 寫完立刻讀回比對(忽略 `\r` 與結尾換行的差異),不同就報錯、**不翻正式版**。
  - **動 GitHub 之前**就報錯、什麼都沒改的:`[release] VERIFY-FAILED [notes-file]`(檔案讀不到)／`[notes-format]`／`[notes-announce]`(公告段與 `--no-announce` 不一致)／`[notes-read]`(讀不到現有說明)／`[notes-existing]`(現有說明不能覆蓋;若第一行仍是 publish 那一行,會印出還原指令)。`--dry-run` 一樣做這些檢查,印出將寫入的完整說明,什麼都不寫、不翻。檔案規則跟站台讀取端對齊,改其中一邊要一起改另一邊。
  - **寫入之後**才可能失敗的三處,release 都還是預發佈版本(站台不會轉告),而且都會印出可直接貼上的還原指令 `gh release edit <tag> --repo <repo> --notes '<publish 那一行>'`:
    - `gh release edit --notes-file` 回非零(GitHub 可能其實已經存了)、或說明寫好之後翻版失敗:**直接重跑同一行指令就會接續**——說明已經正好是這份檔案的內容時,`promote` 不重寫,讀回比對後直接翻版。
    - `[notes-readback]`(GitHub 存的跟寫的不一樣):重跑會被 `[notes-existing]` 擋,先貼還原指令把說明改回那一行再重跑。

  ```markdown
  ## What's changed

  - 修正……
  - 新增……

  ## Announcement for station owners

  (選填)一兩句這版的重點。

  ### 新功能
  - **功能名稱**：站長會看到什麼、怎麼用,一句話。
  - **功能名稱**：……

  **Demo 影片**  
  https://…

  **Full release notes**  
  https://…
  ```
- `--dry-run`:`publish` build + 驗完就停,印出它本來會跑的上傳指令,**什麼都不上傳**。彩排用這個。`promote` 見上面 `--notes` 那條。
- `--no-settle`:**不等站台升上來**(跳過第 8 步)。理由是 owner 2026-08-05 裁定一:OffiCraft 是大家自架的服務、不是這個 repo 在營運的 SaaS,所以「某台站有沒有升上去」不是發版的成功條件;而無人值守的 runner 根本連不到私人站台,不給旗標的話每一輪自動發版都會死在一個跟 artifact 無關的理由上。**只是明示的 per-invocation opt-out**:不給旗標就會等站台、等不到就紅,第 7 步的回讀與 build 前的 CI 閘都**不受影響**,而且開了旗標那一輪會印一行講明為什麼不驗、結尾成功訊息也**不會**宣稱站台已在那顆 commit 上。守衛在 `bin/tests/release-guard.sh`(E3/E3b/E3c/E3d):E3 是它的**陽性對照**——同一組假站台狀態(站在別的 commit),不帶旗標仍以 `station-settle` 失敗,帶了才回 0。

### 回讀查證(publish 的第 7、8 步)

發完不靠人記得手動確認。`publish` 會**問 GitHub 它到底存了什麼**並逐項要求:每個預期 asset 都在且 `state=uploaded`、size 非零、沒有多餘 asset、`targetCommitish == <sha>`、`isDraft == false`、`isPrerelease == true`;然後 poll 線上站台的 `GET /api/version` 直到 `git_sha` 對得上 `<sha>`(prefix,至少 7 字元)、且 `GET /api/health` 答 ok。**任何一項不合就 exit 6 並指名是哪一項**:`[release] VERIFY-FAILED [asset-uploaded]: …`。這條的可執行守衛是 `bin/tests/release-guard.sh`(由 `bin/tests/run.sh` 派出,即 CI step 0b;PATH-shim 假 `gh` + 假 `curl`,完全不碰網路、不建任何 release、不連任何站台)。

**回讀的 payload 形狀是「量過的」,不是猜的**(2026-07-26,對 `pkyosx/OffiCraft` 的 `v0.5.38` 實測 `gh release view --json assets,isDraft,isPrerelease,targetCommitish`):

```
isDraft False | isPrerelease True | targetCommitish fb89a69aad8c
{'name': 'checksums.txt',                         'state': 'uploaded', 'size': 181}
{'name': 'install.sh',                            'state': 'uploaded', 'size': 70730}
{'name': 'officraft-v0.5.38-darwin-arm64.tar.gz', 'state': 'uploaded', 'size': 16842394}
```

也就是 asset 子欄位 `name`/`state`/`size` 確實存在、`state` 就是字串 `"uploaded"`、`size` 是非零整數——正好是回讀真正依賴的三件事。**為什麼要特別量**:同一張票裡,`verify_artifacts` 的架構檢查就是因為「猜 `file -b` 的輸出順序」而寫成永不可能命中的 pattern(`file` 實際輸出 `Mach-O 64-bit executable arm64`,架構在最後),導致每次 publish 都死在 `[artifact-arch]`。假設外部工具的輸出格式是同一類 bug,所以這裡改成量。要改形狀前**先重量一次**。

**第 8 步的語意:publish 不觸發升級,它只「觀察」升級發生**(⚠️ 這一步可以用 `--no-settle` 明示地不做——見上面那條;第 7 步不行、沒有旗標關得掉)。站台是靠 owner 帳號上的 **auto_update** 自己去撿新 release 的,而 **prerelease 也算**:2026-07-26 實測,`v0.5.38`(`isPrerelease=true`)建立後約 **2–3 分鐘**站台自動升上去、`/api/version` 的 git_sha 回讀查證。預設等待預算 60 × 5s = 5 分鐘,約為實測延遲的兩倍。所以「發完等站台升上來」是**正確的流程期待,不是設計缺陷**;但若哪天 auto_update 被關掉,這一步就會**合理地**失敗,而失敗訊息會明講「只有這一項沒達成、asset 與 release 本身都對」,以免下一個人跑去查 artifact。⚠️ **這一步能成立的前提是那台站把兩個開關都打開了,不是 auto_update 的普遍行為**:`updater.receive_beta`(關著就只收正式 release)預設 OFF,沒有人替它寫;`updater.auto_update` 只有正式版的新站在首次認領時被寫成開(見下方〈主幹綠自動發 beta〉)。所以上面那個「若哪天 auto_update 被關掉」不是假想:預設狀態的站不收 prerelease,對它來說這一步不會發生才是常態。

## 主幹綠自動發 beta(T-9fe3)

**push 到 `main` 那一輪 check 全綠 ⇒ 自動發一顆 beta prerelease。** 沒有人要記得發版。owner 2026-08-05 兩條裁定:

1. **站台有沒有升上去不是成功條件**(自架服務,不是這個 repo 營運的 SaaS)⇒ 自動路徑帶 `--no-settle`。
2. **GA 不自動**:*自動*路徑(push 到 main 那一輪)**不碰** beta→final 的翻版子命令、不動 Latest 指向。owner 已知情接受「**他那台**會自動吃進每個 beta、而且沒有退版按鈕」⇒ **刻意不加任何保護、節流或確認閘**,要加就是在推翻一個已經做過的決定。
   - 🔴 **2026-08-28(rc-f9d284c0aef7)owner 改了這條的後半**:原本是「`.github/` 底下連那個子命令的名字都不准出現」,現在 GA **可以**有一顆 GitHub UI 上的手動按鈕,但**只有這個 repo 的 collaborator(write／admin)可以按**——workflow 第一個 step 去問 GitHub 這個 actor 的權限,不在檔案裡寫名字。仍然沒變的是「**選哪一顆 tag 是人的決定**」——workflow 只吃輸入,不自己挑。見〈GA 手動按鈕〉。

⚠️ **不要把這件事讀成「合併就等於上線」。** 自動發出來的是 **prerelease**,而一個站要真的換過去,`updater.receive_beta`(**開**了才連 GitHub prerelease 一起吃;關著就只收正式 release)與 `updater.auto_update` **兩個都得開**。兩者的常數、struct 欄位與 `getBool` 讀取全在 `server/ocserverd/settings.go`,DB 沒有那一列時不寫 dst ⇒ 維持 bool 零值 **`false`**(`auto_update.go` 是跑迴圈的地方,不是預設值所在)。唯一另外寫 `updater.auto_update` 的是首次啟用 `POST /api/auth/activate`:正式版(`appVersion` 不是 self-build 的 `"0.0.0"`)的新站在那個 transaction 裡存成 `true`;`receive_beta` 沒有人替它寫 ⇒ 預設狀態的站(新安裝或沒設過的舊站)都不收 prerelease ⇒ 對它來說「land ≠ 上站」完全沒變。owner 那台兩個都開著,所以會;別人的站要不要跟,是那個站主自己的設定。

實作分三塊,`.github/workflows/ci.yml` 裡只有呼叫、沒有邏輯(照該檔檔頭「WHAT runs 一律住在 repo 的腳本裡」):

- **`bin/next-beta-tag`** —— 唯讀算版號,`v<major>.<minor>.<patch+1>`(不帶後綴 —— rc-d388651a4e2a option 0 定案:發出來那一刻就叫 vX.Y.Z,不分 beta/final 兩種名字),基底是**現存最大 semver**。「現存」= **git tag ∪ GitHub release 的 tag** 兩者聯集(release 被刪掉會留下 git tag、手推的 tag 從來沒有 release,只讀一邊算出來的名字會撞);比較是 **semver 語意**不是字串排序(`beta.10` > `beta.9`,`v0.5.78` > `v0.5.9`),這也涵蓋轉正前遺留的舊式 `-beta.1` tag(不重寫舊 tag,只是新算出來的名字不再帶後綴);候選集合是空的就**硬失敗**,不會退回 `v0.0.1`(空集合的現實原因是查詢壞了,而那個「貼心的」退路會在一個有上百個 release 的 repo 上重發史前版號)。任一邊查詢失敗一律致命。腳本名字和「next beta tag」這個說法還沒改 —— 它已經不算 beta 了,改名是另一個決定(見 PR)。帶 `--as <version>` 時改為檢查指定的版號:格式要是 `v<major>.<minor>.<patch>`、每段最多 6 位,而且大於所有現存版本,通過就原樣印出。
- **`ci.yml` 的 `auto-beta` job** —— `needs` 是**全部** gate job(「主幹綠」必須是指全部檢查)加上前面每一個發版步驟,`if` 要求 `event_name` 是 `push` 或 `workflow_dispatch`(手動指定版號),而且 `ref == 'refs/heads/main'`,跑在 Linux(要在 Mac 上做的建置在 `build-release`),上傳前讀的是**這一輪 workflow 對這顆 commit 已經跑出來的判決**,不是自己另外跑一輪,`permissions: contents: write` **只掛在這一個 job**、workflow 層維持 `read`、用內建 `GITHUB_TOKEN`(無 PAT),沒有任何 secret。執行剛建好的程式的那一步拿不到 token,checkout 也不把它留在 `.git/config`。publish 那一步釘的是**觸發那一顆 commit**、不是 job 開跑時 `main` 指到哪,而值是**走 `env:` 進去的**(`OC_TARGET_SHA: ${{ github.sha }}`,`run:` 裡用加引號的 `"$OC_TARGET_SHA"`)——**不是把 `${{ }}` 直接插進 `run:` 腳本本體**。⚠️ 這一句以前寫的是插值形狀,而樹上早就是 `env:` 了;照舊文改回插值不會有任何東西紅(守衛只認語意、不認寫法,見下一條),所以這裡把實際形狀寫死。理由在 `ci.yml` 那段註解裡:插值是 shell 之前的文字替換,`env:` 不需要「值剛好安全」這種運氣。
- **`bin/tests/auto-beta-guard.sh`** —— 由 `bin/tests/run.sh` 派出(即 `make test-bin-guards`)。⚠️ **這是全 repo 唯一會解析 `.github/workflows/*.yml` 的東西**:曾經有一次改動本機全綠、GitHub 直接 startup failure(零 job、什麼都沒跑,而畫面上跟「沒紅」一樣),所以第一條斷言就是「它 parse 得動」,而且**拿不到 parser 是 FAIL 不是 skip**。parser 用 **ruby + 內建 psych**——hosted macOS runner **沒有 PyYAML**,ruby 兩邊都有;另有一組**陽性對照**先確認那個 parser 是真的(餵一份確定無效的 YAML 必須被拒、餵一份最小合法 workflow 必須被接受),因為「解析器有解析到」是其餘每條斷言的前提,而審查者實測用一個假 `ruby` 讓一份壞掉的 ci.yml 拿到滿分。其餘擋:`needs` 與**已宣告的 gate job 集合**的**差集兩個方向都必須為空**(判準是計算式不是列舉表:少一個 gate 會叫,把非 gate 的 job 塞進 `needs` 也會叫)。⚠️ **差集的對象是 gate 集合、不是「全部 job 扣掉自己」**——T-5d3b 的 `notify-main-red` 只在失敗時跑,`auto-beta` 等它就永遠不會跑,而 `notify-main-red` 又必須 needs `auto-beta`,兩條加起來會是 `needs` 循環、GitHub 整份拒絕零個 job。**哪個 job 是 gate 由 job 自己在 `ci.yml` 裡用 `# oc-job-role:` 標記宣告,並且由守衛強制**:沒標記、標兩個、值讀不懂、或文字掃描與 YAML parser 對「有哪些 job」看法不一致,一律 **FAIL 並點名那幾行**(分類不出來絕不默默歸邊);標記還要被佐證——宣告非 gate 的 job 必須把 `if` 釘在 `refs/heads/main`,宣告 gate 的不准釘,所以「給一道真的閘加 `if` 讓它在 PR 上跳過」不能拿來把它移出必等集合。⚠️ **另有 W1x:宣告 not-a-gate 的 job 集合必須恰好是 `{notify-main-red, auto-beta}`**——老實標、`if` 也釘對的**第三個**非閘 job 一樣會紅並被點名行號。理由是「離開 auto-beta 的必等集合」是一個有 owner 裁定在背後的決定:裁定豁免的 job 就是這道守衛裡 `RULED_EXEMPT` 列的那些,沒有別的名單;新增一個要先有它自己的 owner 裁定,再加進這道守衛,而那就是裁定要求的有意識動作。發版流程中自成一個 job 的部分另有角色 `release-step`:它**留在** `auto-beta` 的必等集合裡,`if` 必須和 `auto-beta` 相同,名單是守衛裡的 `RELEASE_STEPS`。其餘擋:`if` 兩個條件都在、`contents: write` 只在這個 job、`.github/` 底下**除了 `ga-promote.yml` 那一支之外不得出現** beta→final 那個子命令的名字、**也不得出現會搬動 Latest 指向或發佈 draft 的那組 `gh release edit` 旗標**(W4/W4b;而豁免的那一支要付代價,見 W4e)、publish 呼叫必須帶 `--no-settle` 且 `--target`／`--beta` 的值**在語意上**綁到觸發 commit 的 SHA 與算出來的 tag(走 `env:` 或直接插值都算,守衛不寫死其中一種形狀)、publish step 必須被 staleness 那一關 gate 住、checkout 必須 `fetch-depth: 0` **且** `fetch-tags: true`、`.github/workflows/` 底下**除 `ci.yml` 外只能有 `ga-promote.yml`、`go-security-bump.yml` 與 `watch-console-shell.yml`,第一個只能 `workflow_dispatch` 觸發,另外兩個只能 `schedule` 加 `workflow_dispatch`**(W4c/W4f)。版號規則本身用假 tag 清單直接餵函式測(`beta.9` vs `beta.10`、只有正式版、清單為空、撞名拒絕),**候選集怎麼湊出來的另有一組(S 段)直接驅動 `nbt_collect_candidate_tags`**:兩源聯集真的是聯集、任一源非零退出致命、任一源 rc=0 但回空**也**致命。
  - ⚠️ **兩個宣稱要讀窄**:①「GA 只能由具名的人手動觸發」實際保證的是「那個子命令的名字 + 那組旗標」這兩個形狀**在 `ga-promote.yml` 以外**不出現,加上那一支**確實帶著會擋人的權限閘**(W4e/W4eD 把它的 `run:` body 抓出來**真的執行**——餵一支假 `gh`,逐格驗 admin／write 放行、read／none／triage 擋、以及查詢失敗一律擋——不是讀 wiring);workflow 仍可經由它呼叫的腳本、`gh api` 或 REST 繞過這兩個形狀。②「主幹綠 = 全部檢查」實際作用域是 **ci.yml 這一個檔案內的 job**(GitHub 沒有跨檔 `needs`)。守衛原本用「只能有 ci.yml」來釘這個前提,現在改釘**真正的前提**:「ci.yml 以外的 workflow 一律只能 `workflow_dispatch` 或 `schedule` 觸發」——這兩種觸發的檔案在 push/PR 上排 0 個 job,所以 W1 推理的集合仍然等於 push 那一輪實際產生的集合。排程那一輪會在 main 最新的 commit 上掛自己的 check(失敗時那顆 commit 會出現紅叉),但 auto-beta 跑在 push 那一輪、`bin/release` 只讀自己那一輪的 job,兩者都不讀它。⚠️ **W1 本身沒有被放寬、也還是不能跨檔看**:要是哪天真需要一支帶 push/PR 觸發的第二個 workflow,那是要當場做的決定(併回 ci.yml,或把 W1 改成讀全部檔案),不是往白名單加一個 key。

**這條路徑上仍然沒有任何跳過開關**:`build` 與 `publish` 開始前讀那一輪 GitHub Actions 判決那道閘照跑(⚠️ T-7e6c 把證據來源從「自己跑一輪 `bin/ci.sh`」換成「讀該 commit 已經跑出來的判決」,閘本身沒有被移除也沒有被放寬,只是換了來源),第 7 步回讀照跑。

⚠️ **在 main 的 run 上重跑任何一個 gate job 或建置 job，會把 `build-release` 重新排進來，替同一顆 commit 再發一顆新版號。** 唯一的擋板是「這顆 commit 還是不是 main 的 head」，是的話 `bin/next-beta-tag` 只取現存最大版號加一，不檢查這個 sha 是否已經發過版。只重跑 `auto-beta` 不會：版本號只在 `build-release` 算，已經發過的版本號會被擋下。要在 main 上多量一次就等下一次合併，或在 PR 上量（`auto-beta` 在 PR 上不跑）；真的必須在 main 上重跑，就盯著 `build-release`，在它算版號之前取消整個 run。

### GA 手動按鈕(`.github/workflows/ga-promote.yml`,T-39a5)

owner 2026-08-28 於 rc-f9d284c0aef7 裁定:GA 可以在 GitHub UI 上有一顆手動 action,**但只有 seth / eva 可以跑**。那顆按鈕就是這支 workflow;「誰能跑」現在綁的是 repo 的 collaborator 權限,而非檔案裡的兩個帳號名。

- **只吃一個輸入**:要 promote 的 tag。**它不會自己挑**(不去找「最新那顆 beta」)——「決定是我下的」,workflow 只是執行手段。
- 🔴 **這顆按鈕現在一定失敗,不會發出正式版**:它呼叫 `bin/release promote <tag>` 但不帶 `--notes`(workflow 的輸入帶不了一份檔案),`bin/release` 就以「正式版請在本機用 `bin/release promote <tag> --notes <檔案>` 執行」拒絕。拒絕只寫在 `bin/release` 一處,workflow 沒有第二份發版邏輯;`bin/tests/auto-beta-guard.sh` 的 W4e5 釘住這支 workflow 只有一個 `bin/release promote` 呼叫、那個呼叫不帶 `--notes` 也不帶 `--no-announce`、沒有任何 step 自己 `gh release edit` 或帶翻版旗標,所以按鈕繞不過說明檢查。正式版請在本機跑,見上面〈發版指令〉。
- 🔴 **誰能按:本 repo 具 write／admin 的 collaborator,其餘一律擋。**
  job 的**第一個 step** 拿 `github.actor` 去問 GitHub `GET /repos/{owner}/{repo}/collaborators/{actor}/permission`,回 `admin` 或 `write` 才放行。owner 的裁定是「只有 seth / eva」;2026-08-28 實測本 repo 的 collaborator 恰好就是 `pkyosx`(admin)與 `8thEdition`(push),所以這是同一條裁定——只是寫成它真正依據的那個權限,而不是兩個會過期的字串。
  ⚠️ **GitHub 擋不住這件事**:`workflow_dispatch` 沒有「誰可以按」的設定,任何有 write 權限的帳號都能按,而 repo 隨時可能多出 read／triage 的 collaborator。所以閘在 job 裡自己擋,拒絕時紅、並印出被拒的帳號與 GitHub 回報的權限。**UI 權限不是替代品。**
  ⚠️ **fail-closed**:API 出錯、`gh` 不在、body 解不出來、欄位缺席——**一律擋**,沒有「查不到就放行」這條路。`bin/tests/auto-beta-guard.sh` 的 W4eD 餵一支假 `gh` 把這個 step 的 `run:` body 真的跑一遍來釘住這件事,W4e1 另外禁止 gate body 裡再出現任何寫死的帳號名。
  要改誰能按:**改 repo 的 collaborator 權限**,檔案裡沒有名單可編。
- **發錯正式版怎麼回退**(按鈕已發不出正式版,這是給本機 `promote` 發錯時用的;完整版寫在 workflow 檔頭,那裡是權威):
  1. **先止血**——`server/ocserverd/update_check.go` 讀 GitHub 的公開 release 頁:stable 頻道的站吃的是 GitHub 標成 **Latest** 的那一顆(`github.com/<repo>/releases/latest`)。所以決定 stable 站會不會吃到的是 **Latest 指標**,先把它移回上一顆正式版:
     `gh release edit <上一顆正式版 tag> --repo pkyosx/OffiCraft --latest=true`
  2. **再把按錯的 tag 翻回 prerelease**,讓 release 清單名實相符:
     `gh release edit <按錯的 tag> --repo pkyosx/OffiCraft --prerelease=true`
     ⚠️ 這一步**擋不住 beta 頻道的站**:它們吃 `releases.atom` 裡 semver 最大的那一筆,feed 不帶 prerelease 旗標,所以那顆 tag 對它們照樣在架上,直到發出更大的 tag 為止。
  3. **兩件都要回讀確認**——下指令不等於做到:
     `gh api repos/pkyosx/OffiCraft/releases/latest --jq .tag_name`
     `gh release view <按錯的 tag> --repo pkyosx/OffiCraft --json isPrerelease`
  ⚠️ **不要刪 release**。已經升上去的站不會因為刪掉就退回來(updater 沒有退版路徑),而那些 asset 正是有人現在跑著的東西。止血只是讓之後的 check 不再被 offer,**不是把已經出去的版收回來**。

### ⚠️ job 紅 ≠ 沒有 release(要人工清理的那一格)

`bin/release` 第 6 步 `gh release create` 在第 7 步回讀**之前**,而**全檔沒有任何 rollback**(沒有 `gh release delete`)。所以:

- **gate job 或前面的發版步驟紅** ⇒ `auto-beta` 根本不跑 ⇒ 確實沒有 beta。
- **`auto-beta` 自己在 upload 之後失敗**(回讀某一項不符、runner 中途死、asset 只上傳一半——`gh release create` 那句 die 訊息本身就寫著「check GitHub for a partially created release」)⇒ **留下一顆沒通過回讀的 prerelease,沒有人回收它**。

嚴重度分兩種:存成 **draft** 的無害(draft 不會出現在 `releases.atom`,也不會是 Latest,站台看不到);**asset 缺失或不全**的 prerelease **beta 頻道的站看得見**(`update_check.go` 只看 feed 裡 semver 最大的 tag,不檢查 asset),`auto_update` 開著的 beta 站會挑上它,然後升級在下載那一步拒絕(缺 asset = 無法驗證,什麼都不動);同一個 tag 連續失敗會退避重試(5 分鐘起倍增、上限 6 小時,`auto_update.go` 的 `autoUpdateBackoff`),直到下一次 merge 發出更大的 tag(或 owner 手動按升級)才重新從頭算。stable 頻道的站只跟 Latest,不受影響。

**人工清理**:確認 job 紅的原因在 upload 之後,然後
```
gh release view <tag> --repo pkyosx/OffiCraft --json assets,isDraft,isPrerelease
gh release delete <tag> --repo pkyosx/OffiCraft --cleanup-tag --yes
```
(`--cleanup-tag` 連 git tag 一起收,否則那個 tag 會留下來繼續參與版號計算與撞名。)確認清乾淨,再重新 merge,或手動啟動 `ci` workflow 指定版號(見〈發版指令〉)。

## macOS code signing —— 已整個移除(T-0398,owner 2026-07-31)

**這個 repo 不對 binary 做 macOS code signing,而且沒有任何開關可以打開它。**(站台和機器更新前驗的簽章是另一件事:公鑰寫在我們的程式裡,不需要電腦信任任何憑證,見〈發版時怎麼簽〉。) 原本的機制(`bin/codesign-artifact`、`bin/setup-codesign-cert`、`bin/build-release`、`bin/release publish --sign`、`OC_CODESIGN_*` 全套 env knob、`bin/tests/run.sh` 裡的 hermetic 簽章測試、`cli/ocwarden/selfupdate.go` 的 `signatureOf`/`codesignIdentity` 觀測路徑)在 T-0398 **全部刪除**——owner 拍板「全部拿掉,連手動簽章的逃生門一起刪」,所以不是預設關閉、不是留著等召回,是不在了。出貨的 binary 就是 `go build` 的產物(adhoc 簽章,cdhash 每 build 都變),`bin/release publish` 只有一種 builder。

**被抽掉之後什麼不再被守**:CI 原本有一道守簽章的檢查(`bin/tests/run.sh` 派出的,也就是今天的 `test-bin-guards` 項目),它守的是「預設路徑不碰共用 login keychain」「憑證檢查壞掉不可被讀成憑證不在」「`OC_CODESIGN_REQUIRE=1` 下絕不默默降級出 adhoc」。這些現在都不再被守——因為被守的東西整個不存在了,不是漏掉。要重新引入 macOS code signing,請當成一張新票、連守衛一起帶回來,不要只補一支腳本。

⚠️ **不要把這條跟 TCC 身分錨點搞混**:`dist/officraft/officraft`(launchd 的 responsible process)是**用 bytes 認身分**的,所以它 byte-pinned、`bin/check-officraft-dist` 在 `scan-tcc-anchor` 那個項目比對雜湊、裝過就永不覆寫。那套機制從來不依賴簽章憑證,**owner 核可保留,與本節無關**。

📌 **一份不隨簽章走的結論已搬家**:本節原本夾帶一份 repo 級的 shell 掃描結論(`pipefail` + 提前關 pipe 的消費者),它的主要案例當年是 `codesign-artifact`,但通則與逐檔判定跟簽章無關 ⇒ 見本文件最後一節〈shell 陷阱:`pipefail` 與提前關 pipe 的消費者〉。

⚠️ **兩句話都不要寫**:不要寫「不簽章的代價是 macOS 會重問 TCC 權限」,也不要寫「已證實 self-signed 對 TCC 完全無用」。self-signed codesign 對 macOS TCC 授權是否有效,**只是高度懷疑無效、從未有 100% 結論**(owner 2026-07-26;依據:在有簽章的那段期間他仍碰過不只一次授權詢問)。刪除的理由是**作業面的**:它卡測試又卡發佈。真的需要答案就在真機上量,拿證據回來。

## 安裝器內部

`bin/ocserver install` 的逐步細節（canonical layout、oc.toml 渲染、launchd plists、health check、首設啟用碼 banner、env override `OC_SERVER_ROOT` / `OC_SERVE_PORT` / `OC_CLOUDFLARED_CONFIG`）都寫在 `bin/ocserver` 檔頭註解與各 step 註解裡，那份是權威；tunnel 一律不代 provision，config + tunnel id + cloudflared binary 三者齊全才會掛 tunnel job。

## shell 陷阱:`pipefail` 與提前關 pipe 的消費者(T-da4b,已掃全 repo,結論=不動)

> **這一節與簽章無關,不要因為它的主要案例當年在 `codesign-artifact` 就把它一起丟掉。** 它原本寫在〈發佈簽章〉節裡,T-0398 移除簽章時搬到這裡並保留逐檔判定與通則——刪掉它的代價是下一個人碰到同一個構造時要重掃一次全 repo。

當年掃過全 repo **24 支**帶 `set -o pipefail` 的 shell script(其中 3 支——`codesign-artifact`／`setup-codesign-cert`／`build-release`——已於 T-0398 隨簽章刪除),逐一檢查 `| grep -q` / `| head` / `| sed -n Np` 這種「讀夠就關 pipe」的組合:writer 還在寫時消費者關掉 pipe,writer 吃 SIGPIPE(141),`set -o pipefail` 讓整條 pipeline 取 141。**結論是其餘一律不改**,因為判準不是「構造在不在」,而是**誤判往哪個方向倒**:

- **rc 根本沒被消費** → `| head -1 || true`(`bin/ocserver:103`)。`|| true` 吃掉 141,無害。(原本這裡還列了 `conformance/run.sh` 的 listener 查詢;**T-a3ba 已把它整段刪掉**——那行 `lsof … | head -1 || true` 換成「候選數 ≠ 1 就 FATAL」的 while-read 迴圈,`head -1` 的默默取第一個本來就是這張票要殺的東西,不再是本節的案例。)
- **倒向假紅(誤報失敗)** → `e2e_test/a1_zombie_e2e.sh:506/510/512`(`sed`/`head`/`tail | grep -qE`)、`e2e_test/tests_guard/run.sh`(`run_snippet` 的 `grep -q` 斷言)、`e2e_test/setup.sh:121`(`printf '%s' "$RESP" | py -c …`,T-a3ba 後 writer 是 builtin `printf` 而非 `curl`,窗更小)、`e2e_test/setup.sh:186`(登入取 token)。SIGPIPE → 141 → 測試紅／腳本中止。**吵,但不會騙人**,而且這些檔案 `bin/ci.sh` 只跑 tests_guard,其餘沒有活體證據可驗 —— 改了也證不了,是純 churn。
  > 行號是寫作當下的快照,會漂;以構造(不是行號)為準。上一版這兩行的行號在寫下時就已經對不上了。
- **倒向「看得見的 skip」**:**這是唯一另一個「檢查可能不執行」的方向**——`if <pipeline>` 守著一段可選的測試,141 讓它靜靜跳過而不是報錯。當年唯一的實例是 `bin/tests/run.sh` 裡 `openssl version | grep -q '^OpenSSL 3'` 守著一個 red control,而它**已隨簽章測試於 T-0398 一併刪除,repo 現在沒有這個構造的實例**。判準本身保留,因為方向分類是下面那條通則的一部分:當年它之所以可接受,是 else 分支會**印出 `skip — …`**、不是默默消失;再加上 `openssl version` 一口氣寫 ~25 bytes 就退出,窗開不起來。**新寫這種 guard 時要同時滿足這兩點。**
- **`echo "$VAR" | grep -q` 一律低risk**:writer 是 builtin、字串遠小於 64KB pipe buffer,grep 收到 EOF 前 write 早已完成。
- **通則(給後面的人):`pipefail` + 早關 pipe 只有在「141 會把某個 `if`/`if !` 翻成『壞事不存在』並讓流程默默往下走」時才是地雷。** 倒向紅、倒向可見 skip、rc 被 `|| true` 吃掉的,都不是同一種病。當年那個地雷是 `bin/codesign-artifact`(已刪):它是唯一一個誤判會**默默翻轉「出不出貨」**的點——`security find-identity | grep -Fq` 在第一行命中就關 pipe,憑證明明在卻被判成不在,於是默默降級出貨。修法是**把輸出整個收進變數再比對**(collect-then-compare),那支腳本已不存在,但**修法與判準對下一個同型構造仍然適用**。
