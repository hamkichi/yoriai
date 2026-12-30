/**
 * Pure, fail-closed route selection. This does not authenticate callers.
 * Inputs must be derived from trusted server state, never taken directly from
 * user-controlled requests. ACL, job deduplication, and atomic budget
 * reservation are separate mandatory server-side steps.
 */
export function route(input, members) {
  const {
    kind, targets, senderId, requesterId, roomId, depth, remaining,
    delegatedTargets = [], visited = [],
  } = input;
  if (!["human_message", "agent_handoff"].includes(kind)) return [];
  if (!Number.isSafeInteger(depth) || depth < 0 || depth >= 3 ||
      !Number.isSafeInteger(remaining) || remaining <= 0 ||
      !Array.isArray(targets) || !Array.isArray(delegatedTargets) ||
      !Array.isArray(visited)) return [];
  const sender = members.find(m => m.id === senderId && m.roomId === roomId && m.active);
  if (!sender || (kind === "human_message" &&
      (sender.kind !== "human" || sender.id !== requesterId)) ||
      (kind === "agent_handoff" &&
      (sender.kind !== "agent" || sender.ownerId !== requesterId))) return [];
  const result = [];
  for (const id of new Set(targets)) {
    if (result.length >= remaining || id === senderId || visited.includes(id)) continue;
    if (kind === "agent_handoff" && !delegatedTargets.includes(id)) continue;
    const agent = members.find(m => m.id === id && m.roomId === roomId && m.active && m.kind === "agent");
    if (!agent) continue;
    result.push({ agentId: id, status: agent.ownerId === requesterId ? "queued" : "awaiting_owner" });
  }
  return result;
}
