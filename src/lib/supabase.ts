/**
 * Client for the shared database. All traffic with Supabase goes from the interface through this client.
 * The URL and the `anon` key are read from environment variables at build time (`.env.example`).
 */

import { createClient, type SupabaseClient } from "@supabase/supabase-js";

const url = import.meta.env.VITE_SUPABASE_URL?.trim();
const anonKey = import.meta.env.VITE_SUPABASE_ANON_KEY?.trim();

/** `null` if the configuration is missing: sign-in, upload and shared records stay disabled. */
export const supabase: SupabaseClient | null =
  url && anonKey
    ? createClient(url, anonKey, {
        auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: false, storageKey: "rt-auth" },
      })
    : null;

/** Server host, for display to the user. */
export const serverHost: string | null = url ? new URL(url).host : null;
