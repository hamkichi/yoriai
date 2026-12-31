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
        if (error === "mock_left" || error === "mock_membership_changed") {
          const failure=new Failure(error==="mock_left"?"宛先のMockは退室済みです。退室した宛先を外してください。":"参加状態が変わりました。現在の状態を確認し、宛先は選び直してください。");
          failure.rosterChanged=true;throw failure;
        }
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
export const members = (room, signal) => request(rooms + "/" + room + "/mock-participants", null, signal);
export const jobAction = (room, id, action, input) =>
  request(rooms + "/" + room + "/jobs/" + id + "/" + action, input);
export function historyWindow(room,signal,before=null) {
  return request(rooms+"/"+room+"/history-window?limit=50"+(before?"&before="+encodeURIComponent(before):""),null,signal);
}
// A job may be on an older loaded page. Refresh that exact row, not its entire suffix.
export async function jobRows(room,signal,seq) {
  const p=await request(rooms+"/"+room+"/messages?after="+(seq-1)+"&limit=1",null,signal);
  const row=p.messages[0];
  if(row?.seq!==seq || !row.job)throw new Failure("対象の依頼を読み込めません。");
  if(!["completed","cancelled","failed","unknown"].includes(row.job.status))return [row];
  return mergeMessages([row],(await historyWindow(room,signal)).messages);
}
// Job state only moves forward. A delayed or out-of-order history response
// must never resurrect an older status (or an older approval offer) over a
// newer one the UI has already seen; the first terminal state also stands.
const jobRank = {awaiting_owner:0, running:1, stopping:2,
  completed:3, cancelled:3, failed:3, unknown:3};
// State versions are [epoch, sequence] pairs: epoch increases once per Hub
// start, sequence within the start. Compare lexicographically so any
// post-restart snapshot orders after every pre-restart one, however large
// the old sequence grew. A bare number (older Hub) sorts as epoch 0.
function compareVersion(a, b) {
  const left = Array.isArray(a) ? a : [0, a], right = Array.isArray(b) ? b : [0, b];
  return left[0] - right[0] || left[1] - right[1];
}
function mergeMessage(prev, next) {
  if (!prev.job || !next.job || prev.job.id !== next.job.id) return next;
  // The server's monotonic state version orders snapshots exactly, including
  // awaiting_owner -> awaiting_owner changes such as an offer being denied
  // or expiring; a delayed older snapshot never revives a dead offer.
  if (prev.job.version != null && next.job.version != null) {
    const order = compareVersion(next.job.version, prev.job.version);
    if (order !== 0) return order > 0 ? next : {...next, job: prev.job};
  }
  const before = jobRank[prev.job.status] ?? -1, after = jobRank[next.job.status] ?? -1;
  if (after < before || (after === before && after === 3 && prev.job.status !== next.job.status))
    return {...next, job: prev.job};
  if (prev.job.status === "awaiting_owner" && next.job.status === "awaiting_owner" &&
      (prev.job.review?.expiresAt ?? -Infinity) > (next.job.review?.expiresAt ?? -Infinity))
    return {...next, job: {...next.job, review: prev.job.review}};
  return next;
}
export function mergeMessages(list, arrived) {
  const byId = new Map(list.map(m => [m.id,m]));
  for (const message of arrived)
    byId.set(message.id, byId.has(message.id) ? mergeMessage(byId.get(message.id), message) : message);
  return [...byId.values()].sort((a,b) => a.seq-b.seq);
}

// Same-origin local Hub only. The recipient never enters this request.
export const importReply = (room, input) => request(rooms + "/" + room + "/manual-imports", input);

/** Apply a single review mutation without changing the loaded page boundary. */
export function mergeReviewMutation(previous,board,created) {
  if(!previous)return board;
  const row=board.changedReview;
  let reviews=previous.reviews;
  if(row){
    if(reviews.some(r=>r.id===row.id))reviews=reviews.map(r=>r.id===row.id?row:r);
    else if(created)reviews=[row,...reviews];
  }
  return {...previous,people:board.people,reviews};
}

/** Revisions sum per-guest transition counters, persisted in the same room DB. */
export function newerRoster(room,previous,incoming) {
  if(incoming?.roomId!==room || !Number.isSafeInteger(incoming.revision) || incoming.revision<0)
    return previous;
  return previous?.roomId===room && previous.revision>=incoming.revision ? previous : incoming;
}
