/**
 * Data pack state: installed packs, the server's active packs and the actions on them. The server is
 * checked every 60 s and on window focus, like the observation sync. Without a Supabase client, a
 * signed-in member, a connection or the `data_packs` table the server side stays empty without a message.
 */

import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import { describeError } from "../auth/messages";
import { useAuth } from "../auth/session";
import { insideTauri } from "../lib/api";
import { sha256Hex } from "../lib/spectra";
import { useRecorder } from "../observe/recorder";
import { supabase } from "../lib/supabase";
import { packsInstall, packsList, packsRemove, type InstalledPack } from "./api";
import { fetchServerPacks, hasDataUpdate, mergePacks, parsePackFile, type PackRow, type ServerPack } from "./packs";

const CHECK_INTERVAL_MS = 60_000;
const BUCKET = "data-packs";

export type Packs = {
  rows: PackRow[];
  /** An installed pack has a newer active version on the server. */
  dataUpdate: boolean;
  /** Both lists have been read once (or failed); until then `rows` may lack packs. */
  listed: boolean;
  /** Packs are installed through the desktop app only. */
  canInstall: boolean;
  /** An observation is recording; the Rust side refuses pack changes then. */
  recording: boolean;
  /** Failure of the server query other than "table missing" or "offline". */
  serverError: string | null;
  /** Failure of reading the installed list. */
  localError: string | null;
  /** Per pack name: "Downloading…" or "Installing…". */
  busy: Record<string, string>;
  /** Per pack name: last failure of install or remove. */
  errors: Record<string, string>;
  /** Result of the last "Import from file…". */
  importNote: { kind: "ok" | "error"; text: string } | null;
  install(row: PackRow): Promise<void>;
  remove(name: string): Promise<void>;
  importFile(file: File): Promise<void>;
};

export const PacksContext = createContext<Packs | null>(null);

export function usePacksContext(): Packs {
  const packs = useContext(PacksContext);
  if (!packs) throw new Error("PacksContext is missing.");
  return packs;
}

export function usePacks(): Packs {
  const auth = useAuth();
  const client = supabase;
  const online = client !== null && auth.status === "signedIn";
  const canInstall = insideTauri();
  const recording = useRecorder().recording !== null;

  const [installed, setInstalled] = useState<InstalledPack[]>([]);
  const [server, setServer] = useState<ServerPack[]>([]);
  const [serverError, setServerError] = useState<string | null>(null);
  const [localError, setLocalError] = useState<string | null>(null);
  const [busy, setBusy] = useState<Record<string, string>>({});
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [importNote, setImportNote] = useState<Packs["importNote"]>(null);
  const [listed, setListed] = useState(false);
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);

  const refreshLocal = useCallback(async () => {
    if (!canInstall) return;
    try {
      const list = await packsList();
      if (!alive.current) return;
      setInstalled(list);
      setLocalError(null);
    } catch (failure) {
      if (alive.current) setLocalError(describeError(failure));
    }
  }, [canInstall]);

  const refreshServer = useCallback(async () => {
    if (!client || !online) {
      setServer([]);
      setServerError(null);
      return;
    }
    try {
      const list = await fetchServerPacks(client);
      if (!alive.current) return;
      setServer(list);
      setServerError(null);
    } catch (failure) {
      if (alive.current) setServerError(describeError(failure));
    }
  }, [client, online]);

  useEffect(() => {
    // Neither refresh rejects: each keeps its failure for the page.
    void Promise.all([refreshLocal(), refreshServer()]).then(() => alive.current && setListed(true));
    if (!online) return;
    const timer = setInterval(() => void refreshServer(), CHECK_INTERVAL_MS);
    const onFocus = () => void refreshServer();
    window.addEventListener("focus", onFocus);
    return () => {
      clearInterval(timer);
      window.removeEventListener("focus", onFocus);
    };
  }, [online, refreshLocal, refreshServer]);

  const setState = (name: string, text: string | null) =>
    alive.current &&
    setBusy((current) => {
      const next = { ...current };
      if (text === null) delete next[name];
      else next[name] = text;
      return next;
    });
  const setError = (name: string, text: string | null) =>
    alive.current &&
    setErrors((current) => {
      const next = { ...current };
      if (text === null) delete next[name];
      else next[name] = text;
      return next;
    });

  const install = useCallback(
    async (row: PackRow) => {
      const remote = row.server;
      if (!client || !remote || recording) return;
      setError(row.name, null);
      setImportNote(null);
      setState(row.name, "Downloading…");
      try {
        const { data, error } = await client.storage.from(BUCKET).download(remote.storagePath);
        if (error || !data) throw error ?? new Error("The download returned no data.");
        const bytes = await data.arrayBuffer();
        setState(row.name, "Installing…");
        // The Rust side checks the SHA-256 against the server's value and keeps the old pack on failure.
        await packsInstall({ name: remote.name, version: remote.version, sha256: remote.sha256 }, bytes);
        await refreshLocal();
      } catch (failure) {
        setError(row.name, describeError(failure));
      } finally {
        setState(row.name, null);
      }
    },
    [client, recording, refreshLocal],
  );

  const remove = useCallback(
    async (name: string) => {
      setError(name, null);
      setImportNote(null);
      try {
        await packsRemove(name);
        await refreshLocal();
      } catch (failure) {
        setError(name, describeError(failure));
      }
    },
    [refreshLocal],
  );

  const importFile = useCallback(
    async (file: File) => {
      if (recording) return;
      setImportNote(null);
      try {
        const bytes = await file.arrayBuffer();
        const { name, version } = parsePackFile(bytes);
        const sha256 = await sha256Hex(bytes);
        await packsInstall({ name, version, sha256 }, bytes);
        await refreshLocal();
        if (alive.current) setImportNote({ kind: "ok", text: `Installed ${name} version ${version}.` });
      } catch (failure) {
        if (alive.current) setImportNote({ kind: "error", text: describeError(failure) });
      }
    },
    [recording, refreshLocal],
  );

  const rows = useMemo(() => mergePacks(installed, server), [installed, server]);
  return {
    rows,
    dataUpdate: hasDataUpdate(rows),
    listed,
    canInstall,
    recording,
    serverError,
    localError,
    busy,
    errors,
    importNote,
    install,
    remove,
    importFile,
  };
}
