const form = document.querySelector("#composer");
const input = document.querySelector("#message");
const box = document.querySelector("#messages");
const options = document.querySelector("#target-options");
const error = document.querySelector("#error");
const send = document.querySelector("#send");
const memberList = document.querySelector("#member-list");
let members = [];
let pending = null;
function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}
function avatar(m) {
  return el("span", "avatar " + m.id, m.kind === "human" ? "自" : m.name[0]);
}
function renderMessages(messages) {
  box.replaceChildren();
  if (!messages.length) box.append(el("div", "empty", "メンバーを選んで、グループチャットを始めましょう。"));
  for (const m of messages) {
    const member = members.find(agent => agent.id === m.senderId);
    if (!member) continue;
    const article = el("article", "message" + (m.kind === "human" ? " mine" : ""));
    const info = el("div");
    info.append(el("div", "meta", member.name + " · " + new Date(m.createdAt).toLocaleTimeString("ja-JP", { hour:"2-digit", minute:"2-digit" })));
    if (m.targets?.length) info.append(el("div", "mention-label", m.targets.map(id => "@" + members.find(a => a.id === id)?.name).join(" ")));
    info.append(el("div", "bubble", m.body));
    article.append(avatar(member), info);
    box.append(article);
  }
  box.scrollTop = box.scrollHeight;
}
function renderMembers() {
  for (const m of members) {
    const row = el("div","member");
    const detail = el("div");
    detail.append(el("b",null,m.name),el("small",null,m.role || "人間"));
    row.append(avatar(m),detail);
    memberList.append(row);
    if (m.kind === "agent") {
      const label = el("label","target");
      const check = document.createElement("input");
      check.type = "checkbox";
      check.name = "agent";
      check.value = m.id;
      label.append(check, document.createTextNode("@" + m.name));
      options.append(label);
    }
  }
}
try {
  const response = await fetch("/demo/state");
  if (!response.ok) throw new Error("state");
  const state = await response.json();
  members = state.members;
  renderMembers();
  renderMessages(state.messages);
} catch {
  error.textContent = "ローカルサーバーに接続できません。";
  send.disabled = true;
}
form.addEventListener("submit", async event => {
  event.preventDefault();
  if (!input.value.trim() || send.disabled) return;
  const targets = [...form.querySelectorAll("input[name=agent]:checked")].map(node => node.value).sort();
  const text = input.value.trim();
  // Keep the same request id across an uncertain retry of identical input.
  if (!pending || pending.text !== text || JSON.stringify(pending.targets) !== JSON.stringify(targets)) {
    pending = { requestId: crypto.randomUUID(), text, targets };
  }
  send.disabled = true;
  input.readOnly = true;
  for (const check of form.querySelectorAll("input[name=agent]")) check.disabled = true;
  error.textContent = "";
  try {
    const response = await fetch("/demo/messages", {
      method:"POST", headers:{"Content-Type":"application/json"}, body:JSON.stringify(pending)
    });
    if (!response.ok) throw new Error("send");
    const state = await response.json();
    renderMessages(state.messages);
    input.value = "";
    pending = null;
  } catch {
    error.textContent = "送信結果を確認できません。同じ内容で再送できます。";
  } finally {
    send.disabled = false;
    input.readOnly = false;
    for (const check of form.querySelectorAll("input[name=agent]")) check.disabled = false;
    input.focus();
  }
});
