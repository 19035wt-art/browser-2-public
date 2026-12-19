const form = document.querySelector("#address-form");
const address = document.querySelector("#address");
const browser = document.querySelector("#browser");
const status = document.querySelector("#status");

function loadUrl() {
  let url;
  try {
    url = new URL(address.value);
  } catch {
    status.textContent = "有効なhttpまたはhttpsのURLを入力してください";
    return;
  }

  if (!["http:", "https:"].includes(url.protocol)) {
    status.textContent = "httpまたはhttpsのURLのみ使用できます";
    return;
  }

  status.textContent = "読み込み中...";
  browser.src = `/proxy?url=${encodeURIComponent(url.href)}`;
}

form.addEventListener("submit", (event) => {
  event.preventDefault();
  loadUrl();
});

browser.addEventListener("load", () => {
  status.textContent = "";
});
