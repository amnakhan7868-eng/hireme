// deno-lint-ignore-file require-await -- mocks must return promises even when they compute synchronously
// Tests of individual job-source fetchers against recorded response shapes.
import { assertEquals, assertRejects } from "jsr:@std/assert@1.0.19";
import { FETCHERS } from "./sources.ts";

const job = (id: string, title: string) => ({
  job_id: id, job_title: title, employer_name: "Ipas", job_location: "Islamabad", job_country: "PK", job_description: "M&E work",
  job_apply_link: "https://pk.jooble.org/jdp/1", job_posted_at_datetime_utc: "2026-12-08T10:00:00.000Z",
});

function env(body: unknown, key = "test-key") {
  const urls: string[] = [];
  return {
    urls,
    c: {
      env: (k: string) => (k === "JSEARCH_API_KEY" ? key : ""),
      fetch: (async (u: string, init: RequestInit) => {
        urls.push(u);
        if ((init.headers as Record<string, string>)["X-RapidAPI-Key"] !== key) return new Response("{}", { status: 401 });
        return new Response(JSON.stringify(body), { status: 200 });
      }) as typeof fetch,
    },
  };
}

Deno.test("jsearch: API v5 (/search-v2, jobs in data.jobs), Pakistan by default, at most 3 queries per run", async () => {
  const { c, urls } = env({ status: "OK", data: { jobs: [job("a", "MEL Officer"), job("b", "Research M&E Officer")], cursor: "x" } });
  const jobs = await FETCHERS.jsearch({}, { keywords: ["MEL Officer", "Data Analyst", "Programme Officer", "Researcher"] }, c);
  assertEquals(urls.length, 3, "free plan: 3 queries per run");
  const u = new URL(urls[0]);
  assertEquals([u.pathname, u.searchParams.get("query"), u.searchParams.get("country"), u.searchParams.get("date_posted")], ["/search-v2", "MEL Officer", "pk", "week"]);
  assertEquals(jobs.length, 6);
  assertEquals([jobs[0].source, jobs[0].external_id, jobs[0].title, jobs[0].company, jobs[0].location, jobs[0].url], ["jsearch", "a", "MEL Officer", "Ipas", "Islamabad", "https://pk.jooble.org/jdp/1"]);
});

Deno.test("jsearch: still reads the older shape (data is the job list)", async () => {
  const { c } = env({ status: "OK", data: [job("a", "MEL Officer")] });
  assertEquals((await FETCHERS.jsearch({}, { keywords: ["MEL"] }, c)).length, 1);
});

Deno.test("jsearch: a missing key is reported, not treated as zero jobs", async () => {
  const { c } = env({}, "");
  await assertRejects(() => FETCHERS.jsearch({}, { keywords: ["MEL"] }, c), Error, "JSEARCH_API_KEY is not set");
});
