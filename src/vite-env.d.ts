/// <reference types="vite/client" />

interface ImportMetaEnv {
  /** URL of the shared database (Supabase). */
  readonly VITE_SUPABASE_URL?: string;
  /** Supabase `anon` key. Public by design; access is enforced by the database policies. */
  readonly VITE_SUPABASE_ANON_KEY?: string;
}

interface ImportMeta {
  readonly env: ImportMetaEnv;
}
