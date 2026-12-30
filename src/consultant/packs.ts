import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { record } from "../protocol.ts";
import { canonicalizeConsultantJson } from "./prompts.ts";
import {
  SUPPORTED_CONSULTANT_DOMAINS,
  type CacheKeyTuple,
  type ConsultantCacheKey,
  type ConsultantCodeSnippet,
  type ConsultantDomain,
  type ConsultantManifest,
  type ConsultantManifestEntry,
  type ConsultantPack,
  type ConsultantPackEntry,
} from "./types.ts";

export function sha256Hex(text: string): string {
  return createHash("sha256").update(text, "utf8").digest("hex");
}

export function computeEntryContentSha256(entry: ConsultantPackEntry): string {
  const canonicalPayload = {
    code_snippets: entry.code_snippets,
    do_not_assume: entry.do_not_assume,
    guidance: entry.guidance,
    id: entry.id,
    keywords: entry.keywords,
    retrieved_date: entry.retrieved_date,
    source_url: entry.source_url,
    stability: entry.stability,
    topic: entry.topic,
    uncertainty_notes: entry.uncertainty_notes,
    version: entry.version,
  };
  return sha256Hex(canonicalizeConsultantJson(canonicalPayload));
}

export function computePackSha256(pack: ConsultantPack): string {
  const canonicalPayload = {
    domain: pack.domain,
    entries: pack.entries,
    pack_id: pack.pack_id,
    retrieved_date: pack.retrieved_date,
    schema_version: pack.schema_version,
    scope: pack.scope,
    source_policy: pack.source_policy,
    title: pack.title,
    version: pack.version,
  };
  return sha256Hex(canonicalizeConsultantJson(canonicalPayload));
}

export function computeConsultantCacheKey(
  tuple: CacheKeyTuple,
): ConsultantCacheKey {
  const canonical = {
    model_id: tuple.modelId,
    pack_id: tuple.packId,
    pack_sha256: tuple.packSha256,
    tokenizer_rev: tuple.tokenizerRev,
  };
  return {
    tuple,
    key: `consultant-v1:${sha256Hex(canonicalizeConsultantJson(canonical))}`,
  };
}

export function defaultConsultantPacksDirectory(): string {
  return fileURLToPath(
    new URL("consultant-packs", import.meta.resolve("#package")),
  );
}

function isDomain(value: unknown): value is ConsultantDomain {
  return (
    typeof value === "string" &&
    SUPPORTED_CONSULTANT_DOMAINS.some((domain) => domain === value)
  );
}

function stringList(value: unknown, field: string): readonly string[] {
  if (!Array.isArray(value) || !value.every((item) => typeof item === "string"))
    throw new Error(`invalid-consultant-pack: ${field}`);
  return value;
}

function requiredString(
  fields: Readonly<Record<string, unknown>>,
  name: string,
): string {
  const value = fields[name];
  if (typeof value !== "string" || value.length === 0)
    throw new Error(`invalid-consultant-pack: ${name}`);
  return value;
}

function requiredInteger(
  fields: Readonly<Record<string, unknown>>,
  name: string,
): number {
  const value = fields[name];
  if (typeof value !== "number" || !Number.isInteger(value) || value < 0)
    throw new Error(`invalid-consultant-pack: ${name}`);
  return value;
}

function parseCodeSnippets(value: unknown): readonly ConsultantCodeSnippet[] {
  if (!Array.isArray(value))
    throw new Error("invalid-consultant-pack: code_snippets");
  return value.map((item) => {
    const fields = record(item);
    if (fields === undefined)
      throw new Error("invalid-consultant-pack: code_snippet");
    return {
      language: requiredString(fields, "language"),
      label: requiredString(fields, "label"),
      code: requiredString(fields, "code"),
    };
  });
}

function parsePackEntry(value: unknown): ConsultantPackEntry {
  const fields = record(value);
  if (fields === undefined) throw new Error("invalid-consultant-pack: entry");
  const entry: ConsultantPackEntry = {
    id: requiredString(fields, "id"),
    topic: requiredString(fields, "topic"),
    version: requiredString(fields, "version"),
    retrieved_date: requiredString(fields, "retrieved_date"),
    source_url: requiredString(fields, "source_url"),
    stability: requiredString(fields, "stability"),
    keywords: stringList(fields["keywords"], "keywords"),
    guidance: stringList(fields["guidance"], "guidance"),
    code_snippets: parseCodeSnippets(fields["code_snippets"]),
    uncertainty_notes: stringList(
      fields["uncertainty_notes"],
      "uncertainty_notes",
    ),
    do_not_assume: stringList(fields["do_not_assume"], "do_not_assume"),
    content_sha256: requiredString(fields, "content_sha256"),
  };
  if (computeEntryContentSha256(entry) !== entry.content_sha256)
    throw new Error(`consultant-pack-entry-digest-mismatch: ${entry.id}`);
  return entry;
}

function parsePack(value: unknown): ConsultantPack {
  const fields = record(value);
  if (fields === undefined) throw new Error("invalid-consultant-pack: root");
  const domain = fields["domain"];
  if (!isDomain(domain)) throw new Error("invalid-consultant-pack: domain");
  const rawEntries = fields["entries"];
  if (!Array.isArray(rawEntries))
    throw new Error("invalid-consultant-pack: entries");
  const entries = rawEntries.map((entry) => parsePackEntry(entry));
  const seenIds = new Set<string>();
  for (const entry of entries) {
    if (seenIds.has(entry.id))
      throw new Error(`duplicate-consultant-pack-entry: ${entry.id}`);
    seenIds.add(entry.id);
  }
  const pack: ConsultantPack = {
    schema_version: requiredString(fields, "schema_version"),
    pack_id: requiredString(fields, "pack_id"),
    domain,
    version: requiredString(fields, "version"),
    title: requiredString(fields, "title"),
    scope: requiredString(fields, "scope"),
    retrieved_date: requiredString(fields, "retrieved_date"),
    source_policy: requiredString(fields, "source_policy"),
    pack_sha256: requiredString(fields, "pack_sha256"),
    entries,
  };
  if (computePackSha256(pack) !== pack.pack_sha256)
    throw new Error(`consultant-pack-digest-mismatch: ${pack.pack_id}`);
  return pack;
}

function parseManifestEntry(value: unknown): ConsultantManifestEntry {
  const fields = record(value);
  if (fields === undefined)
    throw new Error("invalid-consultant-manifest: entry");
  const domain = fields["domain"];
  if (!isDomain(domain)) throw new Error("invalid-consultant-manifest: domain");
  return {
    pack_id: requiredString(fields, "pack_id"),
    domain,
    version: requiredString(fields, "version"),
    path: requiredString(fields, "path"),
    title: requiredString(fields, "title"),
    entry_count: requiredInteger(fields, "entry_count"),
    retrieved_date: requiredString(fields, "retrieved_date"),
    source_policy: requiredString(fields, "source_policy"),
    pack_sha256: requiredString(fields, "pack_sha256"),
    bytes: requiredInteger(fields, "bytes"),
  };
}

export function loadConsultantManifest(
  packsDirectory = defaultConsultantPacksDirectory(),
): ConsultantManifest {
  const raw: unknown = JSON.parse(
    readFileSync(join(packsDirectory, "manifest.json"), "utf8"),
  );
  const fields = record(raw);
  if (fields === undefined)
    throw new Error("invalid-consultant-manifest: root");
  const packs = fields["packs"];
  if (!Array.isArray(packs))
    throw new Error("invalid-consultant-manifest: packs");
  const hashAlgorithm = requiredString(fields, "hash_algorithm");
  if (hashAlgorithm !== "sha256")
    throw new Error("invalid-consultant-manifest: hash_algorithm");
  return {
    manifest_version: requiredString(fields, "manifest_version"),
    generated_date: requiredString(fields, "generated_date"),
    hash_algorithm: hashAlgorithm,
    canonicalization: requiredString(fields, "canonicalization"),
    cache_key_tuple: stringList(fields["cache_key_tuple"], "cache_key_tuple"),
    source_policy: requiredString(fields, "source_policy"),
    packs: packs.map((entry) => parseManifestEntry(entry)),
  };
}

function verifyManifestMatch(
  item: ConsultantManifestEntry,
  pack: ConsultantPack,
): void {
  const checks: readonly [string, string | number, string | number][] = [
    ["digest", pack.pack_sha256, item.pack_sha256],
    ["pack-id", pack.pack_id, item.pack_id],
    ["domain", pack.domain, item.domain],
    ["entry-count", pack.entries.length, item.entry_count],
    ["version", pack.version, item.version],
    ["title", pack.title, item.title],
    ["retrieved-date", pack.retrieved_date, item.retrieved_date],
    ["source-policy", pack.source_policy, item.source_policy],
  ];
  for (const [label, actual, expected] of checks) {
    if (actual !== expected)
      throw new Error(`consultant-manifest-${label}-mismatch: ${item.pack_id}`);
  }
}

export function loadConsultantPacks(
  packsDirectory = defaultConsultantPacksDirectory(),
): ReadonlyMap<ConsultantDomain, ConsultantPack> {
  const manifest = loadConsultantManifest(packsDirectory);
  const map = new Map<ConsultantDomain, ConsultantPack>();
  for (const item of manifest.packs) {
    if (map.has(item.domain))
      throw new Error(`duplicate-consultant-manifest-domain: ${item.domain}`);
    const rawBytes = readFileSync(join(packsDirectory, item.path));
    if (rawBytes.byteLength !== item.bytes)
      throw new Error(`consultant-manifest-bytes-mismatch: ${item.pack_id}`);
    const raw: unknown = JSON.parse(rawBytes.toString("utf8"));
    const pack = parsePack(raw);
    verifyManifestMatch(item, pack);
    map.set(pack.domain, pack);
  }
  for (const domain of SUPPORTED_CONSULTANT_DOMAINS) {
    if (!map.has(domain))
      throw new Error(`missing-consultant-pack-domain: ${domain}`);
  }
  return map;
}
