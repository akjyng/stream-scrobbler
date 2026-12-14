/** Side panel (Chrome) / sidebar (Firefox): shows the local app's review page. */
import { loadOptions } from "./messages.js";
import { reviewPageUrl } from "./lib/panel.js";

const message = document.getElementById("message") as HTMLParagraphElement;

void loadOptions().then((o) => {
  const url = reviewPageUrl(o.appUrl);
  if (url === undefined) {
    message.textContent = "The app address in the extension's options must be on this computer (http://127.0.0.1:…).";
    return;
  }
  const frame = document.createElement("iframe");
  frame.src = url;
  frame.title = "Review plays";
  message.replaceWith(frame);
});
