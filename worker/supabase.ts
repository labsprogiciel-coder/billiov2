// Supabase from the Worker, with plain fetch (no supabase-js).
//
// The browser sends its session as `Authorization: Bearer <access token>` and the public anon key as
// `X-Supabase-Apikey` (the Worker has no anon key of its own). Calls made with these USER headers go through
// RLS and the storage policies; the service role key is kept for SECURITY DEFINER functions granted to
// service_role only (PRO-193: apply_document_reading).

export interface SupabaseEnv {
  /** Public Supabase project URL (wrangler.toml [vars]) */
  SUPABASE_URL: string;
  /** Secret: Supabase service role key, for the server-side functions only */
  SUPABASE_SERVICE_ROLE_KEY?: string;
}

/** The headers to call Supabase as the signed-in user, or null when the request does not carry a session. */
export function userHeaders(request: Request): { Authorization: string; apikey: string } | null {
  const auth = request.headers.get('Authorization');
  const apikey = request.headers.get('X-Supabase-Apikey');
  if (!auth?.startsWith('Bearer ') || !apikey) return null;
  return { Authorization: auth, apikey };
}

/** The signed-in Supabase user, or null. The browser sends its session token and the public anon key. */
export async function supabaseUser(request: Request, env: { SUPABASE_URL: string }): Promise<{ id: string } | null> {
  const auth = request.headers.get('Authorization');
  const apikey = request.headers.get('X-Supabase-Apikey');
  if (!auth?.startsWith('Bearer ') || !apikey || !env.SUPABASE_URL) return null;
  try {
    const res = await fetch(`${env.SUPABASE_URL}/auth/v1/user`, { headers: { Authorization: auth, apikey } });
    if (!res.ok) return null;
    const user = await res.json() as { id?: string };
    return user.id ? { id: user.id } : null;
  } catch (err) {
    // Supabase unreachable: refuse rather than fail open
    console.error('[assistant] session check failed', err);
    return null;
  }
}

/** Calls a database function with the service role key. Throws `supabase <fn>: <status> <text>` on failure. */
export async function serviceRpc<T>(env: SupabaseEnv, fn: string, args: Record<string, unknown>): Promise<T> {
  const key = env.SUPABASE_SERVICE_ROLE_KEY;
  if (!key) throw new Error(`supabase ${fn}: no service role key`);
  const res = await fetch(`${env.SUPABASE_URL}/rest/v1/rpc/${fn}`, {
    method: 'POST',
    headers: { apikey: key, Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(args),
  });
  if (!res.ok) throw new Error(`supabase ${fn}: ${res.status} ${(await res.text()).slice(0, 200)}`);
  const text = await res.text();
  return (text ? JSON.parse(text) : null) as T;
}
