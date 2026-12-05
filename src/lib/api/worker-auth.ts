// Headers for the app's authenticated calls to the Worker (/api/copilotkit, /api/documents/:id/read for PRO-193):
// the user's session token and the anon key, so the Worker can call Supabase as that user (RLS applies).

import { supabase, SUPABASE_ANON_KEY } from '@/lib/supabase';

/** The user's session token and the anon key, so the Worker can check who is asking. Empty when signed out. */
export async function authHeaders(): Promise<Record<string, string>> {
  const { data } = await supabase.auth.getSession();
  const token = data.session?.access_token;
  return token ? { Authorization: `Bearer ${token}`, 'X-Supabase-Apikey': SUPABASE_ANON_KEY } : {};
}
