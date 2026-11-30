/**
 * Supabase client for the shared database; all remote traffic from the interface passes through it.
 * URL and `anon` key are taken from environment variables at build time (`.env.example`).
 */

import { createClient, type SupabaseClient } from "@supabase/supabase-js";

const url = import.meta.env.VITE_SUPABASE_URL?.trim();
const anonKey = import.meta.env.VITE_SUPABASE_ANON_KEY?.trim();

/** `null` without configuration; sign-in, upload and the team's observations are then disabled. */
export const supabase: SupabaseClient | null =
  url && anonKey
    ? createClient(url, anonKey, {
        auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: false, storageKey: "rt-auth" },
      })
    : null;

/** Server host name, for display. */
export const serverHost: string | null = url ? new URL(url).host : null;

/** Server origin (scheme, host and port), recorded in upload marks; `null` without configuration. */
export const serverOrigin: string | null = url ? new URL(url).origin : null;
