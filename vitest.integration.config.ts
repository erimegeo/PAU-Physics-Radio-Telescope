// Vitest configuration of the integration tests, which run the app's upload and records code
// against a real Supabase instance.
//
//   pnpm test:integration                                  local Supabase (supabase start)
//   RT_ENV=a.env,b.env pnpm test:integration               another Supabase project
//
// The env files supply SUPABASE_URL, SUPABASE_ANON_KEY, SUPABASE_SERVICE_ROLE_KEY and the access
// codes of two regular test accounts (RT_TEST_A_CODE, RT_TEST_B_CODE). The service_role key is
// required because members cannot delete anything; test rows and files are removed with it.

// @ts-expect-error @types/node is not installed
import process from "node:process";
import { defineConfig } from "vitest/config";

const files = (process.env.RT_ENV ?? "supabase/scripts/dev.local.env,supabase/scripts/dev-test.local.env").split(",");
for (const file of files) process.loadEnvFile(file.trim());

export default defineConfig({
  test: {
    include: ["tests/integration/**/*.itest.ts"],
    testTimeout: 60_000,
    hookTimeout: 180_000,
    fileParallelism: false,
  },
});
