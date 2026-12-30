const rooms = "/api/rooms";
export class Failure extends Error {
  constructor(message, unknown = false) { super(message); this.unknown = unknown; }
}
export async function request(path, input, signal) {
  const options = { cache: "no-store", credentials: "omit", redirect: "error",
    signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(15000)]) : AbortSignal.timeout(15000) };
  if (input) Object.assign(options, { method: "POST", headers: {"Content-Type": "application/json"}, body: JSON.stringify(input) });
  try {
    const response = await fetch(path, options);
    if (!response.ok) {
      if (response.status === 429) throw new Failure("上限に達しました。別の部屋でお試しください。");
      if (response.status === 409) {
        const {error} = await response.json();
        if (error === "codex_busy") throw new Failure("この部屋のCodex依頼が残っています。先に承認または停止してください。");
        throw new Failure("以前の操作と内容が一致しません。履歴を確認してください。");
      }
      if (response.status >= 500) throw new Error("hub");
      throw new Failure("Hubが要求を受け付けませんでした（" + response.status + "）。");
    }
    return await response.json();
  } catch (e) {
    if (e instanceof Failure || signal?.aborted) throw e;
    throw new Failure(input ? "結果は未確定です。保存されている可能性があります。同じ内容・同じ番号で確認できます。" : "Hubに接続できません。起動状態を確認してください。", !!input);
  }
}
export const listRooms = signal => request(rooms, null, signal);
export const addRoom = input => request(rooms, input);
export const send = (room, input) => request(rooms + "/" + room + "/messages", input);
export const members = (room, signal) => request(rooms + "/" + room + "/members?include=codex", null, signal);
export const jobAction = (room, id, action, input) =>
  request(rooms + "/" + room + "/jobs/" + id + "/" + action, input);
export async function history(room, signal, after = 0) {
  const all = [];

  for (;;) {
    const page = await request(rooms + "/" + room + "/messages?after=" + after + "&limit=100", null, signal);
    all.push(...page.messages);
    if (!page.hasMore) return all;
    if (!(page.after > after)) throw new Failure("履歴を読み込めません。");
    after = page.after;
  }
}
export function mergeMessages(list, arrived) {
  return [...new Map([...list, ...arrived].map(m => [m.id,m])).values()].sort((a,b) => a.seq-b.seq);
}
