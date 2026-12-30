// No transport, storage, account access or side effects. A preview is not a draft.
const subject = "寄り合い：選択した発言について";
export const uriLimit = 2000;
export function validReply(text) {
  return typeof text === "string" && text.length <= 2000 && !!text.trim()
    && text.isWellFormed() && !/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/u.test(text);
}
function checked(roomId, selected, to) {
  if (typeof roomId !== "string" || !roomId || !Array.isArray(selected) || selected.length !== 1 ||
      selected[0]?.roomId !== roomId || !selected[0]?.id)
    throw Error("この部屋の発言を1件だけ選んでください。");
  // A narrow ASCII dot-atom subset; reject delimiters, display names, whitespace and multiple recipients.
  if (typeof to !== "string" || to.length > 72 || /[^A-Za-z0-9._+@-]/u.test(to) ||
      !/^[A-Za-z0-9_+-]+(?:\.[A-Za-z0-9_+-]+)*@muse\.ai$/iu.test(to))
    throw Error("本人のMuseの宛先を1件だけ入力してください（@muse.ai）。");
  const {id,text} = selected[0];
  if (!validReply(text)) throw Error("この発言の本文は空、長すぎる、または扱えない文字を含んでいます。");
  const body = text.replace(/\r\n|\r|\n/g,"\r\n");
  if ("mailto:".length + to.length + "?subject=".length + encodeURIComponent(subject).length +
      "&body=".length + encodeURIComponent(body).length > uriLimit)
    throw Error("下書きの長さが上限を超えました。本文を省略せず、ここで止めました。");
  return Object.freeze({roomId,id,text,to,subject,body});
}
export const previewDraft = checked;
export function confirmDraft(preview, roomId, selected, to, confirmed) {
  if (confirmed !== true || !preview) throw Error("共有内容の確認が必要です。");
  const now = checked(roomId,selected,to);
  if (Object.keys(now).some(key => now[key] !== preview[key])) throw Error("選択内容が変わりました。もう一度確認してください。");
  return "mailto:"+now.to+"?subject="+encodeURIComponent(now.subject)+"&body="+encodeURIComponent(now.body);
}
