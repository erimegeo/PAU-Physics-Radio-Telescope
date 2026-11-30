import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
// @ts-expect-error type error without @types/node package
import process from "node:process";
const host = process.env.TAURI_DEV_HOST;

// https://vite.dev/config/
export default defineConfig(() => ({
  plugins: [react()],

  // The app is loaded from disk, so a single large chunk does not slow down startup.
  build: { chunkSizeWarningLimit: 900 },

  // Options for the Tauri CLI. The screen is not cleared, so Rust compiler errors stay visible.
  clearScreen: false,
  // Tauri expects the dev server on a fixed port; startup fails if the port is taken.
  server: {
    port: 1420,
    strictPort: true,
    // The dev server serves any file under the project root; key files and access-code lists are denied.
    fs: {
      deny: [".env", ".env.*", "*.{crt,pem}", "**/.git/**", "**/*.local.*", "**/access-codes*", "supabase/.temp/**"],
    },
    host: host || false,
    hmr: host
      ? {
          protocol: "ws",
          host,
          port: 1421,
        }
      : undefined,
    watch: {
      // src-tauri is watched by the Tauri CLI, not by Vite.
      ignored: ["**/src-tauri/**"],
    },
  },
}));
