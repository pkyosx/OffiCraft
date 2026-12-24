// The frame's own page: which station to open, and why it could not be opened.
const zh = /^zh/i.test(navigator.language);
const say = (chinese, english) => (zh ? chinese : english);
const PROBLEMS = {
  unreachable: say("連不到這個站台，或它沒有提供簽署過的控制台。", "This station cannot be reached, or it offers no signed console."),
  unsigned: say("這個站台沒有提供簽署過的控制台，請更新站台。", "This station offers no signed console. Update the station."),
  signature: say("站台送來的控制台簽章不正確，可能在途中被改過，所以沒有開啟。", "The console this station sent has a wrong signature. It may have been changed on the way, so it was not opened."),
  changed: say("站台送來的檔案和簽署的內容不同，可能在途中被改過，所以沒有開啟。", "A file this station sent is not the one that was signed. It may have been changed on the way, so it was not opened."),
  older: say("站台送來的控制台比這個瀏覽器用過的版本舊，所以沒有開啟。", "The console this station sent is older than the one this browser has already used, so it was not opened."),
  format: say("這個頁面太舊，開不了這個站台的控制台。", "This page is too old to open this station's console."),
  unsupported: say("這個瀏覽器不支援或不允許 service worker，無法開啟控制台。", "This browser does not support or allow service workers, so it cannot open the console."),
  address: say("請輸入完整的站台網址，例如 https://office.example.com。", "Enter the station's full address, such as https://office.example.com."),
  failed: say("無法開啟控制台。", "The console could not be opened."),
};
const main = document.querySelector("main");
const [notice, form] = [document.querySelector("#problem"), document.querySelector("form")];
const [input, submit] = [form.querySelector("input"), form.querySelector("button")];
form.querySelector("label").textContent = say("站台網址", "Station address");
submit.textContent = say("連線", "Connect");
notice.querySelector("button").textContent = say("再試一次", "Try again");
notice.querySelector("button").onclick = () => location.replace(location.pathname);

function show(problem, canRetry) {
  main.hidden = false;
  notice.hidden = !problem;
  if (!problem) return;
  notice.dataset.kind = problem.kind;
  notice.querySelector("strong").textContent = PROBLEMS[problem.kind] ?? PROBLEMS.failed;
  notice.querySelector("small").textContent = problem.detail ?? "";
  notice.querySelector("button").hidden = !canRetry;
}

async function ask(message) {
  const worker = (await navigator.serviceWorker.ready).active;
  return new Promise((resolve) => {
    const channel = new MessageChannel();
    channel.port1.onmessage = (event) => resolve(event.data);
    worker.postMessage(message, [channel.port2]);
  });
}

function originOf(typed) {
  const text = typed.trim();
  const url = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(text) ? text : `https://${text}`);
  const local = ["localhost", "127.0.0.1"].includes(url.hostname);
  if (/\s/.test(text) || url.username || url.password || !(url.protocol === "https:" || (url.protocol === "http:" && local))) throw new Error(text);
  url.hostname = url.hostname.replace(/\.$/, "");
  return url.origin;
}

form.onsubmit = async (event) => {
  event.preventDefault();
  let station;
  try {
    station = originOf(input.value);
  } catch {
    return show({ kind: "address" });
  }
  submit.disabled = true;
  submit.textContent = say("連線中…", "Connecting…");
  const { problem } = await ask({ ocFrame: "open", station });
  if (!problem) return location.replace(location.pathname);
  submit.disabled = false;
  submit.textContent = say("連線", "Connect");
  show(problem);
};

(async () => {
  try {
    await navigator.serviceWorker.register("sw.js", { updateViaCache: "none" });
  } catch (err) {
    return show({ kind: "unsupported", detail: String(err) });
  }
  const { station, problem } = await ask({ ocFrame: "status" });
  // 🔴 Anyone can write such a link: what it names is only filled in.
  const named = /^#station=(.{1,1024})$/.exec(location.hash);
  input.value = named ? decodeURIComponent(named[1]) : (station ?? "");
  const wanted = new URLSearchParams(location.search).has("frame");
  // Loaded past the worker (the very first load, Shift+reload): load again, once.
  if (station && !problem && !wanted && !named) {
    if (sessionStorage.getItem("officraft-frame.again") === null) {
      sessionStorage.setItem("officraft-frame.again", "1");
      return location.replace(location.pathname);
    }
    show({ kind: "failed" }, true);
  } else show(wanted ? null : problem, true);
  sessionStorage.removeItem("officraft-frame.again");
})();
