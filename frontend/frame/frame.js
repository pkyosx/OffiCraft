// The frame's own page: which station to open, and why it could not be opened.
const zh = /^zh/i.test(navigator.language);
const say = (chinese, english) => (zh ? chinese : english);

// By the kind the worker gives (sw.js): a title, what happened where the title
// does not say it all, then what to do.
const PROBLEMS = {
  unreachable: say(
    ["連不上這個站台", "", "確認網址沒有打錯，而且站台開著。", "確認這台裝置連得上網路，再按「連線」。", "如果瀏覽器問過能不能連到區域網路或這台裝置，請在這個頁面的網站設定裡允許，再按「連線」。", "如果站台自己的網址打得開，可能是站台的版本太舊，請站長更新。"],
    ["Can't reach this station", "", "Check that the address is right and that the station is running.", "Check that this device is online, then press Connect.", "If your browser asked about access to your local network or this device, allow it in the site settings of this page, then press Connect.", "If the station's own address opens, its version may be too old for this page; ask its owner to update it."],
  ),
  unsigned: say(
    ["這個站台還不能從這裡開啟", "這個網址有回應，但沒有這個頁面需要的控制台。", "確認網址是你的 OffiCraft 站台。", "如果網址沒錯，請站長更新站台。更新前，請用站台自己的網址開啟。"],
    ["This station can't be opened from here yet", "The address answered, but without the console this page needs.", "Check that the address is your OffiCraft station.", "If the address is right, ask the station's owner to update it. Until then, use the station's own address."],
  ),
  signature: say(
    ["為了安全，沒有開啟控制台", "無法確認收到的控制台是 OffiCraft 發行的，它可能在途中被改過。你的資料沒有送出。", "關閉這個頁面的所有分頁再打開，或換一個網路，再按「連線」。", "如果還是這樣，請告訴站長。"],
    ["Not opened, to keep you safe", "This page could not confirm that the console it received was released by OffiCraft. It may have been changed on the way. None of your data was sent.", "Close every tab of this page and open it again, or switch to another network, then press Connect.", "If it still happens, tell the station's owner."],
  ),
  changed: say(
    ["為了安全，沒有開啟控制台", "收到的檔案和 OffiCraft 發行的不一樣，可能在途中被改過或沒有傳完整。你的資料沒有送出。", "再按一次「連線」；不行的話，換一個網路。", "如果還是這樣，請告訴站長。"],
    ["Not opened, to keep you safe", "A file this page received is not the one OffiCraft released. It may have been changed on the way, or arrived incomplete. None of your data was sent.", "Press Connect again; if that fails, switch to another network.", "If it still happens, tell the station's owner."],
  ),
  older: say(
    ["站台的版本比之前舊", "這個瀏覽器用過這個站台較新的版本。舊版可能有已經修好的安全問題，所以不會開啟。", "請站長把站台更新到最新版，再按「連線」。"],
    ["The station's version is older than before", "This browser has used a newer version of this station. An older one can have security problems that were already fixed, so it is not opened.", "Ask the station's owner to update it to the latest version, then press Connect."],
  ),
  format: say(
    ["這個頁面需要更新", "站台比這個頁面新，這個頁面還看不懂它。站台沒有問題。", "關閉這個頁面的所有分頁，過幾分鐘再打開。", "如果還是這樣，請用站台自己的網址開啟，並告訴站長。"],
    ["This page needs an update", "The station is newer than this page can understand. Nothing is wrong with the station.", "Close every tab of this page and open it again in a few minutes.", "If it still happens, use the station's own address and tell the station's owner."],
  ),
  unsupported: say(
    ["這個瀏覽器現在不能開啟控制台", "這個頁面需要的背景程式沒有啟動，或這個瀏覽器不支援它。", "確認這台裝置連得上網路，再重新載入這個頁面。", "如果你在無痕視窗，請改用一般視窗；還是不行，請更新瀏覽器或換一個。"],
    ["This browser can't open the console now", "The background program this page needs did not start, or this browser does not support it.", "Check that this device is online, then reload this page.", "In a private window, use a normal one instead. If that does not help, update the browser or use another one."],
  ),
  replaced: say(
    ["你在另一個分頁選了別的站台", "這個頁面一次只記得一個站台，以最後按「連線」的為準。", "要用那個站台，請回到那個分頁。", "要改開下面填的站台，請再按一次「連線」。"],
    ["You chose another station in another tab", "This page remembers one station at a time: the one you pressed Connect for last.", "To use that station, go back to that tab.", "To open the one entered below instead, press Connect again."],
  ),
  address: say(
    ["網址格式不對", "", "請輸入像 office.example.com 這樣的網址。", "http:// 只能用在這台電腦自己的站台（localhost 或 127.0.0.1）。"],
    ["That is not a valid address", "", "Enter one like office.example.com.", "http:// works only for a station on this computer (localhost or 127.0.0.1)."],
  ),
  failed: say(
    ["控制台沒有開啟", "這個瀏覽器在開啟途中出錯。你的資料沒有送出。", "重新載入這個頁面，或再按一次「連線」。", "如果還是這樣，確認這台裝置還有儲存空間，或換一個瀏覽器。"],
    ["The console did not open", "Something went wrong in this browser on the way. None of your data was sent.", "Reload this page, or press Connect again.", "If it still happens, check that this device has free storage, or use another browser."],
  ),
};
// Storage can stay silent (WebKit, on a first load): the page then opens empty.
const WORKER_ANSWER_MS = 3000;
// Not a divisor of the 10 s the worker waits for a manifest: asked in the moment
// that ends, it would begin a second download after the person was told.
const ASK_AGAIN_MS = 4000;
// Longer than the worker itself waits for a manifest and its files (sw.js), so
// a slow first download is never cut off here.
const GIVE_UP_MS = 180_000;
// Time to read and answer the browser's question about the local network.
const QUESTION_MS = 20_000;

const main = document.querySelector("main");
const notice = document.querySelector("#problem");
const form = document.querySelector("form");
const hint = form.querySelector("#hint");
const input = form.querySelector("input");
const fromLink = form.querySelector("#from-link");
const submit = form.querySelector("button");
const whole = document.createElement("b");
let known = false; // a station was chosen in this browser before
let linked = null;
let connecting = false;
let pressed = false; // Connect, for a usable address, since this page was loaded

document.documentElement.lang = say("zh-Hant", "en");
form.querySelector("label").textContent = say("站台網址", "Station address");
hint.textContent = say("輸入你平常打開 OffiCraft 的網址。", "Enter the address you use to open your OffiCraft.");
fromLink.append(say("這個網址是連結帶來的。確認是你的站台，再按「連線」。", "A link filled in this address. Make sure it is your station before you press Connect."), whole);

function draw() {
  submit.textContent = connecting ? say("連線中…", "Connecting…") : say("連線", "Connect");
  submit.disabled = connecting || input.value.trim() === "";
  input.readOnly = connecting;
  fromLink.hidden = linked === null || input.value !== linked;
  // The field cuts off the end of a long address, which is what names its owner.
  whole.textContent = linked;
  whole.hidden = input.scrollWidth <= input.clientWidth;
  hint.hidden = known || !notice.hidden || !fromLink.hidden;
}

function show(problem) {
  notice.hidden = !problem;
  if (problem) {
    const [title, what, ...steps] = PROBLEMS[problem.kind] ?? PROBLEMS.failed;
    notice.dataset.kind = problem.kind;
    notice.querySelector("h1").textContent = title;
    notice.querySelector("p").textContent = what;
    notice.querySelector("p").hidden = what === "";
    notice.querySelector("ul").replaceChildren(
      ...steps.map((step) => Object.assign(document.createElement("li"), { textContent: step })),
    );
    notice.querySelector("small").textContent = problem.detail ? say("技術細節：", "Technical detail: ") + problem.detail : "";
  }
  main.hidden = false;
  draw();
}

/** The worker's answer. Asked again while there is none: the browser can end the
 * worker at any time, a phone does in the background, and the next message starts
 * it again. Asking twice downloads nothing twice. */
async function ask(message) {
  try {
    await navigator.serviceWorker.register("sw.js", { updateViaCache: "none" });
  } catch (err) {
    return { problem: { kind: "unsupported", detail: String(err) } };
  }
  const worker = (await navigator.serviceWorker.ready).active;
  let again, late;
  const answer = await new Promise((resolve) => {
    const send = () => {
      const channel = new MessageChannel();
      channel.port1.onmessage = (event) => resolve(event.data);
      worker.postMessage(message, [channel.port2]);
    };
    send();
    again = setInterval(send, ASK_AGAIN_MS);
    late = setTimeout(() => resolve({ problem: { kind: "failed", detail: "the background program does not answer" } }), GIVE_UP_MS);
  });
  clearInterval(again);
  clearTimeout(late);
  return answer;
}

/** One request from this window, whose answer nobody uses. Chrome asks the person
 * whether a page may reach the local network only for a window's request, and
 * refuses the worker's until that was allowed. The worker lets this one address
 * through (sw.js). Not aborted at the limit: that could take the question away. */
function letBrowserAsk(station) {
  const request = fetch(`${station}/console-bundle/manifest`, {
    cache: "no-store", credentials: "omit", redirect: "error", referrerPolicy: "no-referrer",
  }).catch(() => undefined);
  return Promise.race([request, new Promise((resolve) => setTimeout(resolve, QUESTION_MS))]);
}

/** The scheme may be left out, a path is dropped. Plain http only for this
 * computer itself, and there it is the default. */
function originOf(typed) {
  const text = typed.trim();
  // One slash is enough: a browser reads `https:/host` as https://host, and with
  // another scheme in front `https` would be the host.
  const hasScheme = /^[a-z][a-z0-9+.-]*:[\\/]/i.test(text);
  const read = (address) => {
    const url = new URL(address);
    // The same name with a trailing dot would count as another station.
    url.hostname = url.hostname.replace(/\.+$/, "");
    return url;
  };
  let url = read(hasScheme ? text : `https://${text}`);
  const local = ["localhost", "127.0.0.1"].includes(url.hostname);
  if (local && !hasScheme) url = read(`http://${text}`);
  if (/\s/.test(text) || url.username || url.password || !(url.protocol === "https:" || (url.protocol === "http:" && local))) throw new Error(text);
  return url.origin;
}

/** 🔴 Anyone can write such a link: what it names is only filled in, and as the
 * origin Connect opens, never as the link spells it. */
function fillFromLink() {
  const encoded = /^#station=(.{1,1024})$/.exec(location.hash)?.[1];
  if (encoded === undefined) return;
  try {
    linked = originOf(decodeURIComponent(encoded));
  } catch {
    return;
  }
  input.value = linked;
}

input.oninput = () => show(null);
window.addEventListener("resize", draw);
window.addEventListener("hashchange", () => {
  if (connecting) return;
  fillFromLink();
  show(null);
});

form.onsubmit = async (event) => {
  event.preventDefault();
  if (submit.disabled) return;
  let station;
  try {
    station = originOf(input.value);
  } catch {
    return show({ kind: "address" });
  }
  input.value = station;
  const at = Date.now();
  connecting = pressed = true;
  show(null);
  await letBrowserAsk(station);
  const { problem } = await ask({ ocFrame: "open", station, at });
  if (!problem) return location.replace(location.pathname);
  connecting = false;
  show(problem);
};

// When this page loaded itself again. 🔴 A console that then opens cannot remove
// it, so it counts only for the load that began right after it was set.
const AGAIN = "officraft-frame.again";
const AT_ONCE_MS = 1000;

(async () => {
  fillFromLink();
  const late = setTimeout(() => show(null), WORKER_ANSWER_MS);
  const { station, problem } = await ask({ ocFrame: "status" });
  clearTimeout(late);
  if (pressed) return;
  known = station !== undefined;
  if (station && !input.value) input.value = station;
  // A link to another station, or a person who came to change theirs: why the
  // current one did not open is no longer the question.
  const choosing = (linked !== null && linked !== station) || new URLSearchParams(location.search).has("frame");
  if (choosing) return show(null);
  // Loaded past the worker (the very first load, Shift+reload): load again, once.
  if (station && !problem) {
    try {
      const loadBegan = Date.now() - performance.now();
      const loadedAgain = Math.abs(loadBegan - Number(sessionStorage.getItem(AGAIN))) < AT_ONCE_MS;
      sessionStorage.removeItem(AGAIN);
      if (loadedAgain) return show({ kind: "failed" });
      sessionStorage.setItem(AGAIN, String(Date.now()));
    } catch (err) {
      // Without the mark it would load itself for ever.
      return show({ kind: "failed", detail: String(err) });
    }
    return location.replace(location.pathname);
  }
  show(problem);
  if (!input.value) input.focus();
})();
