import { assert, assertEquals, assertThrows } from "jsr:@std/assert@1.0.19";
import {
  b64url, buildMime, classifySector, extractApplyEmail, fingerprint, followUpDue, fromB64url, gmailText, guessCategory, isJobRelated,
  masterCvText, matchApplication, matchesPrefs, nextStatus, parseAddress, parseFeed, safeEqual, signState, stripHtml, verifyState,
  type Job, type Msg,
} from "./lib.ts";

const job = (o: Partial<Job>): Job => ({ source: "t", external_id: "1", title: "", company: "", location: "", description: "", url: "", ...o });
const msg = (o: Partial<Msg>): Msg => ({ gmail_id: "g", thread_id: "t", from_email: "", from_name: "", subject: "", body: "", ...o });

Deno.test("stripHtml keeps structure and decodes entities, including double-escaped feeds", () => {
  assertEquals(stripHtml("<p>Hello&nbsp;<b>world</b></p><ul><li>One</li><li>Two &amp; three</li></ul><script>x()</script>"), "Hello world\n\n- One\n- Two & three");
  assertEquals(stripHtml("&lt;p&gt;Escaped &amp;amp; body&lt;/p&gt;"), "Escaped & body");
});

Deno.test("fingerprint matches the web app rule so manual and fetched copies dedupe", () => {
  assertEquals(fingerprint("Programme Officer (M&E)", "UNDP Pakistan"), "programmeofficermeundppakistan");
  assert(fingerprint("ماہر", null).length > 0, "non-Latin titles still get a fingerprint");
});

Deno.test("classifySector recognises UN, IFI, NGO, government and corporate employers", () => {
  assertEquals(classifySector("UNICEF"), "UN");
  assertEquals(classifySector("Asian Development Bank"), "IFI");
  assertEquals(classifySector("The World Bank"), "IFI");
  assertEquals(classifySector("Save the Children"), "NGO");
  assertEquals(classifySector("Some Local Org", "Non-governmental Organization"), "NGO");
  assertEquals(classifySector("Ministry of Planning, Development & Special Initiatives"), "Government");
  assertEquals(classifySector("Systems Limited"), "Corporate");
});

Deno.test("extractApplyEmail prefers recruitment inboxes and ignores no-reply", () => {
  assertEquals(extractApplyEmail("Contact info@acme.org or send CV to careers@acme.org. no-reply@acme.org"), "careers@acme.org");
  assertEquals(extractApplyEmail("Apply on the portal."), null);
});

Deno.test("matchesPrefs filters on keywords, exclusions, sectors and locations (with remote)", () => {
  const j = job({ title: "Monitoring & Evaluation Officer", location: "Islamabad", country: "Pakistan", sector: "NGO" });
  assert(matchesPrefs(j, { keywords: ["evaluation"], locations: ["pakistan"] }));
  assert(!matchesPrefs(j, { keywords: ["finance"] }));
  assert(!matchesPrefs(j, { keywords: ["officer"], exclude: ["monitoring"] }));
  assert(!matchesPrefs(j, { sectors: ["UN"] }));
  assert(!matchesPrefs(job({ title: "Data Analyst", location: "Berlin" }), { locations: ["pakistan"] }));
  assert(matchesPrefs(job({ title: "Data Analyst", location: "Remote" }), { locations: ["pakistan"], remote_ok: true }));
});

Deno.test("parseFeed reads RSS 2.0 and Atom", () => {
  const rss = `<?xml version="1.0"?><rss><channel><title>UN Jobs Pakistan</title>
    <item><title><![CDATA[Programme Analyst]]></title><link>https://x.org/1</link><description>&lt;p&gt;Lead &amp;amp; support&lt;/p&gt;</description><pubDate>Mon, 30 Nov 2026 10:00:00 GMT</pubDate><guid>a1</guid></item>
    <item><title>Driver</title><link>https://x.org/2</link></item></channel></rss>`;
  const f = parseFeed(rss);
  assertEquals(f.title, "UN Jobs Pakistan");
  assertEquals(f.items.length, 2);
  assertEquals(f.items[0], { title: "Programme Analyst", link: "https://x.org/1", description: "Lead & support", date: "2026-11-30T10:00:00.000Z", id: "a1", author: "", company: "", city: "", country: "" });
  const must = parseFeed(`<rss><channel><item><title>Accountant</title><link>https://m.com/j/1</link><company>Engro</company><city>Karachi</city><country>Pakistan</country><pubdate>Tue, 01 Dec 2026 08:00:00 GMT</pubdate></item></channel></rss>`).items[0];
  assertEquals([must.company, must.city, must.country, must.date], ["Engro", "Karachi", "Pakistan", "2026-12-01T08:00:00.000Z"]);
  const atom = `<feed><title>Board</title><entry><title>Engineer</title><link rel="alternate" href="https://y.com/e?a=1&amp;b=2"/><id>e1</id><updated>2026-11-29T00:00:00Z</updated><summary>Build</summary></entry></feed>`;
  assertEquals(parseFeed(atom).items[0].link, "https://y.com/e?a=1&b=2");
});

Deno.test("buildMime: plain, unicode subject, attachments, and blocks header injection", () => {
  const plain = buildMime({ to: "hr@undp.org", subject: "Application – Programme Analyst", text: "Dear team\nRegards" });
  assert(plain.includes("Subject: =?UTF-8?B?"));
  assert(plain.includes("To: hr@undp.org"));
  const withFile = buildMime({ to: "hr@x.org", subject: "CV", text: "Hi", attachments: [{ filename: "CV.pdf", mime: "application/pdf", data: new Uint8Array([37, 80, 68, 70]) }] });
  assert(withFile.includes("multipart/mixed") && withFile.includes('filename="CV.pdf"') && withFile.includes("JVBERg=="));
  const inj = buildMime({ to: "hr@x.org", subject: "Hello\r\nBcc: victim@evil.com", text: "x" });
  assert(!/\r\nBcc:/i.test(inj), "newline in subject must not create a header");
  assertThrows(() => buildMime({ to: "a@b.co, c@d.co", subject: "s", text: "t" }));
});

Deno.test("gmailText decodes plain text, falling back to HTML", () => {
  const b = (s: string) => btoa(s).replace(/\+/g, "-").replace(/\//g, "_");
  assertEquals(gmailText({ mimeType: "multipart/alternative", parts: [{ mimeType: "text/html", body: { data: b("<p>Hi</p>") } }, { mimeType: "text/plain", body: { data: b("Hi plain") } }] }), "Hi plain");
  assertEquals(gmailText({ mimeType: "text/html", body: { data: b("<p>Only html</p>") } }), "Only html");
  assertEquals(fromB64url(b64url("é ok – اردو")), "é ok – اردو");
  assertEquals(parseAddress('"Sara Khan" <Sara@UNDP.org>'), { name: "Sara Khan", email: "sara@undp.org" });
});

Deno.test("inbox triage: job emails kept, alerts dropped, categories guessed", () => {
  assert(isJobRelated(msg({ from_email: "hr@undp.org", subject: "Interview invitation: Programme Analyst" })));
  assert(!isJobRelated(msg({ from_email: "jobs-noreply@linkedin.com", subject: "30 new jobs for Data Analyst" })));
  assert(isJobRelated(msg({ from_email: "messages-noreply@linkedin.com", subject: "Sara Khan sent you a message" })));
  assert(!isJobRelated(msg({ from_email: "shop@store.com", subject: "Big sale this week" })));
  assertEquals(guessCategory(msg({ subject: "Your application", body: "Unfortunately we will not be moving forward" })), "rejection");
  assertEquals(guessCategory(msg({ subject: "Next steps", body: "We would like to invite you to an interview on Monday" })), "interview");
  assertEquals(guessCategory(msg({ subject: "Online test", body: "Please complete the written test" })), "assessment");
  assertEquals(guessCategory(msg({ subject: "Thank you for applying", body: "We have received your application" })), "application_update");
});

Deno.test("matchApplication uses thread, then sender domain, then company name", () => {
  const apps = [
    { id: "a1", company: "UNDP", apply_email: "jobs@undp.org", url: null, gmail_thread_id: "T1" },
    { id: "a2", company: "Systems Limited", apply_email: null, url: "https://careers.systemsltd.com/job/1", gmail_thread_id: null },
    { id: "a3", company: "Save the Children", apply_email: null, url: "https://savethechildren.myworkdayjobs.com/x", gmail_thread_id: null },
  ];
  assertEquals(matchApplication(msg({ thread_id: "T1", from_email: "x@gmail.com" }), apps), "a1");
  assertEquals(matchApplication(msg({ from_email: "talent@systemsltd.com" }), apps), "a2");
  assertEquals(matchApplication(msg({ from_email: "noreply@myworkday.com", subject: "Save the Children: your application" }), apps), "a3");
  assertEquals(matchApplication(msg({ from_email: "a@gmail.com", subject: "hello" }), apps), null);
});

Deno.test("nextStatus only moves forward, rejection always lands, offer is never undone", () => {
  assertEquals(nextStatus("Applied", "interview"), "Interview Scheduled");
  assertEquals(nextStatus("Interview Scheduled", "assessment"), null);
  assertEquals(nextStatus("Interview Completed", "rejection"), "Rejected");
  assertEquals(nextStatus("Offer Received", "rejection"), null);
  assertEquals(nextStatus("Applied", "reply"), null);
});

Deno.test("followUpDue waits N days, stops after replies and after two chasers", () => {
  const a = { status: "Applied", applied_on: "2026-11-20", last_activity_at: null, follow_ups_sent: 0, follow_up_on: null };
  assert(!followUpDue(a, "2026-11-26", 7));
  assert(followUpDue(a, "2026-11-27", 7));
  assert(!followUpDue({ ...a, last_activity_at: "2026-11-24T09:00:00Z" }, "2026-11-30", 7));
  assert(!followUpDue({ ...a, follow_ups_sent: 2 }, "2026-12-30", 7));
  assert(!followUpDue({ ...a, follow_ups_sent: 1 }, "2026-11-30", 7), "second chaser waits another N days");
  assert(followUpDue({ ...a, follow_ups_sent: 1 }, "2026-12-04", 7));
  assert(!followUpDue({ ...a, status: "Interview Scheduled" }, "2026-12-30", 7));
});

Deno.test("signed OAuth state rejects tampering and expiry", async () => {
  const s = await signState({ uid: "u1" }, "secret");
  assertEquals((await verifyState(s, "secret"))?.uid, "u1");
  assertEquals(await verifyState(s, "other"), null);
  assertEquals(await verifyState(s.replace(/^./, "x"), "secret"), null);
  assertEquals(await verifyState(s, "secret", -1), null);
  assert(safeEqual("abc", "abc") && !safeEqual("abc", "abd") && !safeEqual("abc", "ab"));
});

Deno.test("masterCvText renders filled sections only", () => {
  const t = masterCvText({ contact: { name: "Amina Raza", email: "a@x.com" }, summary: "M&E specialist", experience: [{ title: "M&E Officer", org: "NRSP", start: "2021", end: "Present", bullets: "Led surveys\n- Trained 40 staff" }], languages: [{ language: "Urdu", level: "Native" }] });
  assert(t.startsWith("Amina Raza\na@x.com"));
  assert(t.includes("EXPERIENCE\nM&E Officer | NRSP | 2021 - Present\n- Led surveys\n- Trained 40 staff"));
  assert(t.includes("LANGUAGES\n- Urdu | Native"));
  assert(!t.includes("EDUCATION"));
  assertEquals(masterCvText(null), "");
});

Deno.test("feeds: a non-feed answer is an error, and padded board titles are cleaned", async () => {
  const { asFeed, cleanTitle } = await import("./sources.ts");
  assertThrows(() => asFeed("<!DOCTYPE html><html><body>Checking your browser…</body></html>", "reliefweb.int"), Error, "did not return a feed");
  assertEquals(asFeed('<?xml version="1.0"?><rss version="2.0"><channel><item><title>A</title></item></channel></rss>', "x.org").items.length, 1);
  assertEquals(cleanTitle("Data Analyst Jobs in Lahore, Pakistan"), "Data Analyst");
  assertEquals(cleanTitle("Business Development Manager Job in Karachi"), "Business Development Manager");
  assertEquals(cleanTitle("Jobs in Lahore"), "Jobs in Lahore");
  assertEquals(cleanTitle("Programme Officer"), "Programme Officer");
});
