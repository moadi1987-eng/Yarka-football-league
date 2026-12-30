// deno test tests/club-device.test.ts — local, no network or environment permissions.
import { createDeviceHandler } from "../supabase/functions/club-device/handler.ts";

const origin = "https://yarka-football-league.vercel.app";
const endpoint = "https://example.invalid/functions/v1/club-device";
const env: Record<string, string> = {
  SUPABASE_URL: "https://database.invalid",
  SUPABASE_ANON_KEY: "fixture-anon",
  SUPABASE_SERVICE_ROLE_KEY: "fixture-service",
};
const ticket = "aa111111-0000-4000-8000-111111111111";
const account = "bb222222-0000-4000-8000-222222222222";
const grant = "cc333333-0000-4000-8000-333333333333";
const uid = "dd444444-0000-4000-8000-444444444444";
const input = { club: 2, ticket, phone: "+972 50-123-4567" };
const email = "club-" + account + "@device.yarka.invalid";
const link = {
  id: uid, email, hashed_token: "internal-hash", email_otp: "internal-otp",
  action_link: "internal-action-link", verification_type: "signup",
};
const user = { id: uid, email };
const tokens = { access_token: "fixture-access", refresh_token: "fixture-refresh" };
const session = { ...tokens, user, metadata: "internal-metadata" };
const initial = { grant, account, auth_id: null };
const ok = [initial, link, session, true];
const paths = ["/rest/v1/rpc/club_device_begin", "/auth/v1/admin/generate_link",
  "/auth/v1/verify", "/rest/v1/rpc/club_device_finish"];

function check(value: unknown, message: string): asserts value {
  if (!value) throw new Error(message);
}
function equal(left: unknown, right: unknown) {
  check(JSON.stringify(left) === JSON.stringify(right), "unequal fixture data");
}
function request(payload: unknown = input, site = origin, type = "application/json") {
  return new Request(endpoint, {
    method: "POST",
    headers: { origin: site, "Content-Type": type, Authorization: "Bearer untrusted-client", apikey: "untrusted-client" },
    body: typeof payload === "string" ? payload : JSON.stringify(payload),
  });
}

function fixture(responses: unknown[] = ok, settings = env) {
  const calls: Request[] = [];
  const handler = createDeviceHandler((key) => settings[key], (url, init) => {
    calls.push(new Request(url, init));
    if (String(url).endsWith("/logout?scope=local")) {
      return Promise.resolve(new Response(null, { status: 204 }));
    }
    const data = responses[calls.length - 1];
    if (data instanceof Error) return Promise.reject(data);
    return Promise.resolve(data instanceof Response ? data : Response.json(data));
  });
  return { handler, calls };
}

Deno.test("club activation accepts CORS only for the site and loopback origins", async () => {
  const { handler, calls } = fixture();
  for (const site of [origin, "http://localhost:5173", "http://127.0.0.1:8000", "http://[::1]:8080"]) {
    const result = await handler(new Request(endpoint, { method: "OPTIONS", headers: { origin: site } }));
    check(result.status === 204 && result.headers.get("Access-Control-Allow-Origin") === site, "preflight");
    for (const header of ["authorization", "apikey", "content-type", "x-client-info"]) {
      check(result.headers.get("Access-Control-Allow-Headers")?.includes(header), "missing allow header");
    }
  }
  for (const site of ["null", "", origin + ".evil.example", "https://localhost.example", "http://localhost@evil.example"]) {
    const result = await handler(request(input, site));
    check(result.status === 403 && !result.headers.has("Access-Control-Allow-Origin"), "untrusted origin");
  }
  check((await handler(new Request(endpoint, { headers: { origin } }))).status === 405, "GET accepted");
  check(!calls.length, "preflight or preview started an activation");
});

Deno.test("the device cannot supply a role, user, email or malformed activation", async () => {
  const { handler, calls } = fixture();
  for (const bad of [
    "!", null, [], {}, { ...input, club: 0 }, { ...input, club: -1 }, { ...input, club: "2" },
    { ...input, club: 1.5 }, { ...input, club: Number.MAX_SAFE_INTEGER }, { ...input, ticket: "bad" },
    { ...input, email }, { ...input, account }, { ...input, auth_id: uid }, { ...input, owner: true },
    { ...input, phone: "050" }, { ...input, phone: "0501234567aaaa" }, { ...input, phone: 501234567 },
    { ...input, phone: "( )-.( )-." }, " ".repeat(530) + JSON.stringify(input),
  ]) check((await handler(request(bad))).status === 400, "bad input");
  check((await handler(request(input, origin, "text/plain"))).status === 400, "incorrect media type");
  check(!calls.length, "input reached privileged RPC");
  for (const key of Object.keys(env)) {
    const missing = fixture(ok, { ...env, [key]: "" });
    check((await missing.handler(request())).status === 503 && !missing.calls.length, "incomplete environment");
  }
});

for (const first of [true, false]) {
  Deno.test("one grant mints only a verified session for " + (first ? "first activation" : "a returning manager"), async () => {
    const verification = first ? "signup" : "magiclink";
    const { handler, calls } = fixture([
      { ...initial, auth_id: first ? null : uid }, { ...link, verification_type: verification }, session, true,
    ]);
    const res = await handler(request());
    check(res.status === 200 && res.headers.get("Cache-Control") === "no-store", "uncacheable success required");
    check(res.headers.get("Access-Control-Allow-Origin") === origin, "wrong origin");
    equal(await res.json(), tokens);
    equal(calls.map((req) => req.url), paths.map((p) => env.SUPABASE_URL + p));
    for (const [i, req] of calls.entries()) {
      const key = i < 2 ? env.SUPABASE_SERVICE_ROLE_KEY : env.SUPABASE_ANON_KEY;
      check(req.method === "POST" && req.redirect === "error" && !!req.signal, "unsafe fetch options");
      check(req.headers.get("apikey") === key, "wrong API key");
      check(req.headers.get("authorization") === "Bearer " + (i === 3 ? tokens.access_token : key), "wrong bearer");
      check(req.headers.get("x-client-info") === "yarka-club/2", "wrong club");
    }
    equal(await calls[0].json(), { p_club: 2, p_ticket: ticket, p_phone: "0501234567" });
    equal(await calls[1].json(), { type: "magiclink", email });
    equal(await calls[2].json(), { type: verification, token_hash: link.hashed_token });
    equal(await calls[3].json(), { p_grant: grant });
  });
}

Deno.test("spent tickets, wrong accounts and unexpected link types never get a session", async () => {
  for (const responses of [
    [null], [[]], [{ ...initial, auth_id: "bad" }], [{ ...initial, grant: null }],
    [{ ...initial, account: "phone" }], [initial, { ...link, email: "visitor@example.org" }],
    [{ ...initial, auth_id: ticket }, link], [initial, { ...link, verification_type: "recovery" }],
    [initial, { ...link, hashed_token: "" }], [initial, link, null],
  ]) {
    const { handler, calls } = fixture(responses);
    const result = await handler(request());
    check(result.status === 403 && !await result.text(), "unvalidated grant");
    check(calls.length === responses.length, "unexpected auth request");
  }
});

Deno.test("revocation, stale device and upstream errors discard just the unfinished session", async () => {
  for (const responses of [
    [initial, link, { ...session, user: { ...user, id: account } }],
    [initial, link, { ...session, user: { ...user, email: "wrong@example.org" } }],
    [initial, link, { ...session, refresh_token: null }],
    [initial, link, session, false], [initial, link, session, { active: true }],
    [initial, link, session, new Error("private timeout")],
    [initial, link, session, new Response("private result", { status: 500 })],
  ]) {
    const { handler, calls } = fixture(responses);
    const result = await handler(request());
    check(!result.ok && !await result.text(), "disclosed a rejected activation");
    check(result.headers.get("Cache-Control") === "no-store", "cacheable rejection");
    check(calls.length === responses.length + 1, "cleanup missing");
    const last = calls[calls.length - 1];
    check(last.url === env.SUPABASE_URL + "/auth/v1/logout?scope=local", "must preserve other sessions");
    check(last.headers.get("Authorization") === "Bearer " + tokens.access_token &&
      last.headers.get("apikey") === env.SUPABASE_ANON_KEY, "cleanup used wrong credentials");
  }
});

Deno.test("upstream network or API errors never disclose private response details", async () => {
  for (const failure of [new Error("fixture-secret"), new Response("fixture-secret", { status: 429 }),
    new Response("fixture-secret", { status: 503 }), new Response("fixture-secret")]) {
    const { handler, calls } = fixture([failure]);
    const response = await handler(request());
    check(response.status === 503 && !await response.text() && calls.length === 1, "upstream errors leaked");
  }
});
