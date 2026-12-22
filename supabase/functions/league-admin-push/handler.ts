type Subscription = { endpoint: string; keys: { p256dh: string; auth: string } };
type Delivery = { id: string; kind: string; subscription: Subscription };
type GenerateRequest = (
  subscription: Subscription,
  payload: string,
  options: {
    TTL: number;
    vapidDetails: { subject: string; publicKey: string; privateKey: string };
  },
) => { headers: Record<string, string | number>; body: Uint8Array<ArrayBuffer> };

const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
const timeSensitive = new Set(["opening", "reminder", "promotion", "bench"]);
const kinds = new Set(["member", "player", "booking", "signup", "opening_test", "promotion_test", ...timeSensitive]);
const subject = "https://yarka-football-league.vercel.app/";

async function readToken(req: Request): Promise<string | null> {
  const type = req.headers.get("content-type")?.split(";")[0].trim().toLowerCase();
  if (type !== "application/json" || !req.body) return null;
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
    if (typeof body?.token === "string" && Object.keys(body).length === 1 && uuid.test(body.token)) {
      return body.token;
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
    const token = await readToken(req);
    if (!token) return new Response(null, { status: 400 });

    const base = env("SUPABASE_URL");
    const service = env("SUPABASE_SERVICE_ROLE_KEY");
    const publicKey = env("LEAGUE_PUSH_PUBLIC");
    const privateKey = env("LEAGUE_PUSH_PRIVATE");
    // http_ece's optional debug mode writes key material to the console.
    if (!base || !service || !publicKey || !privateKey || env("ECE_KEYLOG") === "1") {
      return new Response(null, { status: 503 });
    }
    const vapidDetails = { subject, publicKey, privateKey };

    const rpc = (name: string, args: Record<string, string>) =>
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

    async function deliver({ id, kind, subscription }: Delivery) {
      if (
        typeof id !== "string" || !uuid.test(id) || !kinds.has(kind) ||
        typeof subscription?.endpoint !== "string" || !trustedEndpoint(subscription.endpoint)
      ) {
        return false;
      }
      const { endpoint } = subscription;
      // Use the same notification actions as a live event on installed workers.
      const payload = kind.endsWith("_test") ? { id, kind: kind.slice(0, -5), test: true } : { id, kind };
      const details = generate(subscription, JSON.stringify(payload), {
        TTL: timeSensitive.has(payload.kind) ? 600 : 3600, vapidDetails,
      });
      const headers = new Headers();
      for (const [key, value] of Object.entries(details.headers)) headers.set(key, String(value));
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
        return expired.ok;
      }
      return result.ok;
    }

    try {
      const claimed = await rpc("admin_push_claim", { p_token: token });
      if (!claimed.ok) {
        await claimed.body?.cancel();
        return new Response(null, { status: 502 });
      }
      const rows = await claimed.json();
      if (!Array.isArray(rows)) return new Response(null, { status: 502 });
      if (!rows.length) return new Response(null, { status: 403 });
      // One invalid or expired subscription must not prevent delivery to other devices.
      const results = await Promise.allSettled(rows.map(deliver));
      const ok = results.every((result) => result.status === "fulfilled" && result.value);
      return new Response(null, { status: ok ? 204 : 502 });
    } catch {
      return new Response(null, { status: 502 });
    }
  };
}
