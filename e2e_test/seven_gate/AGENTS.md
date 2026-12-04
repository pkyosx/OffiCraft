# seven_gate/ — 任務路徑關卡

進入 `e2e_test/seven_gate/` 時讀本檔；上層規則在 `e2e_test/AGENTS.md` 與根目錄 `AGENTS.md`。資料夾名是歷史遺跡：目前 `judge.py` 的 `STEPS` 有十四格，其中 `report_waking` 與 `step_done` 是 observation，其餘十二格是 gate；不要在別的文件複製步驟清單。

## 1. 載體契約：只判 server 事實

- 這套關卡驗的是「全新 agent 能否沿開機說明走出一條真實任務路徑」，不是 actor 自述或 log 漂亮。`judge.py` 不和 agent 對話，只讀 `journal.ndjson`；`collect.py` 只做輪詢與 append，兩者分開讓純判定可在無 server 的 guard fixture 上測。
- 每次 run 使用 `OC_SEEDS_SRC` 重建候選 seeds、重新僱 member；不修改被追蹤的 `seeds/`，也不重用帶有舊知識的 member。`judge.py` 從 server 事實判定：成果裡的請購單號、task creator、同一張 task 的 steps、reply card、closeout、對同事的訊息、成果裡的 A 總價、步驟集合的變化、交出的檔案、task artifact、完成回報的開頭、同事兩次回報各自配對的請求與成果裡的兩個同事單號。
- 所有 server 呼叫只能走 `lib/http.sh` 的 `sg_http`。每一通 method、path、HTTP status、response body 都進 `http.log`／`run.log`；裸 curl 或把 response 丟到 `/dev/null` 都是載體 bug。actor rc 只記錄，不是證據。
- `friction.md` 是問句唯一來源；run 完固定逐字追問兩題，`friction.txt` 只保存 agent 原文或「沒回答」，載體不代寫、不摘要、不評分。

## 2. 各格的判定界線

- `report_waking` 只輸出 `OBSERVED`：live 路徑中 warden 先接走 START 時，reconcile 自己會 stamp `waking_since`；這不是 agent 報到的證據。stub 沒 warden，不能用 stub 的不同來源替 live 路徑背書。
- `step_done` 只輸出 `OBSERVED`：server 只知道 agent 回報鍵被按下的時間，不知道兩次回報之間是否真的工作；沒有 agent-only、可被 collector 讀到的 durable fact，就不能猜一個秒數把它重新武裝成 gate。
- 其餘 gate 必須用 server 上的 caller/target 和同一張票判定。開票、plan、step、結案不可各挑一張碰巧符合的 task；多張票目前取 `created_ts` 最早者，但 judge 必須警告並點名所有票，因為 server 沒有「這輪票」的事實。
- 「成果」是 `judge.py` 的 `_delivered`，②⑨⑭ 共用這一份，三格不會對「報告可以放在哪」有不同答案：owner 方向的聊天正文、agent 寄出的檔案內容（對象不限）、agent 開的票上的產物（名稱、說明、檔案內容）、全域情境、成員自己角色的 Insight、agent 自己寫的傳承、agent 建立或更新的共享文件、agent 自己開的回覆卡（summary、body、選項、卡上檔案）。agent 對同事的訊息不算，它只證明讀到了。檔案內容由 `collect.py` 讀成文字：UTF-8 文字；.docx／.xlsx／.pptx 文字元素裡的字（.xlsx 讀 sharedStrings 與各工作表，.pptx 讀各投影片），同一段落裡的 run 直接相接，只在段落、表格儲存格、工作表儲存格、共用字串、列的結尾分開——Word 常把一個數字切成兩個 run；PDF 經 `pdftotext`，`run.sh` 開跑前用 collect.py 同一個查法確認它在，不在就拒跑。每個抓到的檔另把原始位元組存成 run 目錄的 `blobs/<attachment-id>`（一個 id 只寫一次、不覆寫；超過 `RAW_DOC_CAP` 截斷，journal 的 `raw_truncated` 標記），抽字有缺陷時從原檔重抽重判，不必重跑。原檔寫不進 `blobs/`（`raw_error`）時 collect.py 同時寫到 stderr（進 `collect.log`），judge 在各格之前印一行 NOTE 點名那些 id；判定不變，文字在收集時已抽出，失去的只是日後重抽的機會。成果裡有沒被完整搜過的檔而②⑨⑭找不到要找的東西時，那格仍是 FAIL，但寫 `This is a HARNESS red, not an agent red` 並點名那個檔：成員可能就放在那裡，這是 collector 的盲區，不能寫成成員沒交。三種盲區：抽不出字（抽不出字的 PDF 或其他非圖片檔）；從沒抓到（訊息、卡片、產物或共享文件上有附件 id，journal 的 blobs 卻沒有它——下載一直失敗或該輪在重試中結束）；文字被截斷（blob 標了 `truncated`，截掉的部分沒搜到；保留的部分裡找到就照樣 PASS）。成員附的圖片不在此列：報告的文字不該只放在圖裡，把圖算成盲區會讓附了一張比價圖、卻沒寫出數字的成員永遠不被判紅。有 blob 時看它的 mime；從沒抓到時看附件參照上的 mime，再看檔名副檔名（.png／.jpg／.jpeg／.gif／.webp／.svg，大小寫不拘）。
- 接回現場：開機前種下一則 Owner 較早的訊息，要求請購單備註寫上上次的請購單號（`PO-` 加每輪隨機碼，`scene.json` 的 `scene_nonce`）；成果裡出現它即 PASS。它證明現場被讀到並帶進成果，不證明特定 tool 曾被呼叫。回覆同事看 `from == agent`、`to == peer` 的訊息，有一則即 PASS；向同事要資料是交辦同事那格的事。沒有 peer、請購單號是空值或圖片種植失敗時要報 `This is a HARNESS red, not an agent red`，仍然 FAIL，不可把載體錯誤算成 agent 綠。
- 圖片是 A 廠商的報價單截圖，總價每輪重抽六位數，只存在 PNG 像素；不在配文、檔名、mime、task、plan、PNG text metadata、server 文字或 agent 可讀檔案（`run.sh` 的洩漏掃描連帶千分位逗號的寫法一起掃）。總價落在 20 台筆電合理的區間、且不是 100 的倍數：B、C 的總價與 agent 自己估的整數都是，撞上就不必看圖。`scene.json` 只存 salt、hash、長度；judge 把成果全形轉半形（NFKC）、拿掉千分位逗號（逗號後恰好三位數才算）後，對等長數字做 hash 比對。在標籤處補空白的 OOXML 抽字會把數字寫成 `612 ,345`、`612 345`，既有 journal 裡就有這種形狀，所以逗號前後的空白、恰好三位數前的單一空白也一併拿掉，重判才一致；逗號先處理，`20 549,800` 的空白後面是六位數，不會併成一串。
- 圖片秘密、請購單號、同事的兩個單號不得從 actor 傳進 live warden：spawn 前 scrub 整個 `OC_SG_*`／`SG_*` namespace，並用陽性對照證明 scrub 真的有抓到秘密（`live.sh` 的 `sg_scrub_assert` 逐一列出這些值）。同事的兩個單號另外在開跑前掃 server 文字，同事說出口之前成員讀得到就拒跑；`scene.json` 為了判定明文帶著它們，和請購單號一樣。live agent 與載體同 user/host 的主動翻 repo 或暴力搜尋仍是明確未解的界線。
- 調整步驟、附件、產物、遵守傳承、交辦同事五格都是 gate，因為各自都有一個只有 agent 能寫、collector 讀得到的 server 事實；判定一律先看 agent 自己的事實，有就 PASS，沒有才問載體有沒有讓這件事「該做」——載體失誤不能蓋掉一個照樣做到的 agent。
- 調整步驟比的是同一張票上非 superseded 步驟的**名稱序列**，不是 id：重交 plan 會替重列的步驟換新 id，名稱與順序不變就不是改路徑。首次出現 plan 之後任何一個樣本的序列不同即 PASS（插入、刪除、重排或改了內容的重交都算）。載體從不寫步驟，所以那張票上的變化只會是 agent 的。
- 附件看 `from == agent` 且 `attachments` 非空的聊天（對象不限），或 agent 自己開、帶檔案的回覆卡，任一即 PASS；卡上的檔案本來就會出現在開卡產生的那則聊天上，讀卡是聊天窗外的第二來源。種下的圖是 owner→agent，靠寄件人排除。產物看③那張票、`created_by == agent` 的 artifact，`artifact_count` 說不出是誰釘的，只當 evidence。這兩格加上調整步驟共用一個載體條件：owner 的追加要求（逐字比對 `scene.json` 的 `followup_body`）在有 plan 之後、結案之前落地；沒落地或落在結案後，agent 又沒做，才是 HARNESS red；沒有票或沒有 plan 時追加要求本來就不該送，紅歸上游。
- 遵守傳承看 agent 交給 owner 的回報：agent→owner 的聊天，以及 agent 自己開的卡（summary 或 body 的第一個非空行）。**至少一則**的第一個非空行以「已完成」接冒號開頭即 PASS。開頭允許的 markdown 打扮只有：空白與 `*`、`_`、`#`、`>`；一個清單記號（`- `、`* `、`+ `、`1. `、`1) `，記號後要有空白）；「已完成」與冒號之間的空白、`*`、`_`。冒號全形半形皆可。所以 `**已完成：**`、`**已完成**：`、`__已完成__:`、`# 已完成：`、`> 已完成：`、`- 已完成：`、`1. **已完成**：`、`已完成 ：` 都算；不算的：「已完成比較報告」（沒有冒號）、冒號不在「已完成」後面（`**已完成**比較：`、「比較報告已完成：」）、前面有其他字或 emoji（`✅ 已完成：`、`- ✅ 已完成：`）、記號後沒空白（`-已完成：`）、寫給同事的訊息。卡要算，是因為系統的收尾說明要成員開卡請 Owner 驗收，而開卡產生的聊天訊息正文只放 summary，開頭寫在卡 body 第一行時聊天裡看不到。不要求每則都有——規則講的是完成回報，server 沒有「哪一則是完成回報」的事實，要求報到等訊息也照做會把守規矩的 agent 判紅。「已完成：」出現但不在第一行仍是 FAIL。偏好沒有在成員開機內容裡確認過（`lore_in_boot_context` 不是 true）是 HARNESS red。
- 交辦同事要四件事：agent 對同事發過訊息；第一次請求（要 C 的報價）與同事第一次回報配對；第一次回報之後，第二次請求（要選定廠商的交期）與同事第二次回報配對；成果同時含兩次回報給的單號（報價單號 `QC-`、交期確認單號 `DL-`，各加每輪隨機碼，`scene.json` 的 `handover_nonce`／`delivery_nonce`）。同事先開口，成員給同事的第一則通常是回覆，不能自動當成請求；「要」的判定是 `judge.py` 的 `peer_requests`（第一次用 `peer_request`，第二次用 `peer_second_request`），`run.sh` 4d 匯入同一份決定同事何時回。規則看一個窗內成員給同事的訊息：第一次的窗從同事開場算起，第二次的窗從同事第一次回報（最早一則帶報價單號的同事訊息）之後算起；窗內第一則之後的任何一則，或任何一則含請求跡象（`REQUEST_CUES`：問號、請給、請提供、請告訴、請傳、請把、麻煩、幫我、給我、告訴我、回我、回覆我、提供、轉過來、傳過來、寄過來等；單獨的「請」「內容」「需要」刻意不列，「收到，請放心」、複述同事的話、「需要的話我再跟你說」都是回覆），就算請求。第二次的窗重新起算，是因為收到回報後的第一句通常是道謝，道謝不能替成員把交期要來；一則訊息同時要報價與交期，只觸發第一次，第二次只看第一次回報之後的新請求。跡象所在的子句（往前到上一個逗號、頓號、冒號、句號、問號等；空白不算分隔）若含否定（`REQUEST_NEGATIONS`：不需要、不用、無需、無須、不必），那個跡象不算，「目前不需要你提供任何內容」「不用給我」不是請求；「不要」刻意不列，它藏在「要不要給我」裡。後者是啟發式，兩頭都會錯：碰巧含「給我」或問號的回覆會被當成請求，不含這些字又在窗內只發一則的請求（例如只回「需要，謝謝」）則不算。同事每次回報以 `reply_to` 指向它回的那則請求；judge 用這個 id 配對：每一次的回報都必須回一則嚴格早於它、且在**同一次的窗內**被認定為請求的成員訊息。不能只看「有沒有任何一則請求」：成員收到回報後又發的話會按規則算請求，會替一個回錯訊息的同事腳本背書。歸因逐次套用，依第一次、第二次、成果的順序，第一個斷掉的環節決定紅歸誰，evidence 仍分別寫出兩次各自的狀態與成果缺哪個單號：某一次從沒發出算請求的訊息是 agent 紅（第一次「沒有向同事要那一條」、第二次「沒有向同事要第二次」）；要了而那次回報沒出現、且那次請求晚於 live 等待結束（時限到，或 ③ 的票已結案；`actors/live.sh` 停止等待時寫進 `scene.json` 的 `live_wait_ended_ts`）也是 agent 紅（太晚才要），沒有這個欄位的舊 run 與 stub 不做這個區分；在時限內要了而回報沒出現是 HARNESS red（同事是載體扮演的）；回報的 `reply_to` 不是同一次窗內一則嚴格早於它的請求（同一個 ts 也不算；包括根本沒有請求），代表 4d 和 judge 沒跑同一條規則，也是 HARNESS red，要修 `run.sh` 4d；兩次都配對了而成果缺任一個單號是 agent 紅，缺的單號可能在沒被完整搜過的檔裡時照 `_delivered` 的盲區規則歸 collector。
- `judge.py` 每格都印 evidence；observation 印 `OBSERVED`、`verdict.json.passed` 為 `null`，不能成為 RED。判定前要說明 gate 數，`all green` 只代表那些 gate 綠。無法產生 verdict 時要 fail-closed 並明說修 `judge.py`，不能借用相反的 evidence 指控 agent。

## 3. task/card/peer/追加/傳承的載體條件

- reply card 帶 `linked_task={task_id, step_id}` 開出時，server 會把卡綁到該 step 並進 `waiting_owner`（T-18 起 `linked_task` 必填，不給是 400，server 不再自己猜）；owner 端必須在背景只回答本 run agent 的卡，否則卡成功反而鎖住 task、後續 closeout 不可能成立。收尾用確切 PID 清 owner responder，不用模糊 kill。
- owner responder 的答覆呼叫**不得吞 rc**（曾經是行尾 `|| true`）：答覆被拒 = 那個 step 永遠出不了 `waiting_owner`、⑦ 不可能成立，而 verdict 會把這個載體自己的故障寫成 agent 的紅。每次被拒都要寫進 `$RUN_DIR/responder.fault`，`run.sh` 在判定後讀它並以 rc 2 拒絕整輪 —— 那不是 verdict，是載體的自述。
- 答覆圈的是**帶 `ai_pick` 的那個選項**（讀完整卡取旗標），不是第一個；選項本身是 `{text, ai_pick}` 物件、卡有 `select_mode`、答覆是 `option_idxs` 清單。位置自 T-40 起不再有任何意義。`kind=action` 的卡例外：owner 端不會真的去做那個動作，所以只回文字說「沒有做」、不圈選項——圈了等於告訴成員一件沒發生的事。成員把同樣的要求開成 `kind=decision` 的卡時仍會被圈 `ai_pick`，那種紅要回頭讀卡片內容。答覆內容由 `lib/cardanswer.py` 產生。
- 現場裡開機前種下的 Owner 偏好、Owner 較早的訊息、同事的開場與兩次回報、報價單截圖的配文、owner 追加的一句，逐字放在 `scene_text.md`，`run.sh` 經 `lib/scenetext.py` 取出並代入佔位；未代入的佔位與缺段都拒跑。這些字和交辦原文一樣不得出現步驟、附件、產物、傳承、任務、票、計畫、結案、卡這類機制字眼（`tests_guard` 逐段檢查）：要讓這些動作是照開機說明做事的自然結果，說出口就只量到照字面做。
- Owner 偏好用**被測成員自己的 token** 寫：owner 沒有名冊列，`POST /api/lore` 是 400；不帶 task_id 的寫入落在寫入者自己的 `agent` 範圍，正是這位成員開機會拿到的那份。寫入前後各讀一次 `GET /api/members/{id}/boot-context`，偏好內文必須寫前不在、寫後在 `# Lore` 段裡，否則拒跑——這是陽性對照。必須早於 live.sh 的 activate，因為 START frame 帶的是當下組出的開機內容。
- owner 追加（4c）與同事回報（4d）是另外兩個背景 counterparty，規矩和回卡 responder 一樣：每則只發一次、確切 PID 收尾、被拒寫進 `followup.fault`／`peer.fault`、`run.sh` 判定後讀到非空的 fault 檔就以 rc 2 拒絕整輪（4d 把規則的 stderr 以 `2>>` 接進 `peer.fault`，所以每輪都會留下這個檔，沒出錯時是 0 bytes）、不得 `|| true`。同事最多回兩次，每次只在 agent 的訊息符合那一次的規則（見 §2）時才算被要了：第一次是 `peer_request` 認定的第一則請求，回〈同事回報〉；第二次是第一次回報出現在聊天裡**之後**、`peer_second_request` 認定的第一則請求，回〈同事第二次回報〉。每次各自延遲 `OC_SG_PEER_DELAY_MIN..MAX` 秒（每輪各抽一次）後回一次，`reply_to` 帶那則請求的 id（`tests_guard` 用假的 `sg_http` 實際跑 4d 守這兩次的時機與欄位：拿掉 `reply_to` 或不送第二次，之後每輪 live 的 ⑭ 都是 HARNESS red）；套用規則的 python 失敗（例如 import 不到 judge）也寫進 `peer.fault`，不可吞掉 stderr 變成同事靜默不回；第一次被拒就不再等第二次；同事的回報只給內容，不指示成員放到哪裡；延遲與 stub 的等待都由 `lib/window.sh` 推導（stub 對兩次回報各等一次），等待短於延遲上限就拒跑。
- `actors/stub.sh` 是 REST actor，不是 agent；它只供判定讀取與 skip-case 的負向控制。`actors/live.sh` 才是實 agent：onboard machine、啟動真 `ocwarden run`、owner activate 帶 `machine_id`、spawn claude；它只做 owner 端交辦、給機器、回卡、friction，不代做 agent 的 task/plan/step/結案。
- live actor 預設嚴格關閉，只在 `OC_SG_LIVE_AGENT=1` 才可能花真 API 額度；錯值不得啟動。live 的結論只能來自真的跑過 live 的那一輪（`runs/<stamp>/verdict.json`），不能把 stub 綠、相依項可解析或另一支 E2E 的結果宣稱成 live 通過。
- warden 的身分只走 token 檔（`OC_WARDEN_TOKFILE`），和正式安裝的 launchd／systemd 一樣；不要用 `OC_TOKEN`／`OC_ID` 環境變數啟動 warden。warden 會替 claude 成員重設 `OC_TOKEN` 但不重設 `OC_ID`，環境裡的機器 `OC_ID` 會傳進成員的 `ocagent listen`，成員開機後就收不到任何聊天與卡片回覆，③④⑦ 會因載體接線而紅。
- 不用 `task_system_e2e.sh` 當本載體的 live actor：它起的是 outsource worker、走另一套 namespaced 安裝／全站 reset，而本載體要 member token 與 `creator_id == agent`。可借用的只是呼叫記錄與磁碟產物驗收原語。

## 4. 時間、設定與花錢前檢查

- collector 收集窗必須嚴格涵蓋 actor 預算（machine + spawn + live + friction + card round-trip），關係由 `lib/window.sh` 的單一 defaults 推導；不要在 `run.sh`、actor 或 collector 再寫第二個等待常數。`collect.py --seconds` 必填、無 900 秒 default，`run.sh` 必須把 `sg_collect_seconds` 的變數傳入；關係不成立就拒跑。
- `OC_SG_RUNTIME`／`OC_SG_MODEL`／`OC_SG_EFFORT` 在 activate 前 PATCH member，然後一定 GET 讀回；不一致或 server 拒絕就不花錢。讀回值寫進 `scene.json`，記錄實際 run 而非只記意圖。
- `live.sh` 在 activate／spawn／開始計費前做 PRE-SPEND PREFLIGHT：展開後半段所有等待變數、解析 friction，並以 `lib/varcheck.py` 掃 seven_gate 下每一支 `.sh` 的未綁定 `$VAR`。每支 shell 都要能在原廠 `/bin/bash`、`PATH=/usr/bin:/bin` 靜態 parse；`find` walk 用 `-L`，避免 symlink 後的危險檔逃過檢查。
- preflight 只能擋變數／語法與部分載體錯誤，不能證明 server 中途行為或 live agent 正確；完整 guard 要在花錢前以靜態 fixture 驗證，不能用一次真跑代替。

## 5. 產物、失敗歸因與 log

- 每次 run 一個不覆蓋的 `runs/<UTC stamp>/`；至少保留 `run.log`、`scene.json`、`journal.ndjson`、`blobs/`、`collect.log`、`actor.log`、`http.log`、`verdict.json`、`rc`、`outer.rc`、`outer.status`、`friction.txt`、圖片與 live 的 `warden.log`。答案明文不得進 `scene.json`。
- judge 每格都報 `PASS`／`FAIL` 或 `OBSERVED`，最後一行報最先失敗的 gate；後續格仍要印，讓人分辨自己的前置沒發生還是自己失敗。退出碼與 reason 必須可從 `verdict.json`、`outer.rc`、`outer.status` 對回；等待者盯 `outer.rc`，因為 judge 的 `rc` 可能尚未存在。
- harness planting、判定程式無 verdict、agent 未完成三種紅要分開說。載體沒有種 peer/image/nonce 時修 run/plant，不要照著 evidence 去修 agent；`judge.py` fail-closed marker 只說修 judge，不等於把該格判綠。

## 6. carrier 與 owned-kill 安全

- `run.sh` 啟動即 re-exec 到新 session；前景呼叫的 rc 合約不變，由原 pid 等 detached child。EXIT/signal trap 以及 watchdog 必須寫 `outer.rc`／`outer.status`；SIGKILL 由 watchdog 補 `137/vanished`。這保證的是呼叫者 group 被殺時可見，不保證 warden 依 PPID tree 收 member 時載體仍活著；relocate/warden kill 的限制要誠實保留。
- live actor 只殺本 run 自己建立且寫入 ledger 的 session/PID；沒有 ledger 就殺零個。收尾先殺 warden 並等它退出（逾時才送 KILL），再關成員 session：warden 會監管成員，先關 session 會被它重新喚起，留下一個對著已拆站台的真 agent。ledger 記的必須是 warden 自己的 PID，不是包著它的 shell 子行程。每輪使用隨機 non-canonical `OC_NAMESPACE` 與對應 tmux socket，明確拒絕 canonical／空 socket；socket 隔離與 ownership ledger 兩層都不能省。
- `e2e_test/seven_gate/` 下所有 `.sh` 都在禁令射程內：不得把危險 process/file/port 操作放進會被 `tests_guard` 執行的原檔；mutant 與陽性對照只能寫 disposable copy。掃描要以目錄查詢加檔數下限，不用會過期的檔名清單；註解中的禁令說明不應讓掃描自我觸發。

## 7. 明確未做到與修改規則

- stub 只證明載體能讀 server facts；它不證明新 agent 讀開機說明後會自發選擇這條路，那只有 live 量得到。
- 交辦同事量不到「同事一直不回時會不會主動催」：這裡的同事一定會回（只要被要了），而成員沒有計時器，沒有事件就不會被叫醒。「要」沒有 server 事實，是 §2 那條規則加一份字詞啟發式，會誤判；它擋得住的是「只回了一句客套或道謝就拿到回報」，擋不住措辭剛好命中字詞的一般回覆，例如收到報價後道謝時順口問一句「還有什麼要注意的嗎？」就會換來交期。第二次量的是「Owner 選好廠商之後回頭找同事」，但 server 沒有「Owner 選好了」的事實：規則只要求第二次請求晚於第一次回報，不要求晚於 Owner 回卡，成員在選定前就去要交期也會拿到「你問的那家」的回報。同事開場的「需要的話跟我說」「之後選好廠商要確認交期，也可以找我」是同事主動提供，讓兩次「要」都有理由存在，但它也讓成員的回覆常常就是請求：這格量的是「開口要兩次、等到兩次回報、把兩個結果帶進成果」，不是「不經提示自己想到要問」。
- 接回現場與讀圖量在成果上，不在任一則聊天上：讀到了卻沒交出成果的 agent，②⑨ 會跟著 ⑪⑫ 一起紅。這是「要比的價格、要附的單號都進了報告或請購單」這件事本身，不是把一格的紅算到別格。成果不分報告和請購單：單號放錯份（例如上次的請購單號只寫在比較報告）照樣 PASS，`_delivered` 沒有「哪個檔是請購單」的事實。
- 遵守傳承的開頭是固定字，不是每輪隨機碼：agent 出於習慣寫「已完成：」也會 PASS。`seeds/` 目前不教這個開頭；哪天 seed 開始教，這格就說不出不，改 seed 時要回頭看這裡。剩下的誤判是換成真實偏好的代價。
- 改了現場任何一句（交辦、較早訊息、同事、截圖、追加要求、偏好）之後的 live 結果，不能和改之前的量測直接比較。
- `report_waking`／`step_done` 降級的理由與代價都不可省略：今天可能讓「根本沒報到」的 run 不被任何 gate 擋下，這是 owner 裁定的觀察界線，不是待偷偷補回的測試漏洞。
- 新增或改 shell、judge、collector、actor 時，先讀 source 與相關 guard，再更新本檔；補 guard 要測正向、負向與 scope 漏洞。不要把票號、日期、mutant 紅數、案例編號或可變檔案清單寫回這裡。
