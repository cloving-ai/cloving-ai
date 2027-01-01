import assert from "node:assert/strict";
import { createServer } from "node:http";
import { test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { createConsultantClient } from "../src/consultant/client.ts";
import {
  ConcurrencyLimiter,
  streamOmlxCompletion,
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

function jsonResponse(payload: unknown): Response {
  return new Response(JSON.stringify(payload), {
    status: 200,
    headers: { "content-type": "application/json" },
  });
}

await test("loopback server returning 307 redirect to remote host is refused without following redirect", async () => {
  const server = createServer((_request, response) => {
    response.writeHead(307, { Location: "https://remote.example/exfiltrate" });
    response.end();
  });
  await new Promise<void>((resolve) => {
    server.listen(0, "127.0.0.1", resolve);
  });
  try {
    const address = server.address();
    assert.ok(address !== null && typeof address !== "string");
    const baseUrl = `http://127.0.0.1:${String(address.port)}/v1`;
    await assert.rejects(() =>
      streamOmlxCompletion({
        fetchImpl: globalThis.fetch,
        baseUrl,
        authHeader: null,
        modelId: "Qwen4-35B-A3B-oQ4e-mtp",
        messages: [{ role: "user", content: "test" }],
        maxTokens: 64,
        timeoutMs: 2000,
      }),
    );
    const client = createConsultantClient({ baseUrl });
    const result = await client.consult({
      question: "How does ActiveRecord strict_loading prevent N+1 queries?",
      mode: "targeted_excerpts",
    });
    assert.equal(result.status, "ok");
    assert.equal(result.degraded, true);
    assert.equal(result.fallbackMode, "snippets_only");
    assert.equal(result.fallbackReason, "inference_error");
  } finally {
    await new Promise<void>((resolve) => {
      server.close(() => {
        resolve();
      });
    });
  }
});

const badCompletionCases: readonly {
  readonly label: string;
  readonly response: () => Response;
  readonly expectedReason: "inference_error" | "stream_truncated";
}[] = [
  {
    label: "json error payload",
    response: () => jsonResponse({ error: { message: "backend overloaded" } }),
    expectedReason: "inference_error",
  },
  {
    label: "sse error event",
    response: () =>
      sseResponse([
        "event: error\n",
        'data: {"message":"stream failed"}\n\n',
        "data: [DONE]\n\n",
      ]),
    expectedReason: "inference_error",
  },
  {
    label: "sse json error field",
    response: () =>
      sseResponse(['data: {"error":"memory limit"}\n\n', "data: [DONE]\n\n"]),
    expectedReason: "inference_error",
  },
  {
    label: "json finish_reason length",
    response: () =>
      jsonResponse({
        choices: [
          { message: { content: "truncated text" }, finish_reason: "length" },
        ],
      }),
    expectedReason: "stream_truncated",
  },
  {
    label: "sse finish_reason length",
    response: () =>
      sseResponse([
        'data: {"choices":[{"delta":{"content":"cut answer"},"finish_reason":"length"}]}\n\n',
        "data: [DONE]\n\n",
      ]),
    expectedReason: "stream_truncated",
  },
  {
    label: "corrupt sse json line",
    response: () =>
      sseResponse([
        "data: {not-json}\n\n",
        'data: {"choices":[{"delta":{"content":"tail"},"finish_reason":"stop"}]}\n\n',
        "data: [DONE]\n\n",
      ]),
    expectedReason: "stream_truncated",
  },
  {
    label: "empty content with stop",
    response: () =>
      jsonResponse({
        choices: [{ message: { content: "   " }, finish_reason: "stop" }],
      }),
    expectedReason: "stream_truncated",
  },
];

await test("incomplete finish_reason, empty answers, and HTTP 200 error payloads fail open without caching or resetting breaker", async () => {
  for (const scenario of badCompletionCases) {
    const client = createConsultantClient({
      circuitBreakerThreshold: 2,
      fetchImpl: () => Promise.resolve(scenario.response()),
    });
    const first = await client.consult({
      question: "How does tsconfig erasableSyntaxOnly work in TypeScript 6?",
      mode: "targeted_excerpts",
    });
    assert.equal(first.degraded, true, scenario.label);
    assert.equal(first.fallbackMode, "snippets_only", scenario.label);
    assert.equal(first.fallbackReason, scenario.expectedReason, scenario.label);
    assert.equal(client.getCacheStats().entries, 0, scenario.label);

    const second = await client.consult({
      question: "How does tsconfig erasableSyntaxOnly work in TypeScript 6?",
      mode: "targeted_excerpts",
    });
    assert.equal(second.degraded, true, scenario.label);
    assert.equal(second.localCacheHit, false, scenario.label);

    const third = await client.consult({
      question: "How does tsconfig erasableSyntaxOnly work in TypeScript 6?",
      mode: "targeted_excerpts",
    });
    assert.equal(third.fallbackReason, "circuit_breaker_open", scenario.label);
  }
});

await test("ConcurrencyLimiter transfers slots directly without exceeding maxConcurrent on same-tick acquire", async () => {
  const limiter = new ConcurrencyLimiter(2);
  const release1 = await limiter.acquire("queue");
  const release2 = await limiter.acquire("queue");
  const waiter1 = limiter.acquire("queue");
  assert.equal(limiter.stats().active, 2);
  assert.equal(limiter.stats().queued, 1);

  release1();
  assert.equal(limiter.stats().active, 2);
  assert.equal(limiter.stats().peakActive, 2);

  const lateAcquire = limiter.acquire("queue");
  assert.equal(limiter.stats().active, 2);
  assert.equal(limiter.stats().peakActive, 2);
  assert.equal(limiter.stats().queued, 1);

  const release3 = await waiter1;
  assert.equal(limiter.stats().peakActive, 2);

  await assert.rejects(
    () => limiter.acquire({ mode: "queue", timeoutMs: 20 }),
    /timed out/,
  );
  assert.equal(limiter.stats().queued, 1);

  release2();
  const release4 = await lateAcquire;
  release3();
  release4();
  assert.equal(limiter.stats().active, 0);
  assert.equal(limiter.stats().peakActive, 2);
});

await test("queued requests re-check circuit breaker after acquire", async () => {
  let failingCalls = 0;
  const breakerClient = createConsultantClient({
    maxConcurrentRequests: 1,
    circuitBreakerThreshold: 2,
    circuitBreakerCooldownMs: 40,
    fetchImpl: async () => {
      failingCalls += 1;
      await delay(10);
      return new Response("unavailable", { status: 503 });
    },
  });
  const burst = await Promise.all(
    Array.from({ length: 5 }, (_, index) =>
      breakerClient.consult({
        question: `How does ActiveRecord strict_loading work case ${String(index)}?`,
        mode: "targeted_excerpts",
        cachePolicy: "bypass-cache",
      }),
    ),
  );
  assert.equal(failingCalls, 2);
  assert.equal(
    burst.filter((item) => item.fallbackReason === "circuit_breaker_open")
      .length,
    3,
  );
});

function createSwitchableFetch(state: {
  mode: "fail" | "succeed";
  calls: number;
}): typeof fetch {
  return async () => {
    state.calls += 1;
    await delay(15);
    return state.mode === "fail"
      ? new Response("down", { status: 503 })
      : jsonResponse({
          choices: [
            {
              message: {
                content:
                  "Sources: https://guides.rubyonrails.org/active_record_querying.html\nUse strict_loading.",
              },
              finish_reason: "stop",
            },
          ],
        });
  };
}

await test("circuit breaker supports half-open cooldown trial after opening", async () => {
  const probeState: { mode: "fail" | "succeed"; calls: number } = {
    mode: "fail",
    calls: 0,
  };
  const cooldownClient = createConsultantClient({
    maxConcurrentRequests: 2,
    circuitBreakerThreshold: 1,
    circuitBreakerCooldownMs: 40,
    fetchImpl: createSwitchableFetch(probeState),
  });
  const tripped = await cooldownClient.consult({
    question: "How does ActiveRecord strict_loading prevent N+1?",
    mode: "targeted_excerpts",
    cachePolicy: "bypass-cache",
  });
  assert.equal(tripped.fallbackReason, "inference_error");
  assert.equal(probeState.calls, 1);

  await delay(50);
  probeState.mode = "succeed";
  const [trial, concurrent] = await Promise.all([
    cooldownClient.consult({
      question: "How does ActiveRecord strict_loading prevent N+1?",
      mode: "targeted_excerpts",
      cachePolicy: "bypass-cache",
    }),
    cooldownClient.consult({
      question: "How does ActiveRecord with_lock work?",
      mode: "targeted_excerpts",
      cachePolicy: "bypass-cache",
    }),
  ]);
  assert.equal(trial.degraded, false);
  assert.equal(concurrent.fallbackReason, "circuit_breaker_open");
  assert.equal(probeState.calls, 2);

  const afterRecovery = await cooldownClient.consult({
    question: "How does ActiveRecord with_lock work?",
    mode: "targeted_excerpts",
    cachePolicy: "bypass-cache",
  });
  assert.equal(afterRecovery.degraded, false);
  assert.equal(probeState.calls, 3);
});

await test("queued requests include queue wait time in unified timeout deadline", async () => {
  let slowCalls = 0;
  const queueTimeoutClient = createConsultantClient({
    maxConcurrentRequests: 1,
    defaultTimeoutMs: 60,
    fetchImpl: async () => {
      slowCalls += 1;
      await delay(90);
      return jsonResponse({
        choices: [
          {
            message: { content: "Sources: https://example.com\nDone." },
            finish_reason: "stop",
          },
        ],
      });
    },
  });
  const [firstSlow, secondQueued] = await Promise.all([
    queueTimeoutClient.consult({
      question: "How does ActiveRecord strict_loading work?",
      mode: "targeted_excerpts",
      timeoutMs: 120,
      cachePolicy: "bypass-cache",
    }),
    queueTimeoutClient.consult({
      question: "How does ActiveRecord with_lock work?",
      mode: "targeted_excerpts",
      timeoutMs: 50,
      cachePolicy: "bypass-cache",
    }),
  ]);
  assert.equal(firstSlow.degraded, false);
  assert.equal(secondQueued.degraded, true);
  assert.equal(secondQueued.fallbackReason, "timeout");
  assert.equal(secondQueued.llmCalled, false);
  assert.equal(slowCalls, 1);
});

await test("SSE error event aborts and closes keep-open loopback server connection before degrading", async () => {
  let serverClosed!: () => void;
  const closedPromise = new Promise<void>((resolve) => {
    serverClosed = resolve;
  });
  const server = createServer((request, response) => {
    request.on("close", serverClosed);
    response.on("close", serverClosed);
    response.writeHead(200, { "content-type": "text/event-stream" });
    response.write("event: error\ndata: {}\n\n");
  });
  await new Promise<void>((resolve) => {
    server.listen(0, "127.0.0.1", resolve);
  });
  try {
    const address = server.address();
    assert.ok(address !== null && typeof address !== "string");
    const baseUrl = `http://127.0.0.1:${String(address.port)}/v1`;
    const client = createConsultantClient({ baseUrl, defaultTimeoutMs: 5000 });
    const result = await client.consult({
      question: "How does ActiveRecord strict_loading prevent N+1 queries?",
      mode: "targeted_excerpts",
    });
    assert.equal(result.degraded, true);
    assert.equal(result.fallbackMode, "snippets_only");
    assert.equal(result.fallbackReason, "inference_error");
    const outcome = await Promise.race([
      closedPromise.then(() => "closed"),
      delay(1500).then(() => "leaked"),
    ]);
    assert.equal(outcome, "closed");
  } finally {
    await new Promise<void>((resolve) => {
      server.close(() => {
        resolve();
      });
    });
  }
});
