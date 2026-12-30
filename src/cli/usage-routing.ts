export const consultUsage = `Usage: cloving consult packs [--json]
       cloving consult <question> [--domain <domain>] [--mode snippets_only|targeted_excerpts|full_prefix_pack] [--base-url <loopback-url>] [--model <model-id>] [--max-snippets <1..4>] [--timeout-ms <ms>] [--json]

Queries the strictly read-only, domain-gated local specialist consultant.
Covers three versioned official-doc packs: ruby-rails, typescript-node and ci-workflows.
Questions without a matching domain signal return skip-domain-gate and make no model call.
Model modes only connect to loopback endpoints (127.0.0.1, localhost or ::1), refuse redirects, enforce an in-process per-client concurrency cap (<= 2) and circuit breaker (not shared across separate CLI processes), and fail open to deterministic snippets_only with verbatim official citations.
Usable locally on private and public repositories without sending data to external APIs.
`;

export const routingUsage = `Usage: cloving routing status [--json] [--repository <directory>]
       cloving routing check --repo <owner/repo> --visibility <public|private|unknown> --cost-usd <n> --text <text> [--text <text> ...] [--escalations-used <n>] [--local-passed] [--worktree-reset] [--tripwires <json-file>] [--json] [--repository <directory>]
       cloving routing tripwires --input <json-file> [--json]

Inspects and evaluates the opt-in bounded-escalation routing policy and its seven quantitative stop/rollback tripwires.
Routing defaults to off. Policy eligibility evaluation requires private opt-in (routing.mode=bounded-escalation), explicit public visibility, membership in routing.allowlistedPublicRepos, at least one outbound --text passing privacy checks, a verified clean worktree reset, max 1 escalation per task, and a finite --cost-usd estimate in [0, 0.50].
Pass --tripwires <json-file> to include stop/rollback tripwire checks; routing check explicitly reports tripwiresEvaluated (true when complete escalation-blocking tripwires are evaluated, false when omitted or incomplete).
Tripwire evaluation fails closed on unknown keys, non-numeric or negative counters, missing metric sections (status=unknown, exit 1), and rolling spend without a positive baseline.
`;
