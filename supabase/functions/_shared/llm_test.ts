import { assert, assertEquals, assertRejects } from "jsr:@std/assert@1.0.19";
import { AiError, chatWithFallback, configured, extractJson } from "./llm.ts";

const envOf = (o: Record<string, string>) => (k: string) => o[k] ?? "";
const ok = (content: string) => new Response(JSON.stringify({ choices: [{ message: { content } }] }), { status: 200 });
type Call = { url: string; body: any; auth: string };
function mock(handler: (c: Call) => Response) {
  const calls: Call[] = [];
  const f = ((url: string, init: RequestInit) => {
    const c = { url, body: JSON.parse(String(init.body)), auth: (init.headers as Record<string, string>).Authorization };
    calls.push(c);
    return Promise.resolve(handler(c));
  }) as unknown as typeof fetch;
  return { f, calls };
}

Deno.test("only providers with a key are used, in the default or configured order", () => {
  assertEquals(configured(envOf({ GROQ_API_KEY: "g", GEMINI_API_KEY: "m" })).map((p) => p.id), ["gemini", "groq"]);
  assertEquals(configured(envOf({ GROQ_API_KEY: "g", GEMINI_API_KEY: "m", AI_PROVIDER_ORDER: "groq,gemini" })).map((p) => p.id), ["groq", "gemini"]);
  assertEquals(configured(envOf({ OPENROUTER_API_KEY: "o" }))[0].model, "openrouter/free");
  assertEquals(configured(envOf({ GROQ_API_KEY: "g", GROQ_MODEL: "qwen/qwen3.6-27b" }))[0].model, "qwen/qwen3.6-27b");
});

Deno.test("no key at all is a clear 503", async () => {
  const e = await assertRejects(() => chatWithFallback({ system: "s", prompt: "p", env: envOf({}) }), AiError);
  assertEquals(e.status, 503);
});

Deno.test("falls back to the next provider on a rate limit, using each provider's own URL, key and model", async () => {
  const { f, calls } = mock((c) => (c.url.includes("generativelanguage") ? new Response("quota", { status: 429 }) : ok("Hello from Groq")));
  const r = await chatWithFallback({ system: "s", prompt: "p", env: envOf({ GEMINI_API_KEY: "gem-key", GROQ_API_KEY: "groq-key" }), fetch: f });
  assertEquals([r.text, r.provider, r.model], ["Hello from Groq", "groq", "openai/gpt-oss-120b"]);
  assertEquals(calls.map((c) => [c.url, c.auth, c.body.model]), [
    ["https://generativelanguage.googleapis.com/v1beta/openai/chat/completions", "Bearer gem-key", "gemini-flash-latest"],
    ["https://api.groq.com/openai/v1/chat/completions", "Bearer groq-key", "openai/gpt-oss-120b"],
  ]);
});

Deno.test("JSON mode: parses fenced or chatty replies, retries without response_format when rejected, skips bad JSON", async () => {
  assertEquals(extractJson('```json\n{"a":1}\n```'), { a: 1 });
  assertEquals(extractJson('Sure! Here it is: {"a":{"b":"}"}} hope that helps'), { a: { b: "}" } });
  let n = 0;
  const { f, calls } = mock((c) => {
    n++;
    if (c.url.includes("openrouter") && c.body.response_format) return new Response('{"error":"response_format not supported"}', { status: 400 });
    if (c.url.includes("openrouter")) return ok("not json at all");
    return ok('{"score": 80}');
  });
  const r = await chatWithFallback({ system: "s", prompt: "p", json: true, env: envOf({ OPENROUTER_API_KEY: "o", OPENAI_API_KEY: "k", AI_PROVIDER_ORDER: "openrouter,openai" }), fetch: f });
  assertEquals([r.json, r.provider], [{ score: 80 }, "openai"]);
  assertEquals(calls.map((c) => [c.url.split("/")[2], !!c.body.response_format]), [["openrouter.ai", true], ["openrouter.ai", false], ["api.openai.com", true]]);
  assert(calls[0].body.messages[0].content.includes("valid JSON object"));
  assertEquals(n, 3);
});

Deno.test("when every provider fails, the error names each failure and never leaks a key", async () => {
  const { f } = mock(() => new Response("bad key", { status: 401 }));
  const e = await assertRejects(() => chatWithFallback({ system: "s", prompt: "p", env: envOf({ GEMINI_API_KEY: "secret-gem", GROQ_API_KEY: "secret-groq" }), fetch: f }), AiError);
  assertEquals(e.message.startsWith("All AI providers failed (gemini 401, groq 401)"), true);
  assert(!e.message.includes("secret"));
});

Deno.test("rate limits: waits the few seconds a provider asks for and retries once; never waits for long limits", async () => {
  const { retryAfterSeconds } = await import("./llm.ts");
  assertEquals(retryAfterSeconds(new Headers({ "retry-after": "12" })), 12);
  assertEquals(retryAfterSeconds(new Headers({ "x-ratelimit-reset-tokens": "7.66s" })), 7.66);
  assertEquals(retryAfterSeconds(new Headers({ "x-ratelimit-reset-requests": "1m2s" })), 62);
  assertEquals(retryAfterSeconds(new Headers({})), null);

  let groqCalls = 0;
  const slept: number[] = [];
  const f = ((url: string) => {
    if (url.includes("groq")) {
      groqCalls++;
      return Promise.resolve(groqCalls === 1 ? new Response("slow down", { status: 429, headers: { "x-ratelimit-reset-tokens": "7.5s" } }) : ok("Second try worked"));
    }
    return Promise.resolve(new Response("busy", { status: 503 }));
  }) as unknown as typeof fetch;
  const r = await chatWithFallback({ system: "s", prompt: "p", env: envOf({ GROQ_API_KEY: "g", OPENROUTER_API_KEY: "o", GEMINI_API_KEY: "m", AI_PROVIDER_ORDER: "groq,openrouter,gemini" }), fetch: f, sleep: (ms) => { slept.push(ms); return Promise.resolve(); } });
  assertEquals([r.text, r.provider, groqCalls, slept], ["Second try worked", "groq", 2, [8000]]);

  const slept2: number[] = [];
  const daily = (() => Promise.resolve(new Response("daily quota", { status: 429, headers: { "retry-after": "3600" } }))) as unknown as typeof fetch;
  await assertRejects(() => chatWithFallback({ system: "s", prompt: "p", env: envOf({ GROQ_API_KEY: "g" }), fetch: daily, sleep: (ms) => { slept2.push(ms); return Promise.resolve(); } }), AiError);
  assertEquals(slept2, [], "a one-hour limit is not waited for");
});

Deno.test("when every provider is rate-limited the error is a 429 that says how long to wait", async () => {
  const f = ((url: string) => Promise.resolve(url.includes("groq")
    ? new Response("x", { status: 429, headers: { "retry-after": "45" } })
    : new Response("x", { status: 429, headers: { "retry-after": "300" } }))) as unknown as typeof fetch;
  const e = await assertRejects(() => chatWithFallback({ system: "s", prompt: "p", env: envOf({ GROQ_API_KEY: "g", OPENROUTER_API_KEY: "o" }), fetch: f, sleep: () => Promise.resolve() }), AiError);
  assertEquals([e.status, e.retryAfter], [429, 45]);
  const mixed = ((url: string) => Promise.resolve(url.includes("groq") ? new Response("x", { status: 429, headers: { "retry-after": "45" } }) : new Response("x", { status: 500 }))) as unknown as typeof fetch;
  const e2 = await assertRejects(() => chatWithFallback({ system: "s", prompt: "p", env: envOf({ GROQ_API_KEY: "g", OPENROUTER_API_KEY: "o" }), fetch: mixed, sleep: () => Promise.resolve() }), AiError);
  assertEquals([e2.status, e2.retryAfter], [502, 45]);
});
