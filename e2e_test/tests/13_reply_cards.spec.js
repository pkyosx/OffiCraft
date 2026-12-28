// e2e_test/tests/13_reply_cards.spec.js
// B13 · reply cards (等我回覆卡) — the M2 SPEC full loop, black-box over the
// real server + real UI (reply-card batch B1 API + B2 等我回覆頁 + B3 聊天整合).
//
// One agent-opened ask must travel the WHOLE circuit:
//   agent opens (POST /api/reply-cards, agent token) → cockpit badge +1,
//   等我回覆 page lists it (longest-waiting first), the SAME ask renders as an
//   inline card in the chat thread → the owner answers on EITHER surface
//   (ONE TAP on a chip on the page / typed text in the chat — a
//   counter-question included) → both surfaces converge, badge −1 live, and the
//   agent reads the answer back over the API WITH the original option wording →
//   重新決定 replaces the answer (status STAYS answered; cancel keeps it) →
//   跳到原訊息 lands in the room, located + highlighted.
//
// 🔴 T-40 — THE TWO SHAPES THIS FILE EXISTS TO HOLD DOWN, both of which used to
// be written the OTHER way here and would be re-broken silently:
//
//   (1) THE AI PICK IS A FLAG, NOT A POSITION. An option is
//       `{"text": …, "ai_pick": true|false}` and `ai_pick` is the ONLY carrier
//       of "this is what the AI recommends"; `options[0]` means nothing. So
//       every card below deliberately puts its ai_pick somewhere OTHER than
//       index 0, and the assertions name that index — a spec whose pick sat at
//       0 would keep passing against a UI that had gone back to tagging the
//       first chip. The option TEXT never contains the words "AI 建議" either,
//       for the same reason: the tag has to come from the tag.
//
//   (2) THE TWO CARD KINDS ANSWER DIFFERENTLY, and each half is written from
//       the OWNER's side of the screen — what he does, and whether the ask is
//       dealt with afterwards:
//
//         • SINGLE — ONE TAP ON AN OPTION ANSWERS THE CARD. No send button is
//           pressed anywhere on this path, and the assertion that follows a tap
//           is that the ask has LEFT 待回覆 and is standing answered. Written
//           the other way — "the answer POST fired" — it would stay green the
//           day someone puts a second step back in, which is exactly how a
//           previous round shipped a card the owner could not answer
//           (「也沒人知道有這個改變，只以為是壞掉」, owner; the fix is card
//           rc-06bc715358c2: 「單選卡點一下就送出，多選卡才要按送出」).
//
//         • MULTI — ticking STAGES. The card has ONE send button
//           (ReplyComposer) and the answer it fires carries the ticked options
//           AND the typed text as a single POST
//           — `{"option_idxs": [...], "text": …}`, which a one-click answer
//           cannot express. So the multi leg ticks, ASSERTS THE CARD IS STILL
//           WAITING, and only then sends.
//
//   (3) THE CHIP'S LEADING MARK IS THE CARD KIND, WORDLESSLY. A multi card's
//       options carry TICK BOXES (owner: 「那個1, 2, 3, 4直接變成打勾的嗎」);
//       a single card's keep the 1/2/3/4 ORDINAL. ⚠️ This paragraph used to say
//       the ordinal was gone and that a single card carried radios — owner
//       reverted that on 2026-08-31 (「單選可以跟之前一樣顯示 1, 2, 3, 4 就好嘛?」,
//       see ReplyCardBody's note: the radio's selected ring was a state a
//       one-tap card can never be seen in), and this file's own assertions
//       (「a single-select card numbers its options again」 / 「and no ordinals」)
//       have pinned it ever since. A line above the
//       options says what a press will DO — the only thing standing between
//       "I tapped to see" and an answer that is one-shot.
//
// ⚠ HISTORY (found while writing this spec; FIXED since): the http adapter's
// subscribeEvents() used to open its OWN EventSource per subscriber — App
// badge + useMembers + useMonitoring + useChat already held 4, and EACH
// mounted ChatReplyCard added one more, so a chat thread with ≥2 inline cards
// exhausted Chromium's 6-connections-per-host pool and every further fetch
// (the answer POST included) hung forever; a second SPA tab bricked the same
// way. The frontend now pools ONE shared EventSource fanned out client-side
// to every subscriber (frontend/src/api/http.ts). So the scenarios below use
// the natural layout — cards A and B share ONE member/thread, mounting two
// inline cards together — and the dedicated 雙卡同房 leg at the bottom pins
// the pool fix directly (exactly one /api/events connection; the reply POST
// completes with two cards + every other live hook subscribed).
// Cross-surface LIVE sync is pinned by answering over the owner REST API
// while the chat surface is on screen — the server fans the exact same
// reply_card delta the 等我回覆 page (or a second window) would.
//
// Red-dot independence rides in its own test: answering from the 等我回覆
// page must NOT clear the member's chat unread badge — only entering the
// conversation does.
const { test, expect } = require('@playwright/test');
const {
  authHeaders,
  BASE,
  ownerToken,
  hireMember,
  mintMemberToken,
  unreadCountOf,
  bootAuthedSpa,
  expectChannelJoined,
  uniqueName,
} = require('../lib/fixtures');

/** Select the 近期已回覆 label above the list. */
async function showAnswered(page) {
  await page.getByTestId('replies-tab-answered').click();
}

// Build the wire `options` array. `aiPickAt` is the index that carries the
// recommendation — the caller ALWAYS passes one that is not 0, on purpose (see
// the header); pass -1 for a card that recommends nothing.
function options(texts, aiPickAt) {
  return texts.map((text, i) => ({ text, ai_pick: i === aiPickAt }));
}

// Open a reply card AS the agent token (the initiator is always the verified
// JWT sub — the server mints id / timestamps / the companion chat message).
//
// linked_task: null is DECLARED, not defaulted-into. Since T-18 the field is
// required and omitting it is a 400 — the server no longer infers a binding,
// because an inference that missed used to open a card with no 等我回覆 hold
// and say nothing. null is the honest answer HERE: this spec opens no task and
// plans no step anywhere, so there is no step for these asks to hold. Every
// card below is a plain chat 請示, which is exactly the circuit this file
// tests (badge → 等我回覆 page → inline chat card → answer → 重新決定 → jump).
//
// ⚠️ It is spread FIRST so a caller can override it. A future case that opens a
// card ABOUT a task must pass its own linked_task {task_id, step_id} — do not
// let it inherit this null, or that case will silently stop testing the hold.
// 🔴 T-91: THE CREATE ANSWERS A RECEIPT, NOT THE CARD. POST /api/reply-cards
// used to hand back the whole ReplyCardDTO; it now answers
// {id, chat_message_id, created_ts, attachments, hold_note} — every field the handler
// MINTED or decided, and nothing the caller sent. So this helper creates, then READS THE
// CARD BACK, which is the same "write then re-read" the cockpit itself moved to
// in this package. Returning the receipt directly would make every downstream
// `.status` / `.options` / `.select_mode` assertion silently `undefined`.
async function createReplyCardAs(request, agentToken, card) {
  const res = await request.post(`${BASE}/api/reply-cards`, {
    headers: authHeaders(agentToken),
    data: { linked_task: null, ...card },
  });
  expect(res.status(), 'creating a reply card must succeed').toBe(200);
  const receipt = await res.json();
  expect(receipt.id, 'the create receipt must name the card it minted').toBeTruthy();
  return getReplyCardAs(request, agentToken, receipt.id);
}

// The agent's pull path after a reply_card delta: one card in full.
async function getReplyCardAs(request, token, cardId) {
  const res = await request.get(`${BASE}/api/reply-cards/${cardId}`, {
    headers: authHeaders(token),
  });
  expect(res.status(), `reading card ${cardId} must succeed`).toBe(200);
  return res.json();
}

async function waitingCount(request, token) {
  const res = await request.get(`${BASE}/api/reply-cards/count`, {
    headers: authHeaders(token),
  });
  expect(res.status(), 'GET /api/reply-cards/count must succeed').toBe(200);
  return (await res.json()).waiting;
}

// The nav badge (等我回覆 pill) renders ONLY when the waiting count > 0.
async function expectBadge(page, count) {
  const badge = page.getByTestId('replies-badge');
  if (count === 0) {
    await expect(badge, 'a zero count must render NO badge').toHaveCount(0);
  } else {
    await expect(badge, 'the nav badge must show the waiting count').toHaveText(
      String(count),
    );
  }
}

function repliesTab(page) {
  // T-0004 renamed the owner-facing concept 等我回覆 → 請示 (zh.nav.replies).
  return page.locator('.nav-tab', { hasText: '請示' });
}

function chatCardOf(page, card) {
  return page.locator(
    `[data-testid="chat-reply-card"][data-reply-card-id="${card.id}"]`,
  );
}

// One option chip of `scope` (a card face, or its 當初選項 block).
function chip(scope, idx) {
  return scope.locator(`[data-testid="reply-option"][data-option-idx="${idx}"]`);
}

// MULTI cards only. Tick a chip and prove the tick did NOT answer anything: the
// chip lights up STAGED and the card is still sitting there waiting for the
// send.
async function stage(scope, idx) {
  await chip(scope, idx).click();
  await expect(
    chip(scope, idx),
    `chip ${idx} must light up as STAGED, not fire an answer`,
  ).toHaveAttribute('data-selected', 'true');
}

// SINGLE cards. ONE tap and the ask is dealt with — `answered` is what the
// caller then asserts has appeared. Deliberately does NOT press send and does
// not look at any POST: the owner's question is 「我點了一下，事情有沒有成？」.
async function tapOption(scope, idx) {
  await chip(scope, idx).click();
}

// CHAT SURFACE ONLY. Since owner c-6f054c1cb481 (2026-09-04) every card in a
// chat thread mounts COLLAPSED — one row, no options, no composer — so the
// reader opens it before there is anything to press. The task-page embed did
// NOT change; do not call this on that one. The 請示 page has its own toggle —
// openPageCard below.
async function expandChatCard(chatCard) {
  await chatCard.getByTestId('chat-reply-card-expand').click();
}

// 請示 PAGE SURFACE ONLY. Every card on that page starts COLLAPSED (owner
// 2026-09-11「預設全部折疊」) and is READ on expand, so anything that looks INSIDE
// a page card — the options, the composer, the 你選的 row — has to open it first.
// The WHOLE CARD is the toggle, so the click lands on the article itself; the
// header's own buttons (跳到原訊息 / 標為過期) do their own job instead.
//
// 🔴 Nothing opens by itself any more (the leading 待回覆 row used to), so this
// is a plain open — but it is still written as a retry, because a deep-linked
// card arrives open and a second click would SHUT it.
async function openPageCard(pageCard) {
  await expect(async () => {
    if ((await pageCard.getAttribute('aria-expanded')) !== 'true') {
      await pageCard.click();
    }
    await expect(pageCard).toHaveAttribute('aria-expanded', 'true', {
      timeout: 1000,
    });
  }).toPass();
  // The open card shows a placeholder until its one-card read lands; wait for
  // the read rather than racing the body's first paint.
  await expect(pageCard.getByTestId('card-loading')).toHaveCount(0);
}

// The card's ONE send button (ReplyComposer). `scope` must already be narrowed
// to the card face — the chat thread has a composer of its own.
function sendButton(scope) {
  return scope.locator('.reply-composer .chat__send');
}

test.describe('B13 · reply cards — SPEC full loop over real UI + API', () => {
  test('open → badge/page/chat · ONE TAP answers the single card on the page · typed answer in chat · live SSE sync · agent readback · 重新決定 · 跳到原訊息', async ({
    page,
  }) => {
    const request = page.request;
    const token = await ownerToken(request);
    // Natural layout (see the header note): cards A and B BOTH live with M1 —
    // their thread mounts two inline cards together (the shared-EventSource
    // pool makes that safe). The live-sync card C rides its own member M2 so
    // that scenario starts from a clean room.
    const M1 = await hireMember(request, token, uniqueName('ReplyCard M1'));
    const M2 = await hireMember(request, token, uniqueName('ReplyCard M2'));
    const tokM1 = await mintMemberToken(request, token, M1.id, 1);
    const tokM2 = await mintMemberToken(request, token, M2.id, 1);

    const baseWaiting = await waitingCount(request, token);

    // ── agents open TWO cards (A first → A has waited longest) ──
    // A is SINGLE-select and its AI pick is the THIRD option: index 2. Nothing
    // about the wording says so — the flag does.
    const summaryA = uniqueName('要幫你寄出這封信嗎');
    const textsA = ['先不要寄', '改寄給別人', '寄出'];
    const AI_A = 2;
    const cardA = await createReplyCardAs(request, tokM1, {
      kind: 'decision',
      summary: summaryA,
      body: '信件草稿已完成,收件人與附件都備妥。',
      options: options(textsA, AI_A),
    });
    // Wire contract: waiting, initiator stamped from the token, the companion
    // chat message minted, options echoed verbatim (each with its own ai_pick),
    // select_mode defaulting to single, no answer yet.
    expect(cardA.status).toBe('waiting');
    expect(cardA.from).toBe(M1.id);
    expect(cardA.chat_message_id).toBeTruthy();
    expect(cardA.options).toEqual(options(textsA, AI_A));
    expect(
      cardA.options.findIndex((o) => o.ai_pick),
      'the recommendation must ride the flag on the THIRD option, not position 0',
    ).toBe(AI_A);
    expect(cardA.select_mode, 'select_mode defaults to single').toBe('single');
    expect(cardA.answer).toBeNull();
    expect(cardA.answered_ts).toBeNull();

    const summaryB = uniqueName('伺服器憑證已備好,請確認後我繼續');
    const cardB = await createReplyCardAs(request, tokM1, {
      kind: 'action',
      summary: summaryB,
      options: options(['我做完了,請繼續'], 0),
    });

    // ── cockpit: badge +2, 等我回覆 page lists both, longest-waiting first ──
    await bootAuthedSpa(page, token);
    await expectBadge(page, baseWaiting + 2);
    await repliesTab(page).click();

    const waitingA = page
      .getByTestId('waiting-card')
      .filter({ hasText: summaryA });
    const waitingB = page
      .getByTestId('waiting-card')
      .filter({ hasText: summaryB });
    await expect(waitingA).toBeVisible();
    await expect(waitingB).toBeVisible();
    await expect(
      waitingA.getByTestId('waited-pill'),
      'a waiting card must show the ticking 已等你 counter',
    ).toHaveAttribute('data-hint', /^已等你 /);
    // Server order = created ascending → A (older) renders ABOVE B.
    const order = await page
      .getByTestId('waiting-card')
      .evaluateAll((cards, [a, b]) => {
        const idx = (needle) =>
          cards.findIndex((c) => c.textContent.includes(needle));
        return { a: idx(a), b: idx(b) };
      }, [summaryA, summaryB]);
    expect(order.a, 'card A must be listed').toBeGreaterThanOrEqual(0);
    // RepliesPage display order = 開卡時間 newest first (RepliesPage.tsx
    // waitingSorted) — B (newer) renders ABOVE A (older).
    expect(
      order.a,
      'display order is newest-opened first (B created after A sorts first)',
    ).toBeGreaterThan(order.b);

    await openPageCard(waitingA);

    // ── the AI 建議 tag follows the FLAG, and the flag is not on chip 0 ──
    await expect(
      chip(waitingA, AI_A),
      'the AI 建議 tag must sit on the option whose ai_pick is set',
    ).toContainText('AI 建議');
    await expect(
      chip(waitingA, 0),
      'the FIRST option must carry no AI 建議 tag — position stopped meaning it',
    ).not.toContainText('AI 建議');
    await expect(
      waitingA.locator('.reply-tag--ai'),
      'exactly one option is the recommendation',
    ).toHaveCount(1);
    // A single-select card writes no 已選 N 項 row (the lit chip already says it).
    await expect(waitingA.getByTestId('reply-selected-count')).toHaveCount(0);

    // A single card leads its chips with the 1/2/3/4 ordinal (owner
    // 2026-08-31) and wears no tick box: it answers on the tap, so it has no
    // ticked-but-unsent state a box could report.
    await expect(
      waitingA.locator('.reply-option__num'),
      'a single-select card numbers its options again',
    ).toHaveText(textsA.map((_, i) => String(i + 1)));
    await expect(
      waitingA.locator('.reply-option__mark'),
      'and no tick boxes — that shape means "as many as you like"',
    ).toHaveCount(0);
    await expect(chip(waitingA, 0)).toHaveText(`1${textsA[0]}`);

    // ── answer A on the 請示 page: ONE TAP, and the ask is dealt with ──
    // No send button is pressed here. If a second step ever comes back, this
    // leg goes red at the very next line rather than quietly adapting.
    await tapOption(waitingA, 1);
    // UOC_ASSERT id=UOC-RC-SINGLE-TAP screen=replies-page name=single_option_tap_answers_on_replies_page
    await expect(
      waitingA,
      'ONE tap on an option must answer a single-select card outright — it leaves 待回覆',
    ).toHaveCount(0);
    await expect
      .poll(() => waitingCount(request, token), {
        message: 'the tap alone must have answered it server-side',
      })
      .toBe(baseWaiting + 1);
    // Answered cards live under 近期已回覆 and load lazily — select it first.
    await showAnswered(page);
    const answeredA = page
      .getByTestId('answered-card')
      .filter({ hasText: summaryA });
    await expect(answeredA).toBeVisible();
    await openPageCard(answeredA);
    const finalA = answeredA.getByTestId('final-answer');
    await expect(finalA).toContainText('你選的');
    await expect(finalA).toContainText(textsA[1]);
    await expect(
      finalA,
      'the answer is NOT the AI pick — no AI 建議 tag on the final row',
    ).not.toContainText('AI 建議');
    // …badge −1 live (SSE, no reload).
    await expectBadge(page, baseWaiting + 1);

    // ── agent readback: the answer rides WITH the original option wording ──
    const readA = await getReplyCardAs(request, tokM1, cardA.id);
    expect(readA.status).toBe('answered');
    expect(readA.answer.option_idxs).toEqual([1]);
    expect(readA.options[readA.answer.option_idxs[0]].text).toBe(textsA[1]);
    expect(readA.answered_ts).not.toBeNull();

    // ── 重新決定 on answered card A: cancel keeps, re-pick replaces ──
    await answeredA.locator('.reply-card__toggle').click(); // 查看當初選項
    const pastA = answeredA.locator('.reply-card__past');
    await expect(
      pastA.getByTestId('reply-option'),
      'the original options must be reviewable in full',
    ).toHaveCount(textsA.length);
    await answeredA.locator('.reply-card__redecide').click();
    await answeredA.locator('.reply-card__cancel').click(); // 取消 → no change
    const afterCancel = await getReplyCardAs(request, tokM1, cardA.id);
    expect(
      afterCancel.answer.option_idxs,
      'cancelling 重新決定 must keep the original answer',
    ).toEqual([1]);

    // Re-pick the option that IS the AI pick — the third one.
    await answeredA.locator('.reply-card__redecide').click();
    // 重新決定 on a single card lands on the tap too — the same one-step rule,
    // on the same card kind.
    await tapOption(pastA, AI_A);
    await expect(finalA).toContainText(textsA[AI_A]);
    await expect(
      finalA,
      'a re-pick of the ai_pick option must carry BOTH 你選的 and AI 建議 tags',
    ).toContainText('AI 建議');
    const revisedA = await getReplyCardAs(request, tokM1, cardA.id);
    expect(
      revisedA.answer.option_idxs,
      'the agent must read the NEW decision',
    ).toEqual([AI_A]);
    expect(revisedA.status, '重新決定 must never reopen the card').toBe('answered');
    expect(
      await waitingCount(request, token),
      'a revision must never re-count the badge',
    ).toBe(baseWaiting + 1);

    // ── 跳到原訊息: land in M1's room, located + highlighted ──
    await answeredA.getByRole('button', { name: /^跳到原訊息/ }).click();
    await expect(page).toHaveURL(
      new RegExp(`#office/chat/${M1.id}/msg/${cardA.chat_message_id}$`),
    );
    const locatedMsg = page.locator(
      `.chat__msg[data-msg-id="${cardA.chat_message_id}"]`,
    );
    await expect(locatedMsg, 'the origin message must be in the thread').toBeVisible();
    await expect(
      locatedMsg,
      'the jump must locate + highlight the origin ask',
    ).toHaveClass(/chat__msg--located/);
    // The ask renders as the inline card (B3, no banner), and the two surfaces
    // agree: A was answered (and revised) on the PAGE — the chat card shows
    // the same standing answer.
    const chatCardA = chatCardOf(page, cardA);
    await expect(chatCardA).toBeVisible();
    await expect(chatCardA).toContainText(summaryA);
    // A mounts ALREADY-answered → collapsed lazy stub (owner 已回覆卡預設
    // 收合); expand to fetch + render the full card body.
    await chatCardA.getByTestId('chat-reply-card-expand').click();
    await expect(chatCardA.getByTestId('final-answer')).toContainText(textsA[AI_A]);

    // ── card B: waiting inline in the SAME room — chatCardA (answered) and
    // chatCardB (waiting) are mounted TOGETHER, plus the badge/members/
    // monitoring/chat hooks (the layout that used to brick the pool). TYPE the
    // answer there (a counter-question IS a reply and closes the card).
    const chatCardB = chatCardOf(page, cardB);
    await expect(chatCardB).toBeVisible();
    await expect(chatCardB).toContainText(summaryB);
    await expandChatCard(chatCardB);
    await expect(chatCardB.getByTestId('reply-option')).toHaveCount(1);
    await expect(chip(chatCardB, 0)).toContainText('AI 建議');
    const counterQuestion = '哪一台伺服器?先給我主機名稱。';
    await chatCardB.locator('.chat__input').fill(counterQuestion);
    await chatCardB.locator('.chat__input').press('Enter');
    await expect(chatCardB.getByTestId('final-answer')).toBeVisible();
    await expect(chatCardB.getByTestId('final-answer')).toContainText(
      counterQuestion,
    );
    await expectBadge(page, baseWaiting); // closed from the CHAT surface too
    const readB = await getReplyCardAs(request, tokM1, cardB.id);
    expect(readB.status).toBe('answered');
    expect(
      readB.answer.option_idxs,
      'a text-only answer circles nothing — null, not []',
    ).toBeNull();
    expect(readB.answer.text).toBe(counterQuestion);

    // ── LIVE cross-surface sync (SSE, no navigation): with M2's room on
    // screen, a card opens mid-conversation → the inline card appears live;
    // answering it over the owner REST API (exactly what the 等我回覆 page /
    // another window fires) flips the visible chat card in place.
    await page.locator('.member-card', { hasText: M2.name }).click();
    const summaryC = uniqueName('要現在部署嗎');
    const textsC = ['先不要', '部署'];
    const AI_C = 1;
    const cardC = await createReplyCardAs(request, tokM2, {
      kind: 'decision',
      summary: summaryC,
      options: options(textsC, AI_C),
    });
    const chatCardC = chatCardOf(page, cardC);
    await expect(
      chatCardC,
      'a card opened mid-conversation must appear inline live (SSE)',
    ).toBeVisible({ timeout: 15_000 });
    // Opened BEFORE the answer POST below, on purpose: the flip this leg pins
    // has to happen on a card the owner is already looking at.
    await expandChatCard(chatCardC);
    await expectBadge(page, baseWaiting + 1); // the badge follows live too
    const answerRes = await request.post(
      `${BASE}/api/reply-cards/${cardC.id}/answer`,
      { headers: authHeaders(token), data: { option_idxs: [AI_C] } },
    );
    expect(answerRes.status(), 'the owner answer POST must succeed').toBe(200);
    await expect(
      chatCardC.getByTestId('final-answer'),
      'an answer from the other surface must flip the visible chat card live',
    ).toBeVisible({ timeout: 15_000 });
    await expect(
      chatCardC.getByTestId('final-answer'),
      'the ai_pick option picked → both 你選的 and AI 建議 tags',
    ).toContainText('AI 建議');
    await expectBadge(page, baseWaiting);

    // ── every card of this run answered → the page's honest empty state ──
    await repliesTab(page).click();
    await expect(
      page.getByTestId('waiting-card').filter({ hasText: summaryB }),
    ).toHaveCount(0);
    if (baseWaiting === 0) {
      await expect(page.getByTestId('replies-empty')).toBeVisible();
    }
    // Fresh visit → back on 等待回覆; select 近期已回覆 to see B.
    await showAnswered(page);
    await expect(
      page.getByTestId('answered-card').filter({ hasText: summaryB }),
    ).toBeVisible();
  });

  test('多選卡 — 勾兩個 + 打一段字, 一顆送出鍵送成同一份答覆', async ({
    page,
  }) => {
    // select_mode: "multi" is the shape a single number could never express.
    // The whole point of the staged-selection interaction lives here: TWO chips
    // AND free text leave the browser as ONE answer POST, and the readback
    // carries both halves.
    const request = page.request;
    const token = await ownerToken(request);
    const M = await hireMember(request, token, uniqueName('MultiPick M'));
    const tokM = await mintMemberToken(request, token, M.id, 1);
    const baseWaiting = await waitingCount(request, token);

    const summary = uniqueName('這批要一起帶哪幾項');
    const texts = ['補測試', '更新文件', '重跑效能', '先只發版'];
    const AI = 2; // NOT the first option — a multi card marks its pick the same way
    const card = await createReplyCardAs(request, tokM, {
      kind: 'decision',
      summary,
      select_mode: 'multi',
      options: options(texts, AI),
    });
    expect(card.select_mode).toBe('multi');

    await bootAuthedSpa(page, token);
    await repliesTab(page).click();
    const waiting = page.getByTestId('waiting-card').filter({ hasText: summary });
    await expect(waiting).toBeVisible();
    await openPageCard(waiting);

    await expect(
      chip(waiting, AI),
      'a multi card tags its recommendation by flag too',
    ).toContainText('AI 建議');
    await expect(chip(waiting, 0)).not.toContainText('AI 建議');
    // …and its leading box says, wordlessly, that it takes more than one
    // answer.
    await expect(
      waiting.locator('.reply-option__mark'),
      'a multi-select card wears tick boxes, one per option',
    ).toHaveCount(texts.length);
    await expect(
      waiting.locator('.reply-option__num'),
      'and no ordinals — the box is what a multi card leads with',
    ).toHaveCount(0);

    // It OPENS with the AI pick already ticked (owner 2026-08-31: 「多選的時候，
    // UI 應該要預設就先把我勾好 AI 建議的」) — and the pick is NOT the first
    // option, so a default that keyed off position would light the wrong chip.
    const count = waiting.getByTestId('reply-selected-count');
    await expect(
      chip(waiting, AI),
      'the recommendation opens ticked',
    ).toHaveAttribute('data-selected', 'true');
    await expect(chip(waiting, 0)).toHaveAttribute('data-selected', 'false');
    await expect(count).toContainText('1');

    // …and it is only a TICK, not an answer: the card is still waiting.
    expect(
      await waitingCount(request, token),
      'a pre-ticked recommendation must not have answered anything',
    ).toBe(baseWaiting + 1);

    // A multi card writes out how many are ticked — "none" and "all" differ by
    // nothing else.
    await stage(waiting, 0);
    await expect(
      count,
      'a multi card keeps BOTH ticks — it does not replace',
    ).toContainText('2');
    await expect(chip(waiting, 0)).toHaveAttribute('data-selected', 'true');
    expect(
      await waitingCount(request, token),
      'two ticks and no send is still an UNANSWERED card',
    ).toBe(baseWaiting + 1);

    // …and the typed text rides the SAME send.
    const note = '效能那項等我拿到基準線再說。';
    await waiting.locator('.chat__input').fill(note);
    await sendButton(waiting).click();
    await expect(waiting).toHaveCount(0);

    const read = await getReplyCardAs(request, tokM, card.id);
    expect(read.status).toBe('answered');
    expect(
      read.answer.option_idxs,
      'both circled options must land, deduped and ascending',
    ).toEqual([0, AI]);
    expect(
      read.answer.text,
      'the free text must ride the SAME answer as the options',
    ).toBe(note);

    // Both circled options render on the final row — showing only the first
    // would silently drop half the decision.
    await showAnswered(page);
    const answered = page
      .getByTestId('answered-card')
      .filter({ hasText: summary });
    await openPageCard(answered);
    const final = answered.getByTestId('final-answer');
    await expect(final.getByTestId('reply-answer-option')).toHaveCount(2);
    await expect(final).toContainText(texts[0]);
    await expect(final).toContainText(texts[AI]);
    await expect(final).toContainText(note);
    await expect(
      final,
      'one of the circled options IS the AI pick → the row carries the tag',
    ).toContainText('AI 建議');
  });

  test('雙卡同房 — ≥2 inline cards + every other live hook share ONE SSE connection; the reply POST never hangs', async ({
    page,
  }) => {
    // Regression guard for the connection-pool bug (see the header note): two
    // waiting cards in ONE thread mount two inline ChatReplyCards on top of the
    // App badge + useMembers + useMonitoring + useChat subscribers. Under the
    // old one-EventSource-per-subscriber design that held 6 connections —
    // Chromium's per-host cap — and the answer POST hung forever. With the
    // shared pool, BOTH answers must complete, and the SPA must have opened
    // exactly ONE /api/events downlink for the whole scenario.
    const request = page.request;
    const token = await ownerToken(request);
    const M = await hireMember(request, token, uniqueName('PoolShare M'));
    const tokM = await mintMemberToken(request, token, M.id, 1);
    const baseWaiting = await waitingCount(request, token);

    const summary1 = uniqueName('第一張:要先跑整套測試嗎');
    const summary2 = uniqueName('第二張:要順便升級依賴嗎');
    const card1 = await createReplyCardAs(request, tokM, {
      kind: 'decision',
      summary: summary1,
      options: options(['跳過', '跑'], 1),
    });
    const card2 = await createReplyCardAs(request, tokM, {
      kind: 'decision',
      summary: summary2,
      options: options(['先不要', '升級'], 1),
    });

    // The first authed boot joins the encrypted channel and then reopens the
    // downlink inside it; the count is about the boot after that, which is how
    // every later visit to the console starts. Leaving through about:blank
    // ends the first document, so nothing it still opens is counted.
    await bootAuthedSpa(page, token);
    await expectChannelJoined(page);
    await page.goto('about:blank');

    // Count every SSE downlink the SPA opens (register BEFORE boot).
    let sseOpens = 0;
    page.on('request', (req) => {
      if (new URL(req.url()).pathname === '/api/events') sseOpens += 1;
    });

    await page.goto('/');
    await expectBadge(page, baseWaiting + 2);
    await page.locator('.member-card', { hasText: M.name }).click();

    const chatCard1 = chatCardOf(page, card1);
    const chatCard2 = chatCardOf(page, card2);
    await expect(chatCard1, 'card 1 must mount inline').toBeVisible();
    await expect(chatCard2, 'card 2 must mount inline ALONGSIDE card 1').toBeVisible();
    // BOTH opened before either is answered — the pool bug this guards needs
    // two live card subscribers mounted at the same time.
    await expandChatCard(chatCard1);
    await expandChatCard(chatCard2);

    // Answer card 1 with ONE tap on a chip — the POST must complete, not hang.
    await tapOption(chatCard1, 0);
    // UOC_ASSERT id=UOC-RC-SINGLE-TAP screen=chat-page name=single_option_tap_answers_in_chat
    await expect(
      chatCard1.getByTestId('final-answer'),
      'the one-tap answer POST must complete with two cards mounted',
    ).toBeVisible({ timeout: 15_000 });

    // Answer card 2 by TYPING in its composer — the second POST too.
    const typed = '兩張卡同房也要能回。';
    await chatCard2.locator('.chat__input').fill(typed);
    await chatCard2.locator('.chat__input').press('Enter');
    await expect(
      chatCard2.getByTestId('final-answer'),
      'the typed answer POST must complete with two cards mounted',
    ).toBeVisible({ timeout: 15_000 });
    await expect(chatCard2.getByTestId('final-answer')).toContainText(typed);
    await expectBadge(page, baseWaiting);

    // Agent readback: both answers landed server-side.
    const read1 = await getReplyCardAs(request, tokM, card1.id);
    expect(read1.status).toBe('answered');
    expect(read1.answer.option_idxs).toEqual([0]);
    const read2 = await getReplyCardAs(request, tokM, card2.id);
    expect(read2.status).toBe('answered');
    expect(read2.answer.text).toBe(typed);

    // Direct pin on the pool: ONE shared /api/events connection, ever.
    expect(
      sseOpens,
      'the whole SPA must share exactly ONE SSE downlink',
    ).toBe(1);
  });

  test('answering from the 等我回覆 page leaves the chat unread red dot untouched', async ({
    page,
  }) => {
    const request = page.request;
    const token = await ownerToken(request);
    const M = await hireMember(request, token, uniqueName('RedDot M'));
    const tokM = await mintMemberToken(request, token, M.id, 1);

    const summary = uniqueName('這批舊 log 可以刪了嗎');
    await createReplyCardAs(request, tokM, {
      kind: 'decision',
      summary,
      options: options(['先保留', '刪'], 1),
    });
    // The ask rides an ordinary chat message → exactly one unread for M.
    expect(await unreadCountOf(request, token, M.id)).toBe(1);

    await bootAuthedSpa(page, token);
    const memberCard = page.locator('.member-card', { hasText: M.name });
    // Precondition honesty: the office auto-opens roster[0]; if that were M,
    // its watermark would already be cleared and this test meaningless.
    await expect(memberCard).not.toHaveClass(/member-card--selected/);
    await expect(memberCard.getByTestId('unread-badge')).toHaveText('1');

    // Answer from the 等我回覆 page WITHOUT ever entering M's conversation.
    await repliesTab(page).click();
    const waiting = page.getByTestId('waiting-card').filter({ hasText: summary });
    await openPageCard(waiting);
    await tapOption(waiting, 0);
    await expect(waiting).toHaveCount(0);
    // Answered cards live under 近期已回覆 and load lazily — select it first.
    await showAnswered(page);
    await expect(
      page.getByTestId('answered-card').filter({ hasText: summary }),
    ).toBeVisible();

    // The two signals are independent: the card is closed, the red dot stays.
    expect(
      await unreadCountOf(request, token, M.id),
      'answering must NOT advance the chat read watermark',
    ).toBe(1);
    await page.locator('.nav-tab', { hasText: '辦公室' }).click();
    await expect(
      memberCard.getByTestId('unread-badge'),
      'the unread red dot clears only by ENTERING the conversation',
    ).toHaveText('1');

    // …and entering the room is what finally clears it.
    await memberCard.click();
    await expect
      .poll(async () => unreadCountOf(request, token, M.id), {
        message: 'entering the conversation must clear the unread count',
      })
      .toBe(0);
    await expect(memberCard.getByTestId('unread-badge')).toHaveCount(0);
  });
});
