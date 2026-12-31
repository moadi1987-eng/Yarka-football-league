type Subscription = { endpoint: string; keys: { p256dh: string; auth: string } };
type FieldRequest = {
  club: string; club_id: number; date: string | null; weekday: number; start: string; end: string;
};
type Delivery = { id: string; kind: string; subscription: Subscription; field_request?: FieldRequest };
type GenerateRequest = (
  subscription: Subscription,
  payload: string,
  options: {
    TTL: number;
    vapidDetails: { subject: string; publicKey: string; privateKey: string };
  },
) => { headers: Record<string, string | number>; body: Uint8Array<ArrayBuffer> };

const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
const timeSensitive = new Set(["opening", "reminder", "report", "promotion", "bench", "confirmation_due", "attendance_due"]);
// Keep installed workers able to show and open the alert before their next update.
const managerActivities = new Map([
  ["bench_signup", "signup"],
  ["withdrawal", "signup"],
  ["bench_withdrawal", "signup"],
  ["replacement", "promotion"],
  ["field_request", "booking"],
  ["field_approved", "booking"],
  ["field_rejected", "booking"],
]);
const kinds = new Set([
  "member", "player", "booking", "signup", "opening_test", "promotion_test",
  ...timeSensitive, ...managerActivities.keys(),
]);
const subject = "https://yarka-football-league.vercel.app/";

type Input = { token: string; probe: boolean } | { receipt: string; shown: boolean };

// The club and slot are visible on the lock screen. Never forward the rest
// of the claim, including any free-form title, requester or contact details.
function bookingSlot(details?: FieldRequest): FieldRequest | undefined {
  if (!details) return;
  const { club, club_id, date, weekday, start, end } = details;
  const time = /^(?:[01]\d|2[0-3]):[0-5]\d$/;
  if (
    typeof club !== "string" || !club.trim() || [...club].length > 60 ||
    /[\p{Cc}\u202a-\u202e\u2066-\u2069]/u.test(club) ||
    !Number.isSafeInteger(club_id) || club_id < 1 || club_id >= 1e15 ||
    !Number.isInteger(weekday) || weekday < 0 || weekday > 6 ||
    typeof start !== "string" || typeof end !== "string" || !time.test(start) || !time.test(end) || start >= end
  ) return;
  if (date !== null) {
    if (typeof date !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(date)) return;
    const day = new Date(date);
    if (!Number.isFinite(day.getTime()) || day.toISOString().slice(0, 10) !== date) return;
  }
  return { club, club_id, date, weekday, start, end };
}

async function readInput(req: Request): Promise<Input | null> {
  const type = req.headers.get("content-type")?.split(";")[0].trim().toLowerCase();
  if ((type !== "application/json" && type !== "text/plain") || !req.body) return null;
  // The public webhook only needs room for one UUID, even with a chunked body.
  const bytes = new Uint8Array(512);
  let length = 0;
  try {
    for await (const chunk of req.body) {
      if (length + chunk.length > bytes.length) return null;
      bytes.set(chunk, length);
      length += chunk.length;
    }
    const body = JSON.parse(new TextDecoder().decode(bytes.subarray(0, length)));
    if (type === "text/plain") {
      // The worker can acknowledge one test without sending credentials.
      if (req.headers.get("origin") === new URL(subject).origin && typeof body?.receipt === "string" &&
        uuid.test(body.receipt) && typeof body.shown === "boolean" && Object.keys(body).length === 2) {
        return { receipt: body.receipt, shown: body.shown };
      }
      return null;
    }
    const token = body?.token ?? body?.probe;
    if (typeof token === "string" && Object.keys(body).length === 1 && uuid.test(token)) {
      return { token, probe: body.probe !== undefined };
    }
  } catch {
    // Invalid or interrupted requests never reach the one-time claim.
  }
  return null;
}

function trustedEndpoint(endpoint: string): boolean {
  const url = new URL(endpoint);
  if (url.protocol !== "https:" || url.port || url.username || url.password || url.hash) return false;
  const host = url.hostname;
  return host === "fcm.googleapis.com" ||
    host === "updates.push.services.mozilla.com" || host.endsWith(".updates.push.services.mozilla.com") ||
    host === "push.apple.com" || host.endsWith(".push.apple.com") ||
    host.endsWith(".notify.windows.com");
}

export function createPushHandler(
  env: (key: string) => string | undefined,
  send: typeof fetch,
  generate: GenerateRequest,
) {
  return async (req: Request): Promise<Response> => {
    if (req.method !== "POST") return new Response(null, { status: 405, headers: { Allow: "POST" } });
    const input = await readInput(req);
    if (!input) return new Response(null, { status: 400 });

    const base = env("SUPABASE_URL");
    const service = env("SUPABASE_SERVICE_ROLE_KEY");
    const publicKey = env("LEAGUE_PUSH_PUBLIC");
    const privateKey = env("LEAGUE_PUSH_PRIVATE");
    // http_ece's optional debug mode writes key material to the console.
    if (!base || !service || !publicKey || !privateKey || env("ECE_KEYLOG") === "1") {
      return new Response(null, { status: 503 });
    }
    const vapidDetails = { subject, publicKey, privateKey };

    const rpc = (name: string, args: Record<string, string | boolean>) =>
      send(new URL("/rest/v1/rpc/" + name, base), {
        method: "POST",
        headers: {
          apikey: service,
          Authorization: "Bearer " + service,
          "Content-Type": "application/json",
        },
        body: JSON.stringify(args),
        redirect: "error",
        signal: AbortSignal.timeout(8000),
      });

    async function deliver({ id, kind, subscription, field_request }: Delivery, receipt?: string) {
      if (
        typeof id !== "string" || !uuid.test(id) || !kinds.has(kind) ||
        typeof subscription?.endpoint !== "string" || !trustedEndpoint(subscription.endpoint)
      ) {
        return false;
      }
      const { endpoint } = subscription;
      // Use the same notification actions as a live event on installed workers.
      const compatibleKind = managerActivities.get(kind);
      const slot = compatibleKind === "booking" ? bookingSlot(field_request) : undefined;
      if (compatibleKind === "booking" && !slot) return false;
      const payload = compatibleKind
        ? { id, kind: compatibleKind, activity: kind, field_request: slot }
        : kind.endsWith("_test") ? { id, kind: kind.slice(0, -5), test: true, receipt } : { id, kind };
      const details = generate(subscription, JSON.stringify(payload), {
        TTL: receipt ? 90 : timeSensitive.has(payload.kind) ? 600 : 3600, vapidDetails,
      });
      const headers = new Headers();
      for (const [key, value] of Object.entries(details.headers)) headers.set(key, String(value));
      if (timeSensitive.has(payload.kind) || payload.kind === "signup" || slot) headers.set("Urgency", "high");
      const result = await send(endpoint, {
        method: "POST",
        headers,
        body: details.body,
        redirect: "error",
        signal: AbortSignal.timeout(8000),
      });
      await result.body?.cancel();
      if (result.status === 410 || result.status === 404) {
        const expired = await rpc("admin_push_expire", { p_endpoint: endpoint });
        await expired.body?.cancel();
        return !receipt && expired.ok;
      }
      return result.ok;
    }

    try {
      if ("receipt" in input) {
        const outcome = await rpc("admin_device_test_receipt", { p_receipt: input.receipt, p_shown: input.shown });
        await outcome.body?.cancel();
        return new Response(null, { status: outcome.ok ? 204 : 502, headers: {
          "Access-Control-Allow-Origin": new URL(subject).origin,
        } });
      }
      const claimed = await rpc(input.probe ? "admin_device_test_claim" : "admin_push_claim", { p_token: input.token });
      if (!claimed.ok) {
        await claimed.body?.cancel();
        return new Response(null, { status: 502 });
      }
      const rows = await claimed.json();
      if (!Array.isArray(rows)) return new Response(null, { status: 502 });
      if (!rows.length) return new Response(null, { status: 403 });
      if (input.probe) {
        const [row] = rows;
        if (rows.length !== 1 || row?.kind !== "promotion_test" ||
          typeof row.receipt !== "string" || !uuid.test(row.receipt)) return new Response(null, { status: 502 });
        const accepted = await deliver(row, row.receipt).catch(() => false);
        const saved = await rpc("admin_device_test_result", { p_receipt: row.receipt, p_accepted: accepted });
        await saved.body?.cancel();
        return new Response(null, { status: saved.ok && accepted ? 204 : 502 });
      }
      // One invalid or expired subscription must not prevent delivery to other devices.
      const results = await Promise.allSettled(rows.map(row => deliver(row)));
      const ok = results.every((result) => result.status === "fulfilled" && result.value);
      return new Response(null, { status: ok ? 204 : 502 });
    } catch {
      return new Response(null, { status: 502 });
    }
  };
}
