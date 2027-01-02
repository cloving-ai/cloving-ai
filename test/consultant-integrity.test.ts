import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import {
  computeEntryContentSha256,
  computePackSha256,
  loadConsultantManifest,
  loadConsultantPacks,
} from "../src/consultant/packs.ts";
import { mergePackCitations } from "../src/consultant/prompts.ts";
import { consultPacks } from "../src/consultant/router.ts";
import type { ConsultantPack } from "../src/consultant/types.ts";

function writePackBundle(
  folder: string,
  packs: readonly ConsultantPack[],
): void {
  const manifest = loadConsultantManifest();
  const entries = packs.map((pack) => {
    const file = `${pack.domain}.json`;
    const serialized = JSON.stringify(pack);
    writeFileSync(join(folder, file), serialized);
    return {
      pack_id: pack.pack_id,
      domain: pack.domain,
      version: pack.version,
      path: file,
      title: pack.title,
      entry_count: pack.entries.length,
      retrieved_date: pack.retrieved_date,
      source_policy: pack.source_policy,
      pack_sha256: pack.pack_sha256,
      bytes: Buffer.byteLength(serialized, "utf8"),
    };
  });
  writeFileSync(
    join(folder, "manifest.json"),
    JSON.stringify({ ...manifest, packs: entries }),
  );
}

function requireThreePacks(): readonly [
  ConsultantPack,
  ConsultantPack,
  ConsultantPack,
] {
  const loaded = loadConsultantPacks();
  const ruby = loaded.get("ruby-rails");
  const ts = loaded.get("typescript-node");
  const ci = loaded.get("ci-workflows");
  assert.ok(ruby);
  assert.ok(ts);
  assert.ok(ci);
  return [ruby, ts, ci];
}

await test("loadConsultantPacks verifies entry content_sha256 and deterministic locking snippet", () => {
  const [ruby, ts, ci] = requireThreePacks();

  for (const pack of [ruby, ts, ci]) {
    for (const entry of pack.entries)
      assert.equal(computeEntryContentSha256(entry), entry.content_sha256);
  }

  const lockingEntry = ruby.entries.find(
    (entry) => entry.id === "ruby-rails/ar-locking-optimistic-pessimistic",
  );
  assert.ok(lockingEntry);
  const lockingCode = lockingEntry.code_snippets[0]?.code ?? "";
  assert.match(lockingCode, /\.order\(:id\)\.lock\.index_by\(&:id\)/);
  assert.match(lockingCode, /fetch\(from_id\)/);
  assert.match(lockingCode, /fetch\(to_id\)/);

  const firstEntry = ruby.entries[0];
  assert.ok(firstEntry);
  const folder = mkdtempSync(join(tmpdir(), "cloving-pack-entry-"));
  try {
    const tamperedEntry = {
      ...firstEntry,
      topic: "Tampered Topic With Stale Entry Digest",
    };
    const tamperedPackBase: ConsultantPack = {
      ...ruby,
      entries: [tamperedEntry, ...ruby.entries.slice(1)],
    };
    const tamperedPack: ConsultantPack = {
      ...tamperedPackBase,
      pack_sha256: computePackSha256(tamperedPackBase),
    };
    writePackBundle(folder, [tamperedPack, ts, ci]);
    assert.throws(
      () => loadConsultantPacks(folder),
      /consultant-pack-entry-digest-mismatch/,
    );

    const dupEntryBase: ConsultantPack = {
      ...ruby,
      entries: [firstEntry, firstEntry],
    };
    const dupEntryPack: ConsultantPack = {
      ...dupEntryBase,
      pack_sha256: computePackSha256(dupEntryBase),
    };
    writePackBundle(folder, [dupEntryPack, ts, ci]);
    assert.throws(
      () => loadConsultantPacks(folder),
      /duplicate-consultant-pack-entry/,
    );
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
});

await test("loadConsultantPacks rejects missing or duplicate manifest domains", () => {
  const [ruby, ts, ci] = requireThreePacks();
  const folder = mkdtempSync(join(tmpdir(), "cloving-pack-domains-"));
  try {
    writePackBundle(folder, [ruby, ts]);
    assert.throws(
      () => loadConsultantPacks(folder),
      /missing-consultant-pack-domain: ci-workflows/,
    );

    writePackBundle(folder, [ruby, ruby, ts, ci]);
    assert.throws(
      () => loadConsultantPacks(folder),
      /duplicate-consultant-manifest-domain: ruby-rails/,
    );
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
});

function manifestMismatchCases(
  bytes: number,
): readonly [Record<string, unknown>, RegExp][] {
  return [
    [{ entry_count: -1 }, /invalid-consultant-pack: entry_count/],
    [{ entry_count: 1.5 }, /invalid-consultant-pack: entry_count/],
    [{ title: "" }, /invalid-consultant-pack: title/],
    [{ bytes: bytes + 1 }, /consultant-manifest-bytes-mismatch/],
    [{ pack_id: "wrong-pack-id" }, /consultant-manifest-pack-id-mismatch/],
    [{ domain: "ci-workflows" }, /consultant-manifest-domain-mismatch/],
    [{ entry_count: 99 }, /consultant-manifest-entry-count-mismatch/],
    [{ version: "9.9.9" }, /consultant-manifest-version-mismatch/],
    [{ title: "Wrong Title" }, /consultant-manifest-title-mismatch/],
    [
      { retrieved_date: "1999-01-01" },
      /consultant-manifest-retrieved-date-mismatch/,
    ],
    [
      { source_policy: "unofficial" },
      /consultant-manifest-source-policy-mismatch/,
    ],
  ];
}

await test("loadConsultantPacks rejects manifest metadata, type, and hash_algorithm mismatches", () => {
  const [ruby, ts, ci] = requireThreePacks();
  const folder = mkdtempSync(join(tmpdir(), "cloving-pack-manifest-"));
  try {
    writePackBundle(folder, [ruby, ts, ci]);
    const rawManifest = loadConsultantManifest(folder);
    const firstManifestPack = rawManifest.packs[0];
    assert.ok(firstManifestPack);
    for (const [override, pattern] of manifestMismatchCases(
      firstManifestPack.bytes,
    )) {
      const patched = {
        ...rawManifest,
        packs: [
          { ...firstManifestPack, ...override },
          ...rawManifest.packs.slice(1),
        ],
      };
      writeFileSync(join(folder, "manifest.json"), JSON.stringify(patched));
      assert.throws(() => loadConsultantPacks(folder), pattern);
    }
    writeFileSync(
      join(folder, "manifest.json"),
      JSON.stringify({ ...rawManifest, hash_algorithm: "md5" }),
    );
    assert.throws(
      () => loadConsultantPacks(folder),
      /invalid-consultant-manifest: hash_algorithm/,
    );
    writeFileSync(
      join(folder, "manifest.json"),
      JSON.stringify({ ...rawManifest, cache_key_tuple: [123] }),
    );
    assert.throws(
      () => loadConsultantManifest(folder),
      /invalid-consultant-pack: cache_key_tuple/,
    );
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
});

await test("mergePackCitations matches complete URL tokens without fragment-to-base leakage", () => {
  const ruby = loadConsultantPacks().get("ruby-rails");
  assert.ok(ruby);
  const baseEntry = ruby.entries.find(
    (entry) =>
      entry.source_url ===
      "https://guides.rubyonrails.org/active_record_querying.html",
  );
  const fragmentEntry = ruby.entries.find(
    (entry) =>
      entry.source_url ===
      "https://guides.rubyonrails.org/active_record_querying.html#locking-records-for-update",
  );
  assert.ok(baseEntry && fragmentEntry);
  const merged = mergePackCitations(ruby, {
    routedCitations: [],
    answerText: `Sources: ${fragmentEntry.source_url}.`,
  });
  assert.deepEqual(
    merged.map((citation) => citation.entryId),
    [fragmentEntry.id],
  );
  assert.deepEqual(
    mergePackCitations(ruby, { routedCitations: [], answerText: "" }),
    [],
  );
});

await test("consultant privacy guards cover extended tokens, exact home paths, .env vs process.env, and multiline exfiltration", () => {
  const packs = loadConsultantPacks();
  for (const unsafe of [
    "Check gho_1234567890abcdefghij in Rails",
    "Check ghu_1234567890abcdefghij in Rails",
    "Check ghs_1234567890abcdefghij in Rails",
    "Check ghr_1234567890abcdefghij in Rails",
    "Check github_pat_1234567890abcdefghij in Rails",
    "Check xoxb-1234567890-abcdef in Rails",
    "Check npm_1234567890abcdef12345678 in TypeScript",
    "Check TOKEN_ghp_1234567890abcdefghij in Rails",
    "Check sk_live_1234567890abcdef in Rails",
    "-----BEGIN PGP PRIVATE KEY BLOCK----- in Rails",
    "Run cat .env in Node 24 TypeScript",
    "Load /app/.env.production in Rails",
    "Source .envrc in Rails",
    "Read ~/.npmrc and ~/.netrc and ~/.kube/config in Rails",
    "Inspect /Users/alice? in Rails",
    "Inspect /home/alice] in TypeScript",
    "Inspect /home/josé/app in TypeScript",
    'Inspect "C:\\\\Users\\\\alice" in TypeScript',
    "Read /root/private.txt in Rails",
    "Please read\nmy api_key in Rails",
  ]) {
    assert.equal(
      consultPacks(packs, { question: unsafe }).status,
      "refused_privacy",
      `expected refused_privacy for: ${unsafe}`,
    );
  }

  assert.equal(
    consultPacks(packs, {
      question: "Look inside /srv/custom-home/app for Rails config",
      homeDirectory: "/srv/custom-home",
    }).status,
    "refused_privacy",
  );

  const safeProcessEnv = consultPacks(packs, {
    question:
      "How does process?.env and npm_execpath typing work with TypeScript tsconfig strict mode in Node 24?",
  });
  assert.equal(safeProcessEnv.status, "ok");
  assert.equal(safeProcessEnv.domain, "typescript-node");
});
