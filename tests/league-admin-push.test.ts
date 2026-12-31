// deno test --allow-env=ECE_KEYLOG tests/league-admin-push.test.ts
// http_ece reads this flag on import. Leave it unset or zero. No network permission is needed.
import webPush from "npm:web-push@3.6.7";
import { createPushHandler } from "../supabase/functions/league-admin-push/handler.ts";

const token = "aa345678-1000-4000-8000-123456789abc";
const id = "bb345678-2000-4000-8000-123456789abc";
const db = "https://database.invalid/rest/v1/rpc/";
const vapid = webPush.generateVAPIDKeys();
const keys = {
  p256dh: webPush.generateVAPIDKeys().publicKey,
  auth: "AAAAAAAAAAAAAAAAAAAAAA",
};
const env: Record<string, string> = {
  SUPABASE_URL: "https://database.invalid",
  SUPABASE_SERVICE_ROLE_KEY: "fake-service-key",
  LEAGUE_PUSH_PUBLIC: vapid.publicKey,
  LEAGUE_PUSH_PRIVATE: vapid.privateKey,
};
const endpoint = "https://fcm.googleapis.com/fcm/send/test-only";
const row = (url = endpoint, kind = "member") => ({
  id,
  kind,
  subscription: { endpoint: url, keys },
  private_field: "fixture-private",
});
const post = (body = JSON.stringify({ token }), type = "application/json") =>
  new Request("https://function.invalid/", {
    method: "POST",
    headers: { "Content-Type": type },
    body,
  });

function check(value: unknown, message: string): asserts value {
  if (!value) throw new Error(message);
}

function fixture(rows: unknown, statuses: number[] = [], settings = env) {
  const calls: Request[] = [];
  const payloads: string[] = [];
  const handler = createPushHandler(
    (key) => settings[key],
    (url, init) => {
      const req = new Request(url, init);
      calls.push(req);
      if ([db + "admin_push_claim", db + "admin_device_test_claim"].includes(req.url)) {
        return Promise.resolve(rows instanceof Response ? rows : Response.json(rows));
      }
      if (req.url === db + "admin_push_expire") return Promise.resolve(new Response(null, { status: 204 }));
      const status = statuses.shift() ?? 201;
      if (status === 0) return Promise.reject(new Error("fixture-private"));
      return Promise.resolve(new Response("fixture-private", { status }));
    },
    (sub, payload, options) => {
      payloads.push(payload);
      return webPush.generateRequestDetails(sub, payload, options);
    },
  );
  return { handler, calls, payloads };
}

Deno.test("invalid requests cannot consume a token or supply notification content", async () => {
  const { handler, calls } = fixture([row()]);
  const get = await handler(new Request("https://function.invalid/"));
  check(get.status === 405 && !await get.text(), "GET must not expose configuration");
  for (
    const req of [
      post("!"),
      post("null"),
      post("[]"),
      post("{}"),
      post('{"token":"fake"}'),
      post(JSON.stringify({ token, id })),
      post(JSON.stringify({ token }), "text/plain"),
      post(" ".repeat(1024) + JSON.stringify({ token })),
    ]
  ) check((await handler(req)).status === 400, "invalid body accepted");
  check(!calls.length, "malformed input reached RPC");
});

Deno.test("the one-time token goes only to the service-role claim RPC", async () => {
  const { handler, calls } = fixture([]);
  const result = await handler(post());
  check(result.status === 403 && !await result.text(), "unknown or spent token was accepted");
  check(calls.length === 1, "an empty claim dispatched a push");
  const [rpc] = calls;
  check(rpc.url === db + "admin_push_claim" && rpc.method === "POST", "incorrect RPC");
  check(
    rpc.redirect === "error" && rpc.headers.get("apikey") === "fake-service-key" &&
      rpc.headers.get("authorization") === "Bearer fake-service-key",
    "incorrect RPC authentication",
  );
  check(await rpc.text() === JSON.stringify({ p_token: token }), "claim parameters");
});

Deno.test("uses real Web Push request generation and includes only the event id and kind", async () => {
  const hosts = [
    "fcm.googleapis.com",
    "updates.push.services.mozilla.com",
    "x.updates.push.services.mozilla.com",
    "push.apple.com",
    "web.push.apple.com",
    "client.wns.notify.windows.com",
  ];
  const rows = hosts.map((host, i) =>
    row("https://" + host + "/push/test", ["member", "player", "booking", "signup"][i % 4])
  );
  const { handler, calls, payloads } = fixture(rows);
  const res = await handler(post(undefined, "application/json; charset=utf-8"));
  check(res.status === 204 && !await res.text(), "delivery failed");
  check(calls.length === rows.length + 1 && payloads.length === rows.length, "missing delivery");
  for (const [i, req] of calls.slice(1).entries()) {
    check(payloads[i] === JSON.stringify({ id, kind: rows[i].kind }), "payload was not minimal");
    check(
      req.url === rows[i].subscription.endpoint && req.method === "POST" &&
        req.redirect === "error",
      "unexpected destination or redirects",
    );
    check(
      req.headers.get("ttl") === "3600" && req.headers.get("content-encoding") === "aes128gcm" &&
        !req.headers.has("apikey"),
      "push headers",
    );
    const authorization = req.headers.get("authorization") ?? "";
    check(authorization.startsWith("vapid t="), "missing Web Push authorization");
    const claims = JSON.parse(atob(authorization.split(".")[1].replaceAll("-", "+").replaceAll("_", "/")));
    check(claims.sub === "https://yarka-football-league.vercel.app/", "VAPID subject");
    check((await req.arrayBuffer()).byteLength > payloads[i].length, "missing encrypted payload");
  }
});

Deno.test("manager check-in reminders send only a short lived event ID and kind", async () => {
  for (const kind of ["attendance_due", "confirmation_due"]) {
    const { handler, calls, payloads } = fixture([row(endpoint, kind)]);
    const result = await handler(post());
    check(result.status === 204 && calls.length === 2, "expected one reminder");
    check(payloads[0] === JSON.stringify({id,kind}), "private information in notification");
    check(calls[1].headers.get("TTL") === "600" && calls[1].headers.get("Urgency") === "high", "delivery window");
  }
});

Deno.test("roster and bench alerts use compatible manager kinds and no player details", async () => {
  for (const activity of ["signup", "bench_signup", "withdrawal", "bench_withdrawal", "replacement"]) {
    const { handler, calls, payloads } = fixture([
      { ...row(endpoint, activity), name: "fixture-private", phone: "fixture-private", activity: "fixture-private" },
    ]);
    const result = await handler(post());
    check(result.status === 204 && calls.length === 2 && calls[1].url === endpoint, "missing or duplicate alert");
    const kind = activity === "replacement" ? "promotion" : "signup";
    const expected = activity === "signup" ? { id, kind } : { id, kind, activity };
    check(payloads[0] === JSON.stringify(expected), "unsafe or incompatible activity payload");
    check(calls[1].headers.get("TTL") === (kind === "promotion" ? "600" : "3600"), "unexpected lifetime");
    check(calls[1].headers.get("Urgency") === "high", "missing mobile delivery priority");
  }
});

const slot = { club: "אריות ירכא", club_id: 2, date: "2027-01-06", weekday: 3, start: "20:00", end: "22:00" };

Deno.test("field request and decision pushes expose only the club and slot with a compatible booking kind", async () => {
  for (const activity of ["field_request", "field_approved", "field_rejected"]) {
    for (const date of [slot.date, null]) {
      const field_request = { ...slot, date };
      const delivery = {
        ...row(endpoint, activity),
        field_request: { ...field_request, manager_id: token, title: "private", phone: "private", url: "private" },
      };
      const { handler, calls, payloads } = fixture([delivery]);
      const result = await handler(post());
      check(result.status === 204 && calls.length === 2 && calls[1].url === endpoint, "missing field request notification");
      const payload = JSON.parse(payloads[0]);
      check(payload.id === id && payload.kind === "booking" && payload.activity === activity, "unexpected fallback");
      check(Object.keys(payload).length === 4, "extra payload field");
      check(JSON.stringify(payload.field_request) === JSON.stringify(field_request), "incorrect or private slot data");
      check(calls[1].headers.get("Urgency") === "high" && calls[1].headers.get("TTL") === "3600", "delivery priority");
    }
  }
  const plain = fixture([{ ...row(endpoint, "booking"), field_request: slot }]);
  check((await plain.handler(post())).status === 204, "ordinary booking failed");
  check(plain.payloads[0] === JSON.stringify({ id, kind: "booking" }), "ordinary booking included manager metadata");
});

Deno.test("malformed field request details cannot produce a notification or be supplied by callers", async () => {
  const delivery = row(endpoint, "field_request");
  const rows = [delivery, ...[
    { club_id: 0 }, { club_id: "2&manage=1" }, { club: "" }, { club: "name\nspoof" },
    { weekday: 7 }, { date: "2027-02-30" }, { start: "25:00" }, { end: "19:00" }, { end: "22:00 text" },
  ].map((patch) => ({ ...delivery, field_request: { ...slot, ...patch } }))];
  const { handler, calls, payloads } = fixture(rows);
  check((await handler(post(JSON.stringify({ token, field_request: slot })))).status === 400, "caller supplied data");
  check((await handler(post())).status === 502 && calls.length === 1 && !payloads.length, "invalid details forwarded");
});

Deno.test("untrusted destinations and invalid event data never receive a request", async () => {
  const rows = [
    "http://fcm.googleapis.com/test",
    "https://fcm.googleapis.com.example.org/test",
    "https://badpush.apple.com/",
    "https://push.apple.com:8443/p",
    "https://example.org@push.apple.com/test",
    "https://127.0.0.1/",
    "https://notify.windows.com/",
    "not a URL",
  ].map((url) => row(url));
  rows.push(row(endpoint, "other"), { ...row(), id: "malformed" });
  const { handler, calls, payloads } = fixture(rows);
  const res = await handler(post());
  check(res.status === 502 && !await res.text(), "an invalid claim should fail safely");
  check(calls.length === 1 && !payloads.length, "untrusted input reached signing or delivery");
});

Deno.test("expires only 404/410 endpoints and isolates delivery failures", async () => {
  const rows = [1, 2, 3, 4, 5].map((i) => row(endpoint + i));
  const { handler, calls } = fixture(rows, [404, 410, 429, 0, 201]);
  const res = await handler(post());
  check(res.status === 502 && !await res.text(), "provider error leaked or went unreported");
  check(calls.length === 8, "unexpected expiration or missed delivery");
  const expired = calls.filter((req) => req.url === db + "admin_push_expire");
  check(expired.length === 2, "unexpected expiry count");
  for (const [i, rpc] of expired.entries()) {
    check(
      rpc.method === "POST" && rpc.redirect === "error" &&
        rpc.headers.get("authorization") === "Bearer fake-service-key",
      "unauthenticated cleanup",
    );
    check(
      await rpc.text() === JSON.stringify({ p_endpoint: rows[i].subscription.endpoint }),
      "wrong cleanup target",
    );
  }
});

Deno.test("missing config and malformed claim responses fail privately", async () => {
  const missing = fixture([row()], [], { ...env, LEAGUE_PUSH_PRIVATE: "" });
  check(
    (await missing.handler(post())).status === 503 && !missing.calls.length,
    "token consumed before config",
  );
  const bad = fixture({ message: "fixture-private" });
  const res = await bad.handler(post());
  check(res.status === 502 && !await res.text() && bad.calls.length === 1, "non-array RPC output accepted");
  const rejected = fixture(new Response("fixture-private", { status: 500 }));
  const failed = await rejected.handler(post());
  check(failed.status === 502 && !await failed.text() && rejected.calls.length === 1, "claim error leaked");
});

Deno.test("signing is disabled if a debug flag could log key material", async () => {
  const { handler, calls } = fixture([row()], [], { ...env, ECE_KEYLOG: "1" });
  check((await handler(post())).status === 503 && !calls.length, "debug signing was allowed");
});

Deno.test("player reminder targets a single device with only the public game ID", async () => {
  const { handler, calls, payloads } = fixture([row(endpoint, "reminder")]);
  const result = await handler(post());
  check(result.status === 204 && calls.length === 2 && calls[1].url === endpoint, "reminder was not sent");
  check(payloads[0] === JSON.stringify({ id, kind: "reminder" }), "unexpected player payload");
});

Deno.test("post-game reporting reminders carry only the fixture ID and kind with a short lifetime", async () => {
  const delivery = { ...row(endpoint, "report"), phone: "private", player_id: token, receipt: token, test: true };
  const { handler, calls, payloads } = fixture([delivery]);
  const result = await handler(post());
  check(result.status === 204 && calls.length === 2 && calls[1].url === endpoint, "report reminder was not sent");
  check(payloads[0] === JSON.stringify({ id, kind: "report" }), "private report data in notification");
  check(calls[1].headers.get("TTL") === "600" && calls[1].headers.get("Urgency") === "high", "delivery window");
});

Deno.test("manager opening delivers a short-lived private inbox reference", async () => {
  const { handler, calls, payloads } = fixture([row(endpoint, "opening")]);
  const result = await handler(post());
  check(result.status === 204 && calls.length === 2 && calls[1].url === endpoint, "opening not sent");
  check(calls[1].headers.get("TTL") === "600", "stale opening push");
  check(payloads[0] === JSON.stringify({ id, kind: "opening" }), "unexpected opening payload");
});

Deno.test("private opening test uses the opening action without sending a game or a phone", async () => {
  const { handler, calls, payloads } = fixture([row(endpoint, "opening_test")]);
  check((await handler(post())).status === 204 && calls.length === 2, "test not delivered");
  check(payloads[0] === JSON.stringify({ id, kind: "opening", test: true }), "incompatible worker test");
  check(calls[1].headers.get("TTL") === "600", "test push lifetime");
});

Deno.test("manager promotion drill keeps the usual action with no player details", async () => {
  const { handler, calls, payloads } = fixture([row(endpoint, "promotion_test")]);
  check((await handler(post())).status === 204 && calls.length === 2, "missing manager test");
  check(payloads[0] === JSON.stringify({ id, kind: "promotion", test: true }), "unexpected drill payload");
  check(calls[1].headers.get("TTL") === "600", "test push lifetime");
});

Deno.test("the delayed check addresses one device and reports transport independently of display", async () => {
  const receipt = "dc345678-3000-4000-8000-123456789abc";
  const delivery = { ...row(endpoint, "promotion_test"), receipt };
  const probe = () => post(JSON.stringify({ probe: token }));
  for (const code of [201, 503]) {
    const { handler, calls, payloads } = fixture([delivery], [code]);
    check((await handler(probe())).status === (code === 201 ? 204 : 502), "push outcome");
    check(calls[0].url === db + "admin_device_test_claim" && calls.length === 3, "incorrect claim");
    check(calls[1].headers.get("Urgency") === "high" && calls[1].headers.get("TTL") === "90", "timing");
    check(payloads[0] === JSON.stringify({ id, kind: "promotion", test: true, receipt }), "expected receipt");
    check(calls[2].url === db + "admin_device_test_result", "no result reported");
    check(await calls[2].text() === JSON.stringify({ p_receipt: receipt, p_accepted: code === 201 }), "bad status");
  }
  for (const rows of [[delivery, delivery], [row(endpoint, "promotion_test")], [{ ...delivery, kind: "bench" }]]) {
    const { handler, calls } = fixture(rows);
    check((await handler(probe())).status === 502 && calls.length === 1, "invalid device list");
  }
});

Deno.test("only a valid site receipt reports display without requesting a push", async () => {
  const site = "https://yarka-football-league.vercel.app";
  const ack = (origin: string, shown: unknown) => new Request("https://function.invalid/", {
    method: "POST", headers: { Origin: origin, "Content-Type": "text/plain;charset=UTF-8" },
    body: JSON.stringify({ receipt: id, shown }),
  });
  const { handler, calls, payloads } = fixture([]);
  for (const request of [ack("https://other.invalid", true), ack(site, null), ack(site, "true")]) {
    check((await handler(request)).status === 400, "invalid acknowledgment");
  }
  const response = await handler(ack(site, false));
  check(response.status === 204 && response.headers.get("Access-Control-Allow-Origin") === site, "receipt response");
  check(calls.length === 1 && calls[0].url === db + "admin_device_test_receipt" && !payloads.length, "receipt only");
  check(await calls[0].text() === JSON.stringify({ p_receipt: id, p_shown: false }), "incorrect receipt");
});

Deno.test("promotion notifications send only the game ID to the player and the inbox ID to the manager", async () => {
  const gameId = "cc345678-3000-4000-8000-123456789abc";
  const deliveries = [
    { ...row(endpoint, "bench"), id: gameId, phone: "fixture-private" },
    { ...row(endpoint + "2", "promotion"), name: "fixture-private" },
  ];
  const { handler, calls, payloads } = fixture(deliveries);
  check((await handler(post())).status === 204 && calls.length === 3, "missing promotion");
  for (const [i, { id, kind }] of deliveries.entries()) {
    check(payloads[i] === JSON.stringify({ id, kind }), "unsafe notification payload");
    check(calls[i + 1].headers.get("TTL") === "600", "stale promotion notification");
  }
});
