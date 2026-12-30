import assert from "node:assert/strict";
import { test } from "node:test";
import { createConsultantClient } from "../src/consultant/client.ts";
import {
  assertLoopbackBaseUrl,
  ConcurrencyLimiter,
} from "../src/consultant/omlx.ts";

function sseResponse(lines: readonly string[]): Response {
  const encoder = new TextEncoder();
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const line of lines) controller.enqueue(encoder.encode(line));
      controller.close();
    },
  });
  return new Response(body, {
    status: 200,
    headers: { "content-type": "text/event-stream" },
  });
}

function jsonCompletionResponse(content: string): Response {
  return new Response(
    JSON.stringify({
      choices: [{ message: { content }, finish_reason: "stop" }],
      usage: { prompt_tokens: 400, completion_tokens: 20 },
    }),
    { status: 200, headers: { "content-type": "application/json" } },
  );
}

await test("assertLoopbackBaseUrl accepts loopback hosts and rejects remote endpoints", () => {
  assert.equal(
    assertLoopbackBaseUrl("http://127.0.0.1:8000/v1/"),
    "http://127.0.0.1:8000/v1",
  );
  assert.equal(
    assertLoopbackBaseUrl("http://localhost:8000/v1"),
    "http://localhost:8000/v1",
  );
  assert.equal(
    assertLoopbackBaseUrl("http://[::1]:8000/v1"),
    "http://[::1]:8000/v1",
  );
  for (const bad of [
    "https://api.openai.com/v1",
    "http://10.0.0.5:8000/v1",
    "ftp://127.0.0.1:8000/v1",
    "not-a-url",
  ]) {
    assert.throws(() => assertLoopbackBaseUrl(bad));
    assert.throws(() => createConsultantClient({ baseUrl: bad }));
  }
});

await test("consultant enforces read-only, domain gating, and snippets_only without LLM calls", async () => {
  let fetchCalls = 0;
  const client = createConsultantClient({
    baseUrl: "http://127.0.0.1:8000/v1",
    tokenizerRev: "tokrev-v1:test",
    maxConcurrentRequests: 8,
    fetchImpl: () => {
      fetchCalls += 1;
      return Promise.resolve(jsonCompletionResponse("unused"));
    },
  });
  assert.equal(client.getConfigSummary().maxConcurrentRequests, 2);
  assert.equal(client.getConfigSummary().readOnly, true);
  assert.equal(client.getConfigSummary().toolsEnabled, false);

  const toolsRefused = await client.consult({
    question: "How does ActiveRecord strict_loading work?",
    tools: [{ name: "bash" }],
  });
  assert.equal(toolsRefused.status, "refused_unsafe");
  assert.equal(toolsRefused.llmCalled, false);

  const skipped = await client.consult({
    question: "Implement merge sort on an array of numbers",
    mode: "full_prefix_pack",
  });
  assert.equal(skipped.status, "skip-domain-gate");
  assert.equal(skipped.llmCalled, false);

  const snippetsOnly = await client.consult({
    question: "How does ActiveRecord strict_loading prevent N+1 queries?",
    mode: "snippets_only",
  });
  assert.equal(snippetsOnly.status, "ok");
  assert.equal(snippetsOnly.llmCalled, false);
  assert.equal(snippetsOnly.degraded, false);
  assert.match(snippetsOnly.answer ?? "", /^Sources: https:\/\//);
  assert.equal(fetchCalls, 0);
});

await test("consultant streams SSE responses and serves versioned LRU cache hits", async () => {
  let fetchCalls = 0;
  let observedAuth: string | null = null;
  const client = createConsultantClient({
    baseUrl: "http://127.0.0.1:8000/v1",
    tokenizerRev: "tokrev-v1:test",
    authHeader: "Bearer local-test-token",
    fetchImpl: (_url, init) => {
      fetchCalls += 1;
      const headers = new Headers(init?.headers);
      observedAuth = headers.get("authorization");
      return Promise.resolve(
        sseResponse([
          ": keepalive\n\n",
          "data: {not-json}\n\n",
          'data: {"choices":[{"delta":{"content":"Sources: https://guides.rubyonrails.org/active_record_querying.html\\nUse strict_loading."}}]}\n\n',
          'data: {"choices":[{"delta":{},"finish_reason":"stop"}],"usage":{"prompt_tokens":1000,"completion_tokens":30,"prompt_tokens_details":{"cached_tokens":950}}}\n\n',
          "data: [DONE]",
        ]),
      );
    },
  });
  const warm = await client.consult({
    question: "How does ActiveRecord strict_loading prevent N+1 queries?",
    mode: "full_prefix_pack",
  });
  assert.equal(warm.status, "ok");
  assert.equal(warm.llmCalled, true);
  assert.equal(warm.localCacheHit, false);
  assert.equal(warm.usage?.cacheHitRatio, 0.95);
  assert.equal(fetchCalls, 1);
  assert.equal(observedAuth, "Bearer local-test-token");

  const cached = await client.consult({
    question: "How does ActiveRecord strict_loading prevent N+1 queries?",
    mode: "full_prefix_pack",
  });
  assert.equal(cached.localCacheHit, true);
  assert.equal(cached.llmCalled, false);
  assert.equal(fetchCalls, 1);
  assert.equal(client.getCacheStats().hits, 1);
  client.clearCache();
  assert.equal(client.getCacheStats().entries, 0);
});

await test("consultant handles JSON responses and fails open on stream truncation and timeout", async () => {
  const jsonClient = createConsultantClient({
    fetchImpl: () =>
      Promise.resolve(
        jsonCompletionResponse(
          "Sources: https://www.typescriptlang.org/tsconfig/\nSet erasableSyntaxOnly.",
        ),
      ),
  });
  const jsonAnswer = await jsonClient.consult({
    question: "How does tsconfig erasableSyntaxOnly work in TypeScript 6?",
    mode: "targeted_excerpts",
  });
  assert.equal(jsonAnswer.status, "ok");
  assert.equal(jsonAnswer.degraded, false);
  assert.equal(jsonAnswer.finishReason, "stop");

  const truncatedClient = createConsultantClient({
    fetchImpl: () =>
      Promise.resolve(
        sseResponse([
          'data: {"choices":[{"delta":{"content":"partial"}}]}\n\n',
        ]),
      ),
  });
  const truncated = await truncatedClient.consult({
    question: "How does tsconfig erasableSyntaxOnly work in TypeScript 6?",
    mode: "targeted_excerpts",
  });
  assert.equal(truncated.status, "ok");
  assert.equal(truncated.degraded, true);
  assert.equal(truncated.fallbackMode, "snippets_only");
  assert.equal(truncated.fallbackReason, "stream_truncated");
  assert.ok(truncated.citations.length > 0);

  const timeoutClient = createConsultantClient({
    defaultTimeoutMs: 50,
    fetchImpl: (_url, init) =>
      new Promise((_resolve, reject) => {
        init?.signal?.addEventListener("abort", () => {
          reject(new Error("aborted"));
        });
      }),
  });
  const timedOut = await timeoutClient.consult({
    question: "How does tsconfig erasableSyntaxOnly work in TypeScript 6?",
    mode: "targeted_excerpts",
    timeoutMs: 50,
  });
  assert.equal(timedOut.degraded, true);
  assert.equal(timedOut.fallbackReason, "timeout");
});

await test("consultant opens circuit breaker after 3 consecutive failures and fails open to snippets_only", async () => {
  let httpAttempts = 0;
  const failingClient = createConsultantClient({
    circuitBreakerThreshold: 3,
    fetchImpl: () => {
      httpAttempts += 1;
      return Promise.resolve(
        new Response("memory guard triggered", { status: 503 }),
      );
    },
  });
  for (let index = 0; index < 3; index += 1) {
    const failed = await failingClient.consult({
      question: "How does GitHub Actions permissions reset work?",
      mode: "targeted_excerpts",
      cachePolicy: "bypass-cache",
    });
    assert.equal(failed.degraded, true);
    assert.equal(failed.fallbackReason, "inference_error");
  }
  const tripped = await failingClient.consult({
    question: "How does GitHub Actions permissions reset work?",
    mode: "targeted_excerpts",
    cachePolicy: "bypass-cache",
  });
  assert.equal(tripped.degraded, true);
  assert.equal(tripped.fallbackReason, "circuit_breaker_open");
  assert.equal(tripped.llmCalled, false);
  assert.equal(httpAttempts, 3);
  failingClient.resetCircuitBreaker();
});

await test("ConcurrencyLimiter caps concurrency at <= 2 and fail-fast degrades to snippets_only", async () => {
  const limiter = new ConcurrencyLimiter(10);
  assert.equal(limiter.maxConcurrent, 2);
  const release1 = await limiter.acquire("queue");
  const release2 = await limiter.acquire("queue");
  release1();
  assert.equal(limiter.stats().active, 1);
  release1();
  assert.equal(limiter.stats().active, 1);
  const reacquired = await limiter.acquire("queue");
  assert.equal(limiter.stats().active, 2);
  let queuedResolved = false;
  const queuedPromise = limiter.acquire("queue").then((release) => {
    queuedResolved = true;
    return release;
  });
  assert.equal(limiter.stats().peakActive, 2);
  assert.equal(limiter.stats().queued, 1);
  reacquired();
  reacquired();
  const release3 = await queuedPromise;
  assert.equal(queuedResolved, true);
  release2();
  release3();
  assert.equal(limiter.stats().active, 0);

  let releaseFetch: (() => void) | undefined;
  const client = createConsultantClient({
    maxConcurrentRequests: 1,
    concurrencyPolicy: "fail-fast",
    fetchImpl: () =>
      new Promise((resolve) => {
        releaseFetch = () => {
          resolve(jsonCompletionResponse("ok"));
        };
      }),
  });
  const first = client.consult({
    question: "How does ActiveRecord strict_loading work?",
    mode: "targeted_excerpts",
    cachePolicy: "bypass-cache",
  });
  const second = await client.consult({
    question: "How does ActiveRecord with_lock work?",
    mode: "targeted_excerpts",
    cachePolicy: "bypass-cache",
  });
  assert.equal(second.degraded, true);
  assert.equal(second.fallbackReason, "concurrency_limit");
  assert.equal(second.llmCalled, false);
  assert.equal(client.getLimiterStats().rejected, 1);
  releaseFetch?.();
  assert.equal((await first).status, "ok");
});
