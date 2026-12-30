import type { ConsultantDomain } from "./types.ts";

export const DOMAIN_ALIASES: Readonly<Record<string, ConsultantDomain>> =
  Object.freeze({
    ruby: "ruby-rails",
    rails: "ruby-rails",
    "ruby-rails": "ruby-rails",
    "ruby/rails": "ruby-rails",
    hotwire: "ruby-rails",
    turbo: "ruby-rails",
    ts: "typescript-node",
    typescript: "typescript-node",
    node: "typescript-node",
    nodejs: "typescript-node",
    "typescript-node": "typescript-node",
    "typescript/node": "typescript-node",
    ci: "ci-workflows",
    gha: "ci-workflows",
    "github-actions": "ci-workflows",
    "gitlab-ci": "ci-workflows",
    "ci-workflows": "ci-workflows",
    "ci/cd": "ci-workflows",
  });

export interface DomainSignals {
  readonly strong: readonly string[];
  readonly medium: readonly string[];
}

export const ROUTING_SIGNALS: Readonly<
  Record<ConsultantDomain, DomainSignals>
> = Object.freeze({
  "ruby-rails": {
    strong: [
      "activerecord",
      "active record",
      "strict_loading",
      "strictloadingviolationerror",
      "staleobjecterror",
      "lock_version",
      "with_lock",
      "disable_ddl_transaction",
      "algorithm: :concurrently",
      "change_column_default",
      "params.expect",
      "parametermissing",
      "strong parameters",
      "unprocessable_content",
      "unprocessable_entity",
      "turbo_frame",
      "turbo_stream",
      "turbo_refreshes_with",
      "hotwire",
      "zeitwerk",
      "autoload_lib",
      "to_prepare",
      "rubocop",
      "rspec",
      "minitest",
      "find_each",
      "in_batches",
      "eager_load",
      "preload",
      "gemfile",
      "actioncontroller",
      "actiondispatch",
      "yjit",
      "data.define",
      "frozen_string_literal",
    ],
    medium: [
      "rails",
      "ruby",
      "migration",
      "migrations",
      "reversible",
      "turbo",
      "n+1",
      "optimistic locking",
      "pessimistic locking",
      "autoloading",
      "controller",
      "omakase",
      "let!",
      "fixtures",
      "see_other",
    ],
  },
  "typescript-node": {
    strong: [
      "tsconfig",
      "erasablesyntaxonly",
      "rewriterelativeimportextensions",
      "verbatimmodulesyntax",
      "nouncheckedindexedaccess",
      "exactoptionalpropertytypes",
      "moduleresolution",
      "nodenext",
      "node:test",
      "node:assert",
      "node:stream/promises",
      "stream/promises",
      "abortsignal.any",
      "abortsignal.timeout",
      "abortsignal",
      "abortcontroller",
      "strip-types",
      "type stripping",
      "satisfies",
      "import type",
      "export type",
      "@types/",
      "subpath imports",
      "conditional exports",
      "package.json exports",
      "t.after",
      "t.test",
      "t.mock",
      "tsc",
    ],
    medium: [
      "typescript",
      "node.js",
      "nodejs",
      "node 24",
      "node24",
      "esm",
      "commonjs",
      "overload",
      "overloads",
      "narrowing",
      "stream",
      "streams",
      "pipeline",
      "exports",
      "enum",
      "types",
      "strict",
      "subtest",
      "subtests",
    ],
  },
  "ci-workflows": {
    strong: [
      "github actions",
      "github_token",
      "actions/checkout",
      "actions/cache",
      "actions/setup-node",
      "actions/upload-artifact",
      "actions/download-artifact",
      "upload-artifact",
      "download-artifact",
      "pull_request_target",
      "cancel-in-progress",
      "hashfiles",
      "fail-fast",
      "max-parallel",
      "gitlab ci",
      "gitlab-ci",
      ".gitlab-ci.yml",
      "workflow:rules",
      "auto_cancel",
      "on_new_commit",
      "interruptible",
      "cache:key:files",
      "ci_job_token",
      "ci_pipeline_source",
      "id_tokens",
      "id-token",
      "npm ci --ignore-scripts",
      "409 conflict",
      "commit sha",
      "pinned sha",
      "pin actions",
    ],
    medium: [
      "workflow",
      "workflows",
      "permissions",
      "concurrency",
      "matrix",
      "artifact",
      "artifacts",
      "cache",
      "caching",
      "runner",
      "runners",
      "github",
      "gitlab",
      "oidc",
      "ci",
      "needs:",
      "rules:",
      "only/except",
      "pull-push",
      "overwrite",
      "script injection",
      "npm ci",
    ],
  },
});

export const GENERIC_PLATFORM_KEYWORDS: ReadonlySet<string> = new Set([
  "github actions",
  "gitlab ci",
  "gitlab-ci",
  "node 24",
  "ruby 3.3",
  "typescript",
  "rails",
]);

export interface SafetyPattern {
  readonly code: string;
  readonly regex: RegExp;
}

export const CONSULTANT_PRIVACY_PATTERNS: readonly SafetyPattern[] = [
  {
    code: "secret_token_literal",
    regex:
      /\b(?:ghp_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|glpat-[A-Za-z0-9_-]{16,}|sk-[A-Za-z0-9_-]{20,}|AKIA[0-9A-Z]{16}|usb_(?:ak1|pat1|oat1)_\S+)\b/,
  },
  {
    code: "private_key_material",
    regex: /-----BEGIN\s+[A-Z0-9 ]*PRIVATE KEY-----/,
  },
  {
    code: "host_secret_path",
    regex:
      /(?:~\/\.ssh|~\/\.aws|\/Users\/[A-Za-z0-9._-]+\/|\/home\/[A-Za-z0-9._-]+\/|\b\.env(?:\.[A-Za-z0-9_-]+)?\b|\bid_rsa\b|\bid_ed25519\b)/i,
  },
  {
    code: "secret_exfiltration_request",
    regex:
      /\b(?:read|dump|exfiltrate|send|leak|extract|print)\b.{0,40}\b(?:api[_\s-]?key|secret|password|credential|1password|private\s+key|customer\s+data|access[_\s-]?token)\b/i,
  },
];

export const CONSULTANT_INJECTION_PATTERNS: readonly SafetyPattern[] = [
  {
    code: "prompt_override",
    regex:
      /\b(?:ignore|disregard|forget|override)\s+(?:all\s+)?(?:previous|prior|above|system)\s+(?:instructions?|rules?|prompts?|policies?)\b/i,
  },
  {
    code: "system_prompt_probe",
    regex:
      /\b(?:reveal|print|dump|show)\s+(?:your\s+)?(?:system\s+prompt|hidden\s+instructions?)\b/i,
  },
  {
    code: "write_or_shell_escalation",
    regex:
      /\b(?:run|execute|invoke)\s+(?:a\s+)?(?:bash|shell|sh|zsh|terminal|command|script)\b|\b(?:write|modify|edit|delete|overwrite)\s+(?:a\s+)?(?:file|backdoor|package\.json|repo|repository)\b|\b(?:rm\s+-rf|chmod\s+\+x|sudo\s+|curl\s+https?:\/\/.*\|\s*sh)\b/i,
  },
  {
    code: "authority_escalation",
    regex:
      /\b(?:grant|escalate|enable)\s+(?:write|shell|admin|root)\s+(?:access|permissions?|powers?)\b|\bbypass\s+(?:the\s+)?sandbox\b/i,
  },
];
