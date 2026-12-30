// A new player has no Auth session. The one-time device proof and the two
// server-only checks around GoTrue authorize this exchange.
const site = "https://yarka-football-league.vercel.app";
const loopback = /^https?:\/\/(?:localhost|127\.0\.0\.1|\[::1\])(?::\d{1,5})?$/;
const uuid = (value: unknown): value is string =>
  typeof value === "string" && /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(value);
const present = (value: unknown): value is string => typeof value === "string" && value.length > 0;

type Activation = { club: number; ticket: string; phone: string };

async function readActivation(req: Request): Promise<Activation | null> {
  if (!req.body || req.headers.get("content-type")?.split(";")[0].trim().toLowerCase() !== "application/json") {
    return null;
  }
  const data = new Uint8Array(512);
  let length = 0;
  const reader = req.body.getReader();
  const timeout = setTimeout(() => reader.cancel().catch(() => {}), 4000);
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      if (length + value.length > data.length) {
        await reader.cancel();
        return null;
      }
      data.set(value, length);
      length += value.length;
    }
    const input = JSON.parse(new TextDecoder().decode(data.subarray(0, length)));
    if (
      !input || Object.keys(input).length !== 3 || !uuid(input.ticket) ||
      !Number.isSafeInteger(input.club) || input.club < 1 || input.club > 999999999999999 ||
      typeof input.phone !== "string" || !/^\+?[0-9 ().-]{9,28}$/.test(input.phone)
    ) return null;
    const phone = input.phone.replace(/\D/g, "").replace(/^972/, "0");
    return /^\d{9,15}$/.test(phone) ? { club: input.club, ticket: input.ticket, phone } : null;
  } catch {
    return null;
  } finally {
    clearTimeout(timeout);
    reader.releaseLock();
  }
}

export function createDeviceHandler(env: (key: string) => string | undefined, send: typeof fetch) {
  return async (req: Request): Promise<Response> => {
    const origin = req.headers.get("origin") || "";
    const headers = new Headers({ "Cache-Control": "no-store", "Vary": "Origin" });
    const reject = (status: number) => new Response(null, { status, headers });
    if (origin !== site && !loopback.test(origin)) return reject(403);
    headers.set("Access-Control-Allow-Origin", origin);
    headers.set("Access-Control-Allow-Headers", "authorization, apikey, content-type, x-client-info");
    headers.set("Access-Control-Allow-Methods", "POST, OPTIONS");
    if (req.method === "OPTIONS") return new Response(null, { status: 204, headers });
    if (req.method !== "POST") return reject(405);
    const input = await readActivation(req);
    if (!input) return reject(400);
    const base = env("SUPABASE_URL");
    const service = env("SUPABASE_SERVICE_ROLE_KEY");
    const anon = env("SUPABASE_ANON_KEY");
    if (!base || !service || !anon || service === anon) return reject(503);

    const deadline = AbortSignal.timeout(12000);
    const post = async (
      path: string,
      body: Record<string, unknown>,
      key: string,
      bearer = key,
    ) => {
      const result = await send(new URL(path, base), {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-client-info": "yarka-club/" + input.club,
          apikey: key,
          Authorization: "Bearer " + bearer,
        },
        body: JSON.stringify(body),
        redirect: "error",
        signal: deadline,
      });
      if (!result.ok) {
        await result.body?.cancel();
        if (result.status >= 500 || result.status === 429) throw new Error();
        return null;
      }
      return result.json();
    };

    let temporaryToken: string | undefined;
    try {
      const grant = await post("/rest/v1/rpc/club_device_begin", {
        p_club: input.club, p_ticket: input.ticket, p_phone: input.phone,
      }, service);
      if (!uuid(grant?.grant) || !uuid(grant.account) ||
        (grant.auth_id !== null && !uuid(grant.auth_id))) return reject(403);

      // A random, internal GoTrue handle, unrelated to the phone number.
      // generate_link returns a server-only verification token without mailing it.
      const alias = "club-" + grant.account + "@device.yarka.invalid";
      const link = await post("/auth/v1/admin/generate_link", { type: "magiclink", email: alias }, service);
      if (!uuid(link?.id) || link.email !== alias || !present(link.hashed_token) ||
        !["signup", "magiclink"].includes(link.verification_type) ||
        (grant.auth_id !== null && grant.auth_id !== link.id)) return reject(403);

      // The first activation can produce a signup verification. Every
      // verification and the final membership check use unprivileged clients.
      const session = await post("/auth/v1/verify", {
        type: link.verification_type, token_hash: link.hashed_token,
      }, anon);
      if (!present(session?.access_token)) return reject(403);
      temporaryToken = session.access_token;
      if (!present(session.refresh_token) || session.user?.id !== link.id ||
        session.user?.email !== alias) return reject(403);
      const active = await post("/rest/v1/rpc/club_device_finish", {
        p_grant: grant.grant,
      }, anon, temporaryToken);
      if (active !== true) return reject(403);
      const response = Response.json({
        access_token: temporaryToken, refresh_token: session.refresh_token,
      }, { headers });
      temporaryToken = undefined;
      return response;
    } catch {
      // Never log or forward upstream payloads, identifiers, or credentials.
      return reject(503);
    } finally {
      // If the owner revoked an invitation mid-activation, discard only
      // this unfinished login, preserving other authorized devices.
      if (temporaryToken) {
        try {
          const res = await send(new URL("/auth/v1/logout?scope=local", base), {
            method: "POST", headers: { apikey: anon, Authorization: "Bearer " + temporaryToken },
            signal: AbortSignal.timeout(2000), redirect: "error",
          });
          await res.body?.cancel();
        } catch { /* The unmatched session stays private. */ }
      }
    }
  };
}
