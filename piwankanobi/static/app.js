"use strict";

const byId = (id) => document.getElementById(id);
const promptInput = byId("prompt");
const messagesElement = byId("messages");
const fileInput = byId("image-input");
const maxImageBytes = 8 * 1024 * 1024;
let messages = [];
let attachedImage = null;
let pending = false;
let imageLoading = false;
let serverState = "loading";
let requestId = 0;
let dragDepth = 0;

function showError(message = "") {
  byId("error-message").textContent = message;
  byId("error-message").hidden = !message;
}

function showNotice(message = "") {
  byId("notice").textContent = message;
  byId("notice").hidden = !message;
}

const recommendations = Array.from(document.querySelectorAll("#welcome button"));

byId("copy-button").addEventListener("click", async () => {
  try {
    await navigator.clipboard.writeText(new URL("./", location.href).href);
    showNotice("Link copied.");
    window.setTimeout(() => { if (byId("notice").textContent === "Link copied.") showNotice(); }, 2200);
  } catch {
    showNotice("Copy the link from the address bar.");
  }
});

function updateControls() {
  const locked = pending || imageLoading;
  const ready = !locked && serverState === "ready";
  const empty = !pending && messages.length === 0;
  byId("chat").classList.toggle("empty", empty);
  byId("welcome").hidden = !empty;
  byId("examples").hidden = !!attachedImage;
  byId("suggestions").hidden = !attachedImage;
  byId("attachment").hidden = !empty || !attachedImage;
  byId("send-button").disabled = !ready || !promptInput.value.trim();
  for (const button of recommendations) button.disabled = !ready;
  for (const id of ["attach-button", "remove-image", "reset-button"]) byId(id).disabled = locked;
  promptInput.readOnly = locked;
  byId("chat-form").setAttribute("aria-busy", String(locked));
}

function resizePrompt() {
  promptInput.style.height = "auto";
  promptInput.style.height = `${Math.min(promptInput.scrollHeight, 160)}px`;
}

function setStatus(state) {
  serverState = state;
  const status = byId("status");
  const label = { ready: "Connected", loading: "Loading", busy: "Busy", error: "Reconnecting" }[state];
  status.dataset.state = state;
  status.title = label;
  byId("status-text").textContent = state === "ready" || pending ? "" : label;
  updateControls();
}

function boardTemp(celsius) {
  return Number.isFinite(celsius) ? celsius.toFixed(1) + "°C" : "—";
}

function showLatency(value, running = false) {
  byId("latency").hidden = !Number.isFinite(value);
  byId("latency-label").textContent = running ? "Waiting" : "Response";
  byId("chat-latency").textContent = Number.isFinite(value) ? value.toFixed(running ? 1 : 2) + "s" : "—";
}

async function checkHealth() {
  try {
    const response = await fetch("./api/health", { cache: "no-store", signal: AbortSignal.timeout(10000) });
    const health = await response.json();
    byId("board-temp").textContent = boardTemp(health.board_cpu_c);
    const state = health.state || health.status;
    if (state === "ready" || state === "ok") {
      setStatus("ready");
    } else if (state === "busy") {
      setStatus("busy");
    } else if (state === "loading" || state === "starting") {
      setStatus("loading");
    } else {
      setStatus("error");
    }
  } catch {
    byId("board-temp").textContent = "—";
    setStatus("error");
  }
  window.setTimeout(checkHealth, serverState === "ready" ? 5000 : 2000);
}

function clearConversation() {
  messages = [];
  showLatency(null);
  messagesElement.replaceChildren();
  updateControls();
  showError();
  showNotice();
}

function setImage(image) {
  if (messages.length) {
    clearConversation();
    showNotice("Started a new chat with this image.");
  }
  attachedImage = image;
  if (image) {
    byId("attachment-image").src = image.data;
    byId("attachment-name").textContent = image.name;
  } else {
    byId("attachment-image").removeAttribute("src");
    byId("attachment-name").textContent = "";
  }
  fileInput.value = "";
  updateControls();
}

function readFile(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result);
    reader.onerror = () => reject(new Error("Couldn’t read the image. Select it again."));
    reader.readAsDataURL(file);
  });
}

async function prepareImage(file) {
  if (!["image/png", "image/jpeg", "image/webp"].includes(file.type)) {
    throw new Error("Choose a PNG, JPEG or WebP image.");
  }
  if (file.size > maxImageBytes) throw new Error("Choose an image up to 8 MiB.");
  let data = await readFile(file);
  const decoded = new Image();
  await new Promise((resolve, reject) => {
    decoded.onload = resolve;
    decoded.onerror = () => reject(new Error("Couldn’t open this image. Choose another one."));
    decoded.src = data;
  });
  const longestSide = Math.max(decoded.naturalWidth, decoded.naturalHeight);
  if (longestSide > 1600) {
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.round(decoded.naturalWidth * 1600 / longestSide));
    canvas.height = Math.max(1, Math.round(decoded.naturalHeight * 1600 / longestSide));
    const context = canvas.getContext("2d");
    context.fillStyle = "#fff";
    context.fillRect(0, 0, canvas.width, canvas.height);
    context.drawImage(decoded, 0, 0, canvas.width, canvas.height);
    data = canvas.toDataURL("image/jpeg", .88);
  }
  return { name: file.name || "Pasted image", data };
}

async function attachFile(file) {
  if (!file || pending || imageLoading) return;
  imageLoading = true;
  updateControls();
  showError();
  showNotice();
  try {
    setImage(await prepareImage(file));
    promptInput.focus();
  } catch (error) {
    showError(error.message);
  } finally {
    imageLoading = false;
    updateControls();
  }
}

function appendMessage(role, content, options = {}) {
  const row = document.createElement("article");
  row.className = `message ${role}`;
  row.setAttribute("aria-label", role === "user" ? "Question" : "Answer");
  const body = document.createElement("div");
  body.className = "message-body";
  if (options.image) {
    const image = document.createElement("img");
    image.src = options.image;
    image.alt = "Image attached to your question";
    image.className = "message-image";
    body.append(image);
  }
  const text = document.createElement("p");
  text.className = "message-text";
  // Render bold responses as text nodes, never as HTML from the model.
  if (role === "assistant") {
    for (const [i, part] of content.split(/\*\*([^*\n]+)\*\*/g).entries()) {
      const node = i % 2 ? document.createElement("strong") : document.createTextNode("");
      node.textContent = part;
      text.append(node);
    }
  } else {
    text.textContent = content;
  }
  body.append(text);
  if (options.typing) {
    text.className = "typing";
    const label = document.createElement("span");
    label.className = "typing-label";
    text.append(label);
  }
  if (typeof options.seconds === "number") {
    const meta = document.createElement("div");
    meta.className = "message-meta";
    const fields = ["Response " + options.seconds.toFixed(2) + "s"];
    if (Number.isFinite(options.compute)) fields.push("Server " + options.compute.toFixed(2) + "s");
    fields.push("CPU " + boardTemp(options.temp));
    for (const field of fields) {
      const span = document.createElement("span");
      span.textContent = field;
      meta.append(span);
    }
    body.append(meta);
  }
  row.append(body);
  messagesElement.append(row);
  return row;
}

function scrollToLatest() {
  window.requestAnimationFrame(() => window.scrollTo({ top: document.body.scrollHeight, behavior: "smooth" }));
}

async function sendMessage(event) {
  event.preventDefault();
  const content = promptInput.value.trim();
  if (pending || imageLoading || serverState !== "ready" || !content) return;
  pending = true;
  updateControls();
  showError();
  showNotice();
  const userRow = appendMessage("user", content, { image: messages.length ? null : attachedImage?.data });
  const typingRow = appendMessage("assistant", "", { typing: true });
  scrollToLatest();
  const started = performance.now();
  const elapsed = () => (performance.now() - started) / 1000;
  const pendingLabel = typingRow.querySelector(".typing-label");
  const tick = () => {
    const seconds = elapsed();
    showLatency(seconds, true);
    pendingLabel.textContent = "Thinking · " + seconds.toFixed(1) + "s";
  };
  tick();
  const timer = window.setInterval(tick, 200);
  const conversation = [...messages, { role: "user", content }];
  const example = !messages.length && attachedImage?.question === content;
  const params = { messages: conversation, max_tokens: example ? 48 : 128 };
  if (example) params.temperature = 0.1;
  if (attachedImage) params.image = attachedImage.data;
  try {
    const response = await fetch("./rpc", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: ++requestId, method: "vlm.chat", params }),
      signal: AbortSignal.timeout(180000),
    });
    if (response.status === 429) throw new Error("Too many requests. Try again in a moment.");
    if (response.status === 413) throw new Error("Try sending a smaller image.");
    const reply = await response.json();
    if (reply.error) throw new Error(reply.error.message || "Couldn’t generate an answer. Try again.");
    if (!response.ok || typeof reply.result?.message?.content !== "string") {
      throw new Error("Couldn’t read the response. Try again in a moment.");
    }
    typingRow.remove();
    messages = [...conversation, { role: "assistant", content: reply.result.message.content }];
    const seconds = elapsed();
    showLatency(seconds);
    byId("board-temp").textContent = boardTemp(reply.result.board_cpu_c);
    appendMessage("assistant", reply.result.message.content, {
      seconds, compute: reply.result.elapsed_seconds, temp: reply.result.board_cpu_c,
    });
    promptInput.value = "";
    resizePrompt();
    setStatus("ready");
  } catch (error) {
    typingRow.remove();
    showLatency(null);
    userRow.remove();
    showError(error.name === "TimeoutError" ? "The request timed out. Try again in a moment." : error.message);
  } finally {
    window.clearInterval(timer);
    pending = false;
    updateControls();
    if (window.matchMedia("(pointer: fine)").matches) promptInput.focus();
    scrollToLatest();
  }
}

byId("chat-form").addEventListener("submit", sendMessage);
promptInput.addEventListener("input", () => { resizePrompt(); updateControls(); });
promptInput.addEventListener("keydown", (event) => {
  if (event.key === "Enter" && !event.shiftKey && !event.isComposing) {
    event.preventDefault();
    byId("chat-form").requestSubmit();
  }
});
byId("attach-button").addEventListener("click", () => fileInput.click());
fileInput.addEventListener("change", () => attachFile(fileInput.files[0]));
byId("remove-image").addEventListener("click", () => { setImage(null); promptInput.focus(); });
byId("reset-button").addEventListener("click", () => {
  clearConversation();
  setImage(null);
  promptInput.value = "";
  resizePrompt();
  updateControls();
  promptInput.focus();
});
async function askRecommended(button) {
  if (pending || imageLoading || serverState !== "ready") return;
  const file = button.dataset.file;
  const question = button.textContent.trim();
  if (file) {
    if (attachedImage) return;
    imageLoading = true;
    updateControls();
    showError();
    showNotice();
    const slow = window.setTimeout(() => showNotice("Loading image…"), 400);
    try {
      const response = await fetch("./samples/" + file, { signal: AbortSignal.timeout(18000) });
      if (!response.ok) throw new Error();
      const blob = await response.blob();
      const image = await prepareImage(new File([blob], button.querySelector("img").alt, { type: "image/png" }));
      setImage({ ...image, question });
    } catch {
      showError("Couldn’t load the example image. Try again.");
      return;
    } finally {
      window.clearTimeout(slow);
      showNotice();
      imageLoading = false;
      updateControls();
    }
  }
  if (!attachedImage) return;
  promptInput.value = question;
  resizePrompt();
  updateControls();
  byId("chat-form").requestSubmit();
}

for (const button of recommendations) {
  button.addEventListener("click", () => askRecommended(button));
}

document.addEventListener("paste", (event) => {
  const image = Array.from(event.clipboardData?.files || []).find((file) => file.type.startsWith("image/"));
  if (image) { event.preventDefault(); attachFile(image); }
});
document.addEventListener("dragenter", (event) => {
  if (!Array.from(event.dataTransfer?.types || []).includes("Files")) return;
  event.preventDefault();
  dragDepth++;
  if (!pending && !imageLoading) byId("drop-overlay").hidden = false;
});
document.addEventListener("dragover", (event) => {
  if (Array.from(event.dataTransfer?.types || []).includes("Files")) event.preventDefault();
});
document.addEventListener("dragleave", () => {
  dragDepth = Math.max(0, dragDepth - 1);
  if (!dragDepth) byId("drop-overlay").hidden = true;
});
document.addEventListener("drop", (event) => {
  if (!event.dataTransfer?.files.length) return;
  event.preventDefault();
  dragDepth = 0;
  byId("drop-overlay").hidden = true;
  attachFile(event.dataTransfer.files[0]);
});
checkHealth();
