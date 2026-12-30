// Sprint 2b-1: pure display model for synthetic evidence; not a transport or authorization.
const STATUS = Object.freeze({
  notRun: "未診断。料金条件未確認：送信していません。",
  unknown: "条件未確認：送信していません。",
  billingUnknown: "料金条件未確認：送信していません。",
  mismatch: "条件不一致：送信していません。",
  awaitingOwner: "所有者確認待ち（合成例）。実Codexには送信していません。",
});

function outcome(state, messageKey = state) {
  // Only fixed, non-sensitive values cross the display boundary. No executable grant.
  return Object.freeze({state, message: STATUS[messageKey], maySend: false});
}

// These are synthetic expectations, not a list of trusted real endpoints or CLI versions.
// Fields represent independently normalized observations; none is inferred from another.
const EXPECT = Object.freeze({
  schema: "fixture-v1", protocol: "fixture-v1", auth: "chatgpt", provider: "openai",
  endpoint: "https://fixture.invalid/codex", profile: "fixture-isolated",
  argv: "no-overrides", environment: "no-overrides", configLayers: "no-overrides",
  managedRequirements: "compatible", externalTools: "none", mcp: "none",
  shell: "disabled", web: "disabled", creditSpend: "blocked", autoReload: "off",
  nextTurnCost: "no-charge-proven",
});
const BILLING = new Set(["creditSpend", "autoReload", "nextTurnCost"]);
const HINTS = new Set(["requiresOpenaiAuth", "rateLimitRemaining", "approvalPolicy"]);

// JSON.parse has already validated syntax. In a flat object, each colon outside a
// quoted string denotes one member; Object.keys counts each decoded name only once.
function uniqueScalarMembers(json, obj) {
  if (Object.values(obj).some(value => value !== null && typeof value === "object")) return false;
  const structural = json.replace(/"(?:[^"\\]|\\.)*"/gu, "");
  return structural.split(":").length - 1 === Object.keys(obj).length;
}

// Diagnostic fixtures are bounded JSON text, not paths, callbacks, live settings or account replies.
// No subprocess/network/timer/storage imports. Every result, including awaitingOwner, forbids sending.
export function diagnoseSynthetic(json) {
  if (json === undefined) return outcome("notRun");
  if (typeof json !== "string" || json.length > 4096) return outcome("unknown", "billingUnknown");
  let f;
  try { f = JSON.parse(json); } catch { return outcome("unknown", "billingUnknown"); }
  if (!f || typeof f !== "object" || Array.isArray(f) || !uniqueScalarMembers(json,f) ||
      !Object.hasOwn(f, "kind") || f.kind !== "yoriai-synthetic" ||
      !Object.hasOwn(f, "observation") || f.observation !== "consistent" ||
      Object.keys(f).some(k => !Object.hasOwn(EXPECT,k) && !HINTS.has(k) && k !== "kind" && k !== "observation")) {
    return outcome("unknown", "billingUnknown");
  }

  // Hints can never upgrade a gate. Reject malformed or conflicting observations.
  if ((Object.hasOwn(f,"requiresOpenaiAuth") &&
       (typeof f.requiresOpenaiAuth !== "boolean" || (f.auth === "chatgpt" && !f.requiresOpenaiAuth))) ||
      (Object.hasOwn(f,"rateLimitRemaining") &&
       (!Number.isFinite(f.rateLimitRemaining) || f.rateLimitRemaining < 0)) ||
      (Object.hasOwn(f,"approvalPolicy") && typeof f.approvalPolicy !== "string")) {
    return outcome("unknown", "billingUnknown");
  }

  let missing = false, missingCost = false, mismatch = false;
  for (const [k, expected] of Object.entries(EXPECT)) {
    if (!Object.hasOwn(f,k) || f[k] === null || f[k] === "unknown" ||
        typeof f[k] !== "string" || f[k].length === 0) {
      missing = true;
      if (BILLING.has(k)) missingCost = true;
    } else if (f[k] !== expected) {
      mismatch = true;
    }
  }
  if (missingCost) return outcome("unknown", "billingUnknown");
  if (missing) return outcome("unknown");
  if (mismatch) return outcome("mismatch");
  return outcome("awaitingOwner");
}
