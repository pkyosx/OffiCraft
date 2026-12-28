// Focused browser checks for the user-operation contract list.
//
// 13_reply_cards.spec.js owns the larger historical loop and remains behaviorally
// unchanged; this file adds the single-card draft-preservation checks on every
// ReplyCardBody caller so the two sentences in docs/guide/quickstart.md do not
// share one vague assertion.
const { test, expect } = require('@playwright/test');
const {
  BASE,
  authHeaders,
  ownerToken,
  hireMember,
  mintMemberToken,
  bootAuthedSpa,
  uniqueName,
} = require('../lib/fixtures');

/** Select the 已回覆 label above the list. */
async function showAnswered(page) {
  await page.getByTestId('replies-tab-answered').click();
}

function options(texts, aiPickAt) {
  return texts.map((text, i) => ({ text, ai_pick: i === aiPickAt }));
}

function repliesTab(page) {
  return page.locator('.nav-tab', { hasText: '請示' });
}

function chip(scope, idx) {
  return scope.locator(
    `[data-testid="reply-option"][data-option-idx="${idx}"]`,
  );
}

// Taps an option and sends it with the card's own button.
async function sendOption(scope, idx) {
  await chip(scope, idx).click();
  await expect(chip(scope, idx)).toHaveAttribute('aria-pressed', 'true');
  await scope.locator('.reply-composer .chat__send').click();
}

// 請示 PAGE SURFACE ONLY. Every card on that page starts COLLAPSED (owner
// 2026-09-11「預設全部折疊」) and is READ on expand, so anything that looks INSIDE
// a page card — the options, the composer, the 你選的 row — has to open it first.
// The WHOLE CARD is the toggle, so the click lands on the article itself; the
// header's own buttons (跳到原訊息 / 作廢) do their own job instead.
//
// 🔴 Nothing opens by itself any more (the leading 待我回覆 row used to), so this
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
  return readReplyCardAs(request, agentToken, receipt.id);
}

async function readReplyCardAs(request, token, cardId) {
  const res = await request.get(`${BASE}/api/reply-cards/${cardId}`, {
    headers: authHeaders(token),
  });
  expect(res.status(), 'reading the answered reply card must succeed').toBe(200);
  return res.json();
}

// 🔴 T-91: THE CREATE ANSWERS A RECEIPT, NOT THE TASK. POST /api/tasks used to
// answer {task: {...}, deduped}; it now answers
// {task_id, executor_kind, executor_id, deduped} — plus title/status on a
// dedupe hit — with no `task` key at all. (`task_no` was on an earlier version
// of this answer and came off at rc-f1c0fd3cf124: it repeated `task_id` byte
// for byte.) This
// helper therefore creates, takes the minted id off the receipt, and READS THE
// TASK BACK, so callers keep getting a real TaskDTO.
async function createTaskAs(request, token, title, executorId) {
  const res = await request.post(`${BASE}/api/tasks`, {
    headers: authHeaders(token),
    data: { title, executor_member_id: executorId },
  });
  expect(res.status(), 'creating a task must succeed').toBe(200);
  const receipt = await res.json();
  expect(
    receipt.task_id,
    'task create must name the ticket it minted (task_id, top level)',
  ).toBeTruthy();
  return readTaskAs(request, token, receipt.task_id);
}

async function submitPlanAs(request, token, taskId) {
  const res = await request.post(`${BASE}/api/tasks/${taskId}/plan`, {
    headers: authHeaders(token),
    data: {
      steps: [{ name: 'UOC reply step', dod: 'The owner can answer this step.' }],
    },
  });
  expect(res.status(), 'submitting a task plan must succeed').toBe(200);
}

async function readTaskAs(request, token, taskId) {
  const res = await request.get(`${BASE}/api/tasks/${taskId}`, {
    headers: authHeaders(token),
  });
  expect(res.status(), 'reading task detail must succeed').toBe(200);
  return res.json();
}

async function setStepInProgressAs(request, token, taskId, stepId) {
  const res = await request.post(
    `${BASE}/api/tasks/${taskId}/steps/${stepId}/status`,
    {
      headers: authHeaders(token),
      data: { status: 'in_progress' },
    },
  );
  expect(res.status(), 'starting the task step must succeed').toBe(200);
}

test.describe('user-operation contract · single card draft preservation', () => {
  test('an option sent on the page carries the text already in its composer', async ({
    page,
  }) => {
    const request = page.request;
    const token = await ownerToken(request);
    const member = await hireMember(request, token, uniqueName('UOC page member'));
    const memberToken = await mintMemberToken(request, token, member.id, 1);
    const summary = uniqueName('單選頁面草稿');
    const draft = uniqueName('這段字不能丟');
    const card = await createReplyCardAs(request, memberToken, {
      kind: 'decision',
      summary,
      options: options(['保留', '送出'], 1),
      select_mode: 'single',
    });

    await bootAuthedSpa(page, token);
    await repliesTab(page).click();
    const waiting = page.getByTestId('waiting-card').filter({ hasText: summary });
    await expect(waiting).toBeVisible();
    await openPageCard(waiting);
    await waiting.locator('.chat__input').fill(draft);
    await sendOption(waiting, 1);

    await expect(waiting, 'the send must close the page card').toHaveCount(0);
    await showAnswered(page);
    const answered = page
      .getByTestId('answered-card')
      .filter({ hasText: summary });
    await expect(answered).toBeVisible();
    await openPageCard(answered);
    const finalAnswer = answered.getByTestId('final-answer');
    // UOC_ASSERT id=UOC-RC-SINGLE-DRAFT screen=replies-page name=single_option_keeps_draft_on_replies_page
    await expect(
      finalAnswer,
      'the page answer must keep the draft text',
    ).toContainText(draft);

    const readback = await readReplyCardAs(request, memberToken, card.id);
    expect(readback.answer.option_idxs).toEqual([1]);
    expect(readback.answer.text).toBe(draft);
  });

  test('an option sent in chat carries the text already in its composer', async ({
    page,
  }) => {
    const request = page.request;
    const token = await ownerToken(request);
    const member = await hireMember(request, token, uniqueName('UOC chat member'));
    const memberToken = await mintMemberToken(request, token, member.id, 1);
    const summary = uniqueName('單選聊天草稿');
    const draft = uniqueName('聊天字不能丟');
    const card = await createReplyCardAs(request, memberToken, {
      kind: 'decision',
      summary,
      options: options(['保留', '送出'], 1),
      select_mode: 'single',
    });

    await bootAuthedSpa(page, token);
    await page.locator('.member-card', { hasText: member.name }).click();
    const chatCard = page.locator(
      `[data-testid="chat-reply-card"][data-reply-card-id="${card.id}"]`,
    );
    await expect(chatCard).toBeVisible();
    // A chat card mounts COLLAPSED since owner c-6f054c1cb481 (2026-09-04) —
    // the composer this contract is about only exists once it is opened. The
    // 請示 page above opens the same way through its own toggle; the task-page
    // embed below did NOT change.
    await chatCard.getByTestId('chat-reply-card-expand').click();
    await chatCard.locator('.chat__input').fill(draft);
    await sendOption(chatCard, 1);

    // UOC_ASSERT id=UOC-RC-SINGLE-DRAFT screen=chat-page name=single_option_keeps_draft_in_chat
    await expect(
      chatCard.getByTestId('final-answer'),
      'the chat answer must keep the draft text',
    ).toContainText(draft);

    const readback = await readReplyCardAs(request, memberToken, card.id);
    expect(readback.answer.option_idxs).toEqual([1]);
    expect(readback.answer.text).toBe(draft);
  });

  test('an option sent in the card embedded in a task carries the text already in its composer', async ({
    page,
  }) => {
    const request = page.request;
    const token = await ownerToken(request);
    const member = await hireMember(request, token, uniqueName('UOC task member'));
    const memberToken = await mintMemberToken(request, token, member.id, 1);
    const title = uniqueName('UOC 任務內嵌卡');
    const summary = uniqueName('任務內嵌單選');
    const draft = uniqueName('任務字不能丟');
    const task = await createTaskAs(request, token, title, member.id);
    await submitPlanAs(request, memberToken, task.id);
    const planned = await readTaskAs(request, memberToken, task.id);
    const step = planned.steps[0];
    expect(step, 'the planned task must return its reply-card step').toBeTruthy();
    await setStepInProgressAs(request, memberToken, task.id, step.id);
    const card = await createReplyCardAs(request, memberToken, {
      kind: 'decision',
      summary,
      options: options(['保留', '送出'], 1),
      select_mode: 'single',
      linked_task: { task_id: task.id, step_id: step.id },
    });

    await bootAuthedSpa(page, token);
    await page.locator('.nav-tab', { hasText: '任務' }).click();
    const taskCard = page.getByTestId('task-card').filter({ hasText: title });
    await expect(taskCard).toBeVisible();
    await taskCard.locator('.task-card__head').click();
    const embedded = taskCard.locator(
      `[data-testid="task-reply-card"][data-reply-card-id="${card.id}"]`,
    );
    await expect(embedded).toBeVisible();
    // A reply card in a task step starts collapsed; the answer box mounts on open.
    await expect(embedded).toHaveAttribute('aria-expanded', 'false');
    await embedded.locator('.reply-card__summary').click();
    await expect(embedded).toHaveAttribute('aria-expanded', 'true');
    await embedded.locator('.chat__input').fill(draft);
    await chip(embedded, 1).click();
    // UOC_ASSERT id=UOC-RC-SINGLE-TAP screen=tasks-page name=single_option_tap_waits_for_send_on_tasks_page
    expect(
      (await readReplyCardAs(request, memberToken, card.id)).status,
      'a tap on the task-page option must not answer the embedded card',
    ).toBe('waiting');
    await embedded.locator('.reply-composer .chat__send').click();
    await expect(embedded.getByTestId('final-answer')).toBeVisible();
    // UOC_ASSERT id=UOC-RC-SINGLE-DRAFT screen=tasks-page name=single_option_keeps_draft_on_tasks_page
    await expect(
      embedded.getByTestId('final-answer'),
      'the task-page answer must keep the draft text',
    ).toContainText(draft);

    const readback = await readReplyCardAs(request, memberToken, card.id);
    expect(readback.answer.option_idxs).toEqual([1]);
    expect(readback.answer.text).toBe(draft);
  });

  test('an option sent on the external answer page carries the text already in its composer', async ({
    page,
  }) => {
    const request = page.request;
    const token = await ownerToken(request);
    const member = await hireMember(request, token, uniqueName('UOC ask member'));
    const memberToken = await mintMemberToken(request, token, member.id, 1);
    const draft = uniqueName('外部字不能丟');
    // A link is only made on a public https address; its token opens the page
    // on this station's own address just as well.
    const address = await request.put(`${BASE}/api/external-base-url`, {
      headers: authHeaders(token),
      data: { base_url: 'https://station.example' },
    });
    expect(address.status(), 'reporting the public address must succeed').toBe(200);
    const card = await createReplyCardAs(request, memberToken, {
      kind: 'decision',
      summary: uniqueName('外部單選'),
      options: options(['保留', '送出'], 1),
      select_mode: 'single',
      external: true,
      external_waiting_for: '小禾',
    });

    await page.goto(`${BASE}/ask${new URL(card.external.link).hash}`);
    const ask = page.getByTestId('ask-card');
    await expect(ask).toHaveAttribute('data-state', 'open');
    await ask.locator('.chat__input').fill(draft);
    await chip(ask, 1).click();
    // UOC_ASSERT id=UOC-RC-SINGLE-TAP screen=ask-page name=single_option_tap_waits_for_send_on_ask_page
    expect(
      (await readReplyCardAs(request, token, card.id)).external_answer ?? null,
      'a tap on an option must not answer the external card',
    ).toBeNull();
    await ask.locator('.reply-composer .chat__send').click();
    await expect(ask, 'sent, it waits for the review').toHaveAttribute(
      'data-state',
      'review',
    );
    // UOC_ASSERT id=UOC-RC-SINGLE-DRAFT screen=ask-page name=single_option_keeps_draft_on_ask_page
    await expect(
      ask.getByTestId('ask-your-answer'),
      'the external answer must keep the draft text',
    ).toContainText(draft);

    const readback = await readReplyCardAs(request, token, card.id);
    expect(readback.external_answer.option_idxs).toEqual([1]);
    expect(readback.external_answer.text).toBe(draft);
  });
});
