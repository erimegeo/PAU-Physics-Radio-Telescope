import type { SupabaseClient } from "@supabase/supabase-js";
import { describe, expect, it } from "vitest";
import { toRow } from "../lib/observation";
import { sampleMeta } from "../lib/observation.fixture";
import { sha256Hex } from "../lib/spectra";
import { downloadSpectraBytes, fetchByIds, invalidateObservation, listTeam, restoreObservation, type RemoteObservation } from "./api";

const USER = "11111111-1111-4111-8111-111111111111";
const ADMIN = "22222222-2222-4222-8222-222222222222";

type Result = { data: unknown; error: unknown };
type Call = { table?: string; select?: string; column?: string; values?: unknown[]; filter?: string };

/** Minimal fake of the PostgREST builder: records calls and answers from `respond`. */
function fakeClient(options: {
  respond?: (call: Call) => Result;
  rpc?: (name: string, args: unknown) => Result;
  download?: (path: string) => Result;
}) {
  const calls: Call[] = [];
  const rpcCalls: { name: string; args: unknown }[] = [];
  const client = {
    from(table: string) {
      const call: Call = { table };
      const builder = {
        select(columns: string) {
          call.select = columns;
          return builder;
        },
        in(column: string, values: unknown[]) {
          call.column = column;
          call.values = values;
          return builder;
        },
        is(column: string, value: unknown) {
          call.filter = `${column} is ${String(value)}`;
          return builder;
        },
        order() {
          return builder;
        },
        range() {
          return builder;
        },
        then(resolve: (value: Result) => unknown) {
          calls.push(call);
          return Promise.resolve(options.respond?.(call) ?? { data: [], error: null }).then(resolve);
        },
      };
      return builder;
    },
    async rpc(name: string, args: unknown) {
      rpcCalls.push({ name, args });
      return options.rpc?.(name, args) ?? { data: null, error: null };
    },
    storage: {
      from() {
        return {
          async download(path: string) {
            return options.download?.(path) ?? { data: null, error: new Error("no file") };
          },
        };
      },
    },
  };
  return { client: client as unknown as SupabaseClient, calls, rpcCalls };
}

function remoteWith(sha256: string): RemoteObservation {
  const meta = sampleMeta({ spectraSha256: sha256 });
  return {
    summary: { ...meta, sha256, bytes: 48 } as never,
    createdBy: USER,
    createdAt: "2026-11-27T20:00:00Z",
    ownerName: "Ada",
    spectraPath: `${USER}/${meta.id}/spectra.f32le`,
    sha256,
    invalidation: null,
  };
}

describe("downloadSpectraBytes", () => {
  const bytes = new Float32Array([1, 2, 3, 4]).buffer;

  it("returns the bytes when the digest matches", async () => {
    const blob = new Blob([bytes]);
    const { client } = fakeClient({ download: () => ({ data: blob, error: null }) });
    const out = await downloadSpectraBytes(client, remoteWith(await sha256Hex(bytes)));
    expect(new Uint8Array(out)).toEqual(new Uint8Array(bytes));
  });

  it("rejects a digest mismatch", async () => {
    const { client } = fakeClient({ download: () => ({ data: new Blob([bytes]), error: null }) });
    await expect(downloadSpectraBytes(client, remoteWith("0".repeat(64)))).rejects.toThrow(/digest/);
  });
});

describe("fetchByIds", () => {
  it("splits 250 ids into three requests and maps the rows", async () => {
    const ids = Array.from({ length: 250 }, (_, index) => `id-${index}`);
    const row = {
      ...toRow(sampleMeta(), USER),
      created_at: "2026-11-27T20:00:00Z",
      owner: { full_name: "Ada" },
      invalidated_at: "2026-11-28T08:00:00Z",
      invalidated_by: ADMIN,
      invalid_reason: "bad pointing",
      invalidator: { full_name: "Grace" },
    };
    const { client, calls } = fakeClient({ respond: (call) => ({ data: call.values?.length === 100 && call.values[0] === "id-0" ? [row] : [], error: null }) });
    const found = await fetchByIds(client, ids);
    expect(calls.map((call) => call.values?.length)).toEqual([100, 100, 50]);
    expect(found).toHaveLength(1);
    expect(found[0].sha256).toBe("a".repeat(64));
    expect(found[0].invalidation).toEqual({ at: "2026-11-28T08:00:00Z", by: ADMIN, byName: "Grace", reason: "bad pointing" });
  });

  it("maps a valid row to no invalidation", async () => {
    const row = { ...toRow(sampleMeta(), USER), created_at: "t", owner: null, invalidated_at: null, invalidated_by: null, invalid_reason: null, invalidator: null };
    const { client } = fakeClient({ respond: () => ({ data: [row], error: null }) });
    const [remote] = await fetchByIds(client, ["x"]);
    expect(remote.invalidation).toBeNull();
  });

  it("makes no request for an empty list", async () => {
    const { client, calls } = fakeClient({});
    expect(await fetchByIds(client, [])).toEqual([]);
    expect(calls).toHaveLength(0);
  });
});

describe("invalidateObservation and restoreObservation", () => {
  it("calls the rpc with the trimmed reason", async () => {
    const { client, rpcCalls } = fakeClient({});
    await invalidateObservation(client, "o1", "  wrong dish  ");
    expect(rpcCalls).toEqual([{ name: "invalidate_observation", args: { observation_id: "o1", reason: "wrong dish" } }]);
  });

  it("rejects an empty or too long reason before calling the rpc", async () => {
    const { client, rpcCalls } = fakeClient({});
    await expect(invalidateObservation(client, "o1", "   ")).rejects.toThrow(/reason/i);
    await expect(invalidateObservation(client, "o1", "x".repeat(501))).rejects.toThrow(/500/);
    await invalidateObservation(client, "o1", "x".repeat(500));
    expect(rpcCalls).toHaveLength(1);
  });

  it("throws the rpc error", async () => {
    const { client } = fakeClient({ rpc: () => ({ data: null, error: new Error("permission denied") }) });
    await expect(invalidateObservation(client, "o1", "r")).rejects.toThrow("permission denied");
    await expect(restoreObservation(client, "o1")).rejects.toThrow("permission denied");
  });

  it("restores through the rpc", async () => {
    const { client, rpcCalls } = fakeClient({});
    await restoreObservation(client, "o1");
    expect(rpcCalls).toEqual([{ name: "restore_observation", args: { observation_id: "o1" } }]);
  });
});

describe("listTeam", () => {
  it("counts only valid observations per member and orders by name", async () => {
    const { client, calls } = fakeClient({
      respond: (call) =>
        call.table === "profiles"
          ? {
              data: [
                { id: ADMIN, full_name: "Zed", role: "admin" },
                { id: USER, full_name: "Ada", role: "member" },
                { id: "3", full_name: "Mia", role: "member" },
              ],
              error: null,
            }
          : { data: [{ created_by: USER }, { created_by: USER }, { created_by: ADMIN }], error: null },
    });
    const team = await listTeam(client);
    expect(team).toEqual([
      { id: USER, fullName: "Ada", role: "member", validObservations: 2 },
      { id: "3", fullName: "Mia", role: "member", validObservations: 0 },
      { id: ADMIN, fullName: "Zed", role: "admin", validObservations: 1 },
    ]);
    expect(calls.find((call) => call.table === "observations")?.filter).toBe("invalidated_at is null");
  });
});
