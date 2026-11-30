/// <reference types="vite/client" />

interface ImportMetaEnv {
  /** URL of the shared database (Supabase). */
  readonly VITE_SUPABASE_URL?: string;
  /** Supabase `anon` key. It may be public; access rules protect the data. */
  readonly VITE_SUPABASE_ANON_KEY?: string;
}

interface ImportMeta {
  readonly env: ImportMetaEnv;
}
