/* eslint-disable */ /* GENERATED - do not edit; npm run build:parity */
"use strict";
var __defProp = Object.defineProperty;
var __getOwnPropDesc = Object.getOwnPropertyDescriptor;
var __getOwnPropNames = Object.getOwnPropertyNames;
var __hasOwnProp = Object.prototype.hasOwnProperty;
var __export = (target, all) => {
  for (var name in all)
    __defProp(target, name, { get: all[name], enumerable: true });
};
var __copyProps = (to, from, except, desc) => {
  if (from && typeof from === "object" || typeof from === "function") {
    for (let key of __getOwnPropNames(from))
      if (!__hasOwnProp.call(to, key) && key !== except)
        __defProp(to, key, { get: () => from[key], enumerable: !(desc = __getOwnPropDesc(from, key)) || desc.enumerable });
  }
  return to;
};
var __toCommonJS = (mod) => __copyProps(__defProp({}, "__esModule", { value: true }), mod);

// action/parity-entry.mjs
var parity_entry_exports = {};
__export(parity_entry_exports, {
  INLINE_SENTINEL: () => INLINE_SENTINEL,
  LANE_IDS: () => LANE_IDS,
  PROOF_LEVELS: () => PROOF_LEVELS,
  REVIEW_CAUSE_COPY: () => REVIEW_CAUSE_COPY,
  REVIEW_DID_NOT_RUN_CAUSES: () => REVIEW_DID_NOT_RUN_CAUSES,
  REVIEW_FINDINGS_CONTEXT: () => REVIEW_FINDINGS_CONTEXT,
  REVIEW_HEALTH_CONTEXT: () => REVIEW_HEALTH_CONTEXT,
  REVIEW_HEALTH_DESCRIPTION_MAX: () => REVIEW_HEALTH_DESCRIPTION_MAX,
  REVIEW_OUTCOMES: () => REVIEW_OUTCOMES,
  SENTINEL: () => SENTINEL,
  SEVERITIES: () => SEVERITIES,
  SEVERITY_GLYPH: () => SEVERITY_GLYPH,
  SEVERITY_LABEL: () => SEVERITY_LABEL,
  SKIPPED_BY_DESIGN_REASONS: () => SKIPPED_BY_DESIGN_REASONS,
  STATUS_GLYPH: () => STATUS_GLYPH,
  VERDICT_LABEL: () => VERDICT_LABEL,
  VERDICT_STATUS: () => VERDICT_STATUS,
  alertTypeForStatus: () => alertTypeForStatus,
  bestFindingProof: () => bestFindingProof,
  causeFromErrorCode: () => causeFromErrorCode,
  cell: () => cell,
  classifyReviewHealth: () => classifyReviewHealth,
  code: () => code,
  completedOutcomeOf: () => completedOutcomeOf,
  conclusionFromReport: () => conclusionFromReport,
  extractSuggestion: () => extractSuggestion,
  findingsOf: () => findingsOf,
  formatUsd: () => formatUsd,
  inlineDedupKey: () => inlineDedupKey,
  isArgusInlineBody: () => isArgusInlineBody,
  laneList: () => laneList,
  laneProof: () => laneProof,
  manifestDuration: () => manifestDuration,
  manifestRow: () => manifestRow,
  manifestToRunView: () => manifestToRunView,
  maskSecrets: () => maskSecrets,
  normalizeFindingMessage: () => normalizeFindingMessage,
  normalizeReviewOutcomeRecord: () => normalizeReviewOutcomeRecord,
  parseInlineBody: () => parseInlineBody,
  plural: () => plural,
  proofMeter: () => proofMeter,
  reproducedCount: () => reproducedCount,
  sanitizeCommentText: () => sanitizeCommentText,
  shortHash: () => shortHash,
  verdictAlert: () => verdictAlert,
  verdictGlyph: () => verdictGlyph,
  verdictLead: () => verdictLead
});
module.exports = __toCommonJS(parity_entry_exports);

// src/report/manifest.ts
var LANE_IDS = ["review", "flow", "app", "a0"];

// src/report/viewmodel.ts
var LANE_STATUS_LABEL = {
  passed: "passed",
  failed: "failed",
  skipped: "skipped",
  blocked: "blocked",
  unavailable: "unavailable",
  inconclusive: "inconclusive"
};
var STATUS_GLYPH = {
  passed: "\u25CF",
  failed: "\u2298",
  skipped: "\u2013",
  blocked: "\u2296",
  unavailable: "\u25CC",
  inconclusive: "\u25D0"
};
var PROOF_LEVELS = ["suspected", "corroborated", "exercised", "reproduced"];
var PROOF_NOTCH_FILLED = "\u25B0";
var PROOF_NOTCH_EMPTY = "\u25B1";
function proofMeter(level) {
  const filled = PROOF_LEVELS.indexOf(level ?? "") + 1;
  return PROOF_NOTCH_FILLED.repeat(filled) + PROOF_NOTCH_EMPTY.repeat(PROOF_LEVELS.length - filled);
}
var SEVERITIES = ["bug", "risk", "nit", "q"];
var SEVERITY_GLYPH = {
  bug: "\u25C6",
  risk: "\u25C8",
  nit: "\u25CB",
  q: "\u25A1"
};
var SEVERITY_LABEL = {
  bug: "bug",
  risk: "risk",
  nit: "nit",
  q: "question"
};
var VERDICT_STATUS = {
  approve: "passed",
  needs_changes: "failed",
  pass: "passed"
};
var VERDICT_LABEL = {
  approve: "approve",
  needs_changes: "needs changes",
  pass: "clean"
};
function verdictGlyph(verdict) {
  return STATUS_GLYPH[VERDICT_STATUS[verdict]];
}
function laneDurationMs(lane) {
  if (lane.startedAt === void 0 || lane.finishedAt === void 0) return void 0;
  const ms = Date.parse(lane.finishedAt) - Date.parse(lane.startedAt);
  return Number.isFinite(ms) && ms >= 0 ? ms : void 0;
}
function laneView(lane) {
  return {
    lane: lane.lane,
    selected: lane.selected,
    status: lane.status,
    statusLabel: LANE_STATUS_LABEL[lane.status],
    statusIcon: STATUS_GLYPH[lane.status],
    summary: lane.summary,
    reason: lane.reason,
    reportPath: lane.reportPath,
    model: lane.model ?? lane.usage?.model,
    usage: lane.usage,
    budget: lane.budget,
    cache: lane.cache,
    headBinding: lane.headBinding,
    startedAt: lane.startedAt,
    finishedAt: lane.finishedAt,
    durationMs: laneDurationMs(lane)
  };
}
function manifestToRunView(manifest) {
  const lanes = LANE_IDS.map((id) => laneView(manifest.lanes[id]));
  return {
    runId: manifest.runId,
    schemaVersion: manifest.schemaVersion,
    startedAt: manifest.startedAt,
    finishedAt: manifest.finishedAt,
    status: manifest.aggregate.status,
    statusLabel: LANE_STATUS_LABEL[manifest.aggregate.status],
    statusIcon: STATUS_GLYPH[manifest.aggregate.status],
    ok: manifest.aggregate.ok,
    costUsd: manifest.aggregate.costUsd,
    calls: manifest.aggregate.calls,
    tokens: manifest.aggregate.tokens,
    repo: manifest.identity.repo,
    pr: manifest.identity.pr,
    intendedHeadSha: manifest.identity.intendedHeadSha,
    checkoutSha: manifest.identity.checkoutSha,
    headBinding: manifest.lanes.review.headBinding,
    lanes,
    selectedLanes: lanes.filter((lane) => lane.selected)
  };
}
var SECRET_PATTERNS = [
  /sk-or-[A-Za-z0-9_-]{4,}/g,
  /sk-[A-Za-z0-9_-]{8,}/g,
  /gh[pousr]_[A-Za-z0-9_]{8,}/g,
  /github_pat_[A-Za-z0-9_]{8,}/g,
  /xox[baprs]-[A-Za-z0-9-]{8,}/g,
  /AKIA[A-Z0-9]{16}/g,
  /npm_[A-Za-z0-9]{8,}/g,
  /Bearer\s+[A-Za-z0-9._~+/=-]{10,}/gi,
  /eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{5,}/g,
  /:\/\/[^/\s:@]{1,64}:[^/\s:@]{6,}@/g
];
function maskSecrets(s) {
  let out = s;
  for (const re of SECRET_PATTERNS) out = out.replace(re, "\u2022\u2022\u2022");
  return out;
}
function formatUsd(n) {
  return `$${(n ?? 0).toFixed(6)}`;
}

// src/report/health.ts
var REVIEW_OUTCOMES = ["clean", "findings", "skipped-by-design", "did-not-run"];
var REVIEW_DID_NOT_RUN_CAUSES = [
  "missing key",
  "auth rejected",
  "quota or rate limit",
  "model unavailable",
  "runtime error",
  "stale or missing report",
  "head moved",
  "no reviewable lanes"
];
var SKIPPED_BY_DESIGN_REASONS = ["disabled", "empty diff"];
var REVIEW_HEALTH_CONTEXT = "argus-reviewer/health";
var REVIEW_FINDINGS_CONTEXT = "argus-reviewer";
var REVIEW_HEALTH_DESCRIPTION_MAX = 140;
var REVIEW_CAUSE_COPY = {
  "missing key": { label: "missing key", hint: "set OPENROUTER_API_KEY" },
  "auth rejected": { label: "auth rejected", hint: "rotate OPENROUTER_API_KEY" },
  "quota or rate limit": { label: "quota or rate limit", hint: "check credit or retry later" },
  "model unavailable": { label: "model unavailable", hint: "check the model or retry later" },
  "runtime error": { label: "runtime error", hint: "check the workflow logs" },
  "stale or missing report": { label: "stale or missing report", hint: "re-run the workflow" },
  "head moved": { label: "head moved", hint: "re-run on the new head" },
  "no reviewable lanes": { label: "no reviewable lanes", hint: "adjust review.exclude or lanes" }
};
function isRecord(v) {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}
function isReviewDidNotRunCause(v) {
  return typeof v === "string" && REVIEW_DID_NOT_RUN_CAUSES.includes(v);
}
function isSkippedByDesignReason(v) {
  return typeof v === "string" && SKIPPED_BY_DESIGN_REASONS.includes(v);
}
function normalizeReviewOutcomeRecord(v) {
  if (!isRecord(v)) return void 0;
  switch (v.outcome) {
    case "clean":
    case "findings":
      return { outcome: v.outcome };
    case "skipped-by-design":
      return isSkippedByDesignReason(v.reason) ? { outcome: "skipped-by-design", reason: v.reason } : void 0;
    case "did-not-run":
      return isReviewDidNotRunCause(v.cause) ? { outcome: "did-not-run", cause: v.cause } : void 0;
    default:
      return void 0;
  }
}
function causeFromErrorCode(code2) {
  switch (code2) {
    case "OPENROUTER_KEY_MISSING":
      return "missing key";
    case "OPENROUTER_KEY_REJECTED":
      return "auth rejected";
    case "OPENROUTER_OUT_OF_CREDIT":
    case "OPENROUTER_RATE_LIMITED":
      return "quota or rate limit";
    case "PROVIDER_UNAVAILABLE":
    case "MODEL_UNAVAILABLE":
      return "model unavailable";
    default:
      return "runtime error";
  }
}
function isHeadSha(v) {
  return typeof v === "string" && /^[0-9a-f]{40}$/i.test(v);
}
function didNotRun(cause, targetSha) {
  const copy = REVIEW_CAUSE_COPY[cause];
  return {
    outcome: "did-not-run",
    cause,
    state: "failure",
    description: `${STATUS_GLYPH.unavailable} did not run \xB7 ${copy.label} \xB7 ${copy.hint}`,
    findingsAllowed: false,
    targetSha
  };
}
function skippedByDesign(reason, targetSha) {
  return {
    outcome: "skipped-by-design",
    reason,
    state: "success",
    description: `${STATUS_GLYPH.skipped} ${LANE_STATUS_LABEL.skipped} by design \xB7 ${reason}`,
    findingsAllowed: false,
    targetSha
  };
}
function completed(outcome, targetSha, reviewedHeadSha) {
  return {
    outcome,
    state: "success",
    description: `${STATUS_GLYPH.passed} ${LANE_STATUS_LABEL.passed} \xB7 ` + (outcome === "clean" ? "clean review" : "findings reported"),
    findingsAllowed: true,
    targetSha: reviewedHeadSha ?? targetSha
  };
}
function completedOutcomeOf(input) {
  const record = normalizeReviewOutcomeRecord(input.outcome);
  if (record?.outcome === "clean" || record?.outcome === "findings") return record.outcome;
  if (record !== void 0 || input.legacyCompleted !== true) return void 0;
  if (input.verdict === "needs_changes") return "findings";
  if (input.verdict === "pass" || input.verdict === "approve") return "clean";
  return void 0;
}
function classifyReviewHealth(input) {
  const target = input.liveHeadSha ?? input.eventHeadSha;
  const hasPrHeads = input.prContext && isHeadSha(input.eventHeadSha) && isHeadSha(input.liveHeadSha);
  if (input.disabled) {
    if (!hasPrHeads) return didNotRun("runtime error", target);
    if (input.liveHeadSha !== input.eventHeadSha) {
      return didNotRun("head moved", input.liveHeadSha);
    }
    return skippedByDesign("disabled", input.liveHeadSha);
  }
  if (!input.hasKey) return didNotRun("missing key", target);
  if (!hasPrHeads) return didNotRun("runtime error", target);
  if (input.liveHeadSha !== input.eventHeadSha) {
    return didNotRun("head moved", input.liveHeadSha);
  }
  if (!input.reportPresent || !input.reportFresh) {
    return didNotRun("stale or missing report", input.liveHeadSha);
  }
  const record = normalizeReviewOutcomeRecord(input.outcome);
  if (record?.outcome === "did-not-run") {
    return didNotRun(record.cause, input.liveHeadSha);
  }
  if (record?.outcome === "skipped-by-design" && record.reason === "empty diff") {
    if (!isHeadSha(input.reviewedHeadSha) || !isHeadSha(input.reportHeadSha)) {
      return didNotRun("stale or missing report", input.liveHeadSha);
    }
    if (input.reviewedHeadSha !== input.liveHeadSha || input.reportHeadSha !== input.liveHeadSha) {
      return didNotRun("head moved", input.liveHeadSha);
    }
    return skippedByDesign("empty diff", input.liveHeadSha);
  }
  if (record?.outcome === "clean" || record?.outcome === "findings") {
    if (!isHeadSha(input.reviewedHeadSha) || !isHeadSha(input.reportHeadSha)) {
      return didNotRun("stale or missing report", input.liveHeadSha);
    }
    if (input.reviewedHeadSha !== input.liveHeadSha || input.reportHeadSha !== input.liveHeadSha) {
      return didNotRun("head moved", input.liveHeadSha);
    }
    return completed(record.outcome, input.liveHeadSha, input.reviewedHeadSha);
  }
  if (record === void 0 && input.legacyCompleted === true) {
    if (!isHeadSha(input.reviewedHeadSha) || !isHeadSha(input.reportHeadSha)) {
      return didNotRun("stale or missing report", input.liveHeadSha);
    }
    if (input.reviewedHeadSha !== input.liveHeadSha || input.reportHeadSha !== input.liveHeadSha) {
      return didNotRun("head moved", input.liveHeadSha);
    }
    const outcome = completedOutcomeOf(input);
    if (outcome !== void 0) return completed(outcome, input.liveHeadSha, input.reviewedHeadSha);
  }
  if (!input.hasReviewableLanes) return didNotRun("no reviewable lanes", input.liveHeadSha);
  return didNotRun("runtime error", input.liveHeadSha);
}

// src/review/inline.ts
var INLINE_SENTINEL = "<!-- argus-reviewer:inline -->";
var LEGACY_PREFIX = "**argus-reviewer";
var LEGACY_LINE = /^\*\*argus-reviewer ([^:*]+):\*\* ?(.*)$/;
var SEVERITY_LINE = /^(?:\S+ )?\*\*([^*]+)\*\* · /;
var CATEGORY_SUFFIX = /\s*`(?:correctness|security|performance|usability|convention|other)`$/;
var MESSAGE_PREFIX = new RegExp("^(?:L\\d+(?:-\\d+)?:|\\p{Extended_Pictographic}\\u{FE0F}?|(?:bug|risk|nit|q|question):)\\s*", "iu");
function normalizeFindingMessage(message) {
  let out = message.trim();
  for (let i = 0; i < 4; i++) {
    const next = out.replace(MESSAGE_PREFIX, "");
    if (next === out) break;
    out = next;
  }
  return out;
}
function keyMessage(message) {
  return normalizeFindingMessage(message.replace(CATEGORY_SUFFIX, "")).replace(/\s+/g, " ").trim();
}
var LABEL_TO_SEVERITY = new Map(SEVERITIES.map((s) => [SEVERITY_LABEL[s], s]));
function parseInlineBody(body) {
  const lines = body.split(/\r?\n/);
  if (body.startsWith(LEGACY_PREFIX)) {
    const m = LEGACY_LINE.exec(lines[0] ?? "");
    if (m === null) return void 0;
    return { severity: (m[1] ?? "").trim(), message: keyMessage(m[2] ?? "") };
  }
  if (lines[0] === INLINE_SENTINEL) {
    const m = SEVERITY_LINE.exec(lines[1] ?? "");
    if (m === null) return void 0;
    const word = (m[1] ?? "").trim();
    return { severity: LABEL_TO_SEVERITY.get(word) ?? word, message: keyMessage(lines[2] ?? "") };
  }
  return void 0;
}
function isArgusInlineBody(body) {
  return body.startsWith(LEGACY_PREFIX) || body.startsWith(INLINE_SENTINEL);
}
function shortHash(s) {
  let h = 5381;
  for (let i = 0; i < s.length; i++) h = (h << 5) + h + s.charCodeAt(i) | 0;
  return (h >>> 0).toString(16).padStart(8, "0");
}
function extractSuggestion(body) {
  const m = /\r?\n(`{4,})suggestion\r?\n([\s\S]*?)\r?\n\1/.exec(body);
  return m?.[2] ?? "";
}
function inlineDedupKey(path, line, body) {
  const parsed = parseInlineBody(body);
  const hash = shortHash(extractSuggestion(body));
  if (parsed === void 0) return `${path}:${line}:${body.split("\n")[0]}:${hash}`;
  return `${path}:${line}:${parsed.severity}:${parsed.message}:${hash}`;
}

// src/report/comment.ts
var SENTINEL = "<!-- argus-reviewer -->";
function cell(s, max = 200) {
  return maskSecrets(
    String(s ?? "").replace(/\|/g, "\\|").replace(/[\r\n]+/g, " ")
  ).slice(0, max);
}
function code(s) {
  const t = cell(s);
  const longest = Math.max(0, ...(t.match(/`+/g) ?? []).map((r) => r.length));
  const fence = "`".repeat(longest + 1);
  const pad = t.startsWith("`") || t.endsWith("`") ? " " : "";
  return `${fence}${pad}${t}${pad}${fence}`;
}
var MAX_COMMENT_MESSAGE = 500;
function sanitizeCommentText(s) {
  return s.replace(/\s+/g, " ").replace(/([`~])\1{2,}/g, (run) => `${run[0]}\u200B${run.slice(1)}`).replace(/@(?=[A-Za-z0-9])/g, "@\u200B").replace(/\]\(/g, "]\u200B(").replace(/<\//g, "<\u200B/").trim().slice(0, MAX_COMMENT_MESSAGE);
}
function plural(n, one, many = `${one}s`) {
  return `${n} ${n === 1 ? one : many}`;
}
function statusText(status) {
  return `${STATUS_GLYPH[status]} ${status}`;
}
function proofText(level) {
  if (level === null) return "";
  if (level === "none") return `${proofMeter(void 0)} none`;
  return `${proofMeter(level)} ${level}`;
}
function findingsOf(cr) {
  return cr !== void 0 && Array.isArray(cr.findings) ? cr.findings : [];
}
function bestFindingProof(cr) {
  let best = 0;
  for (const f of findingsOf(cr)) {
    best = Math.max(best, PROOF_LEVELS.indexOf(f.evidence?.status ?? ""));
  }
  return PROOF_LEVELS[best] ?? "suspected";
}
function laneProof(lane, status, cr) {
  if (status === "skipped") return null;
  if (status === "blocked" || status === "unavailable") return "none";
  if (status === "inconclusive" || lane === "a0") return "suspected";
  if (lane === "review") return bestFindingProof(cr);
  return "exercised";
}
function manifestRow(lane, cr) {
  if (!lane.selected) {
    return { lane: lane.lane, status: "skipped", result: "not selected", proof: null, spend: "" };
  }
  if (lane.lane === "review" && cr?.skipped === true) {
    const p = skipPresentation(cr);
    return {
      lane: lane.lane,
      status: p.status,
      statusLabel: p.statusLabel,
      result: p.result,
      proof: p.proof,
      spend: ""
    };
  }
  return {
    lane: lane.lane,
    status: lane.status,
    result: lane.reason ?? lane.summary ?? "",
    proof: laneProof(lane.lane, lane.status, cr),
    spend: lane.usage.metered ? formatUsd(lane.usage.costUsd) : "unmetered"
  };
}
function reproducedCount(cr) {
  return typeof cr.provenBlockers === "number" ? cr.provenBlockers : findingsOf(cr).filter((f) => f.evidence?.status === "reproduced").length;
}
function skipPresentation(cr) {
  const record = normalizeReviewOutcomeRecord(cr.outcome);
  if (record?.outcome === "did-not-run") {
    const copy = REVIEW_CAUSE_COPY[record.cause];
    return {
      status: "unavailable",
      statusLabel: `${STATUS_GLYPH.unavailable} did not run`,
      result: `did not run \xB7 ${copy.label}`,
      proof: "none",
      line: `${STATUS_GLYPH.unavailable} **did not run:** ${copy.label}. Fix: ${copy.hint}.`
    };
  }
  if (record?.outcome === "skipped-by-design") {
    return {
      status: "skipped",
      statusLabel: `${STATUS_GLYPH.skipped} skipped by design`,
      result: `skipped by design \xB7 ${record.reason}`,
      proof: null,
      line: `${STATUS_GLYPH.skipped} **Skipped by design:** ${record.reason}.`
    };
  }
  return {
    status: "skipped",
    statusLabel: statusText("skipped"),
    result: cr.summary ?? "skipped",
    proof: null,
    line: `Code review skipped: ${cell(cr.summary, 300)}`
  };
}
var ARGUS_EYE_MARK = '<picture><source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/duketopceo/Argus/main/assets/brand/export/mark-24-dark.svg"><img src="https://raw.githubusercontent.com/duketopceo/Argus/main/assets/brand/export/mark-24-light.svg" width="20" height="20" alt=""></picture>';
var ALERT_BY_GLYPH = {
  [STATUS_GLYPH.passed]: "TIP",
  [STATUS_GLYPH.failed]: "CAUTION",
  [STATUS_GLYPH.inconclusive]: "WARNING",
  [STATUS_GLYPH.blocked]: "WARNING",
  [STATUS_GLYPH.unavailable]: "WARNING",
  [STATUS_GLYPH.skipped]: "NOTE"
};
function alertTypeForStatus(status) {
  return ALERT_BY_GLYPH[status.trimStart().charAt(0)] ?? "NOTE";
}
function verdictAlert(status, verdict) {
  const lines = [
    `> [!${alertTypeForStatus(status)}]`,
    `> ### ${ARGUS_EYE_MARK} Argus: ${status}`
  ];
  const lead = String(verdict).replace(/[\r\n]+/g, " ").trim();
  if (lead !== "") lines.push(`> ${lead}`);
  return lines;
}
function laneList(rows) {
  if (!Array.isArray(rows) || rows.length === 0) return [];
  const lines = ["**Lanes**"];
  for (const r of rows) {
    const bits = [`**${cell(r.lane)}**`, r.statusLabel ?? statusText(r.status)];
    const result = cell(r.result);
    if (result !== "") bits.push(result);
    const proof = proofText(r.proof);
    if (proof !== "") bits.push(proof);
    if (r.spend !== "") bits.push(r.spend);
    lines.push(`- ${bits.join(" \xB7 ")}`);
  }
  return lines;
}
var settled = (s) => s === "passed" || s === "skipped";
var MARKDOWN_LEAD = { strong: (s) => `**${s}**`, code, text: cell };
function verdictLead(rows, cr, f = MARKDOWN_LEAD) {
  const findings = findingsOf(cr);
  const reviewed = cr !== void 0 && cr.skipped !== true;
  if (reviewed) {
    const reproduced = reproducedCount(cr);
    if (reproduced > 0) {
      const files = new Set(findings.filter((x) => x.evidence?.status === "reproduced").map((x) => x.file));
      const where = files.size === 1 ? ` in ${f.code([...files][0])}` : "";
      return `${f.strong(`${plural(reproduced, "finding")} reproduced`)}${where}`;
    }
  }
  const failing = rows.filter((r) => r.lane !== "review" && !settled(r.status));
  if (failing.length > 0) return f.strong(failing.map((r) => `${f.text(r.lane)} ${r.status}`).join(", "));
  if (reviewed && findings.length > 0) return f.strong(`${plural(findings.length, "finding")}, none reproduced`);
  const review = rows.find((r) => r.lane === "review");
  if (review !== void 0 && !settled(review.status)) return f.strong(`review ${review.status}`);
  if (reviewed) return f.strong("No findings");
  return f.strong(rows.some((r) => r.status !== "skipped") ? "All selected lanes passed" : "No lane ran");
}
function manifestDuration(m) {
  const ms = Date.parse(m.finishedAt) - Date.parse(m.startedAt);
  return Number.isFinite(ms) ? ms : void 0;
}
function conclusionFromReport(report, missingKey = false) {
  if (missingKey) return "neutral";
  if (!report) return "failure";
  return report.ok ? "success" : "failure";
}
// Annotate the CommonJS export names for ESM import in node:
0 && (module.exports = {
  INLINE_SENTINEL,
  LANE_IDS,
  PROOF_LEVELS,
  REVIEW_CAUSE_COPY,
  REVIEW_DID_NOT_RUN_CAUSES,
  REVIEW_FINDINGS_CONTEXT,
  REVIEW_HEALTH_CONTEXT,
  REVIEW_HEALTH_DESCRIPTION_MAX,
  REVIEW_OUTCOMES,
  SENTINEL,
  SEVERITIES,
  SEVERITY_GLYPH,
  SEVERITY_LABEL,
  SKIPPED_BY_DESIGN_REASONS,
  STATUS_GLYPH,
  VERDICT_LABEL,
  VERDICT_STATUS,
  alertTypeForStatus,
  bestFindingProof,
  causeFromErrorCode,
  cell,
  classifyReviewHealth,
  code,
  completedOutcomeOf,
  conclusionFromReport,
  extractSuggestion,
  findingsOf,
  formatUsd,
  inlineDedupKey,
  isArgusInlineBody,
  laneList,
  laneProof,
  manifestDuration,
  manifestRow,
  manifestToRunView,
  maskSecrets,
  normalizeFindingMessage,
  normalizeReviewOutcomeRecord,
  parseInlineBody,
  plural,
  proofMeter,
  reproducedCount,
  sanitizeCommentText,
  shortHash,
  verdictAlert,
  verdictGlyph,
  verdictLead
});
