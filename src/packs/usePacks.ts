/**
 * Data pack state: installed packs, the server's active packs and the actions on them. The server is
 * checked every 60 s and on window focus, like the observation sync. Without a Supabase client, a
 * signed-in member, a connection or the `data_packs` table the server side stays empty without a message.
 */

import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import { describeError } from "../auth/messages";
import { useAuth } from "../auth/session";
import { insideTauri } from "../lib/api";
import { useRecorder } from "../observe/recorder";
import { supabase } from "../lib/supabase";
import { packsDownloadCancel, packsInstallFile, packsList, packsRemove, type InstalledPack } from "./api";
import { downloadPack, fetchServerPacks, hasDataUpdate, mergePacks, type PackRow, type ServerPack } from "./packs";

const CHECK_INTERVAL_MS = 60_000;
const CANCELLED_NOTE = "Download cancelled. The next install continues where it stopped.";

/** Updater that sets entry `name` to `text`, or deletes it for `null`. */
const entry = (name: string, text: string | null) => (current: Record<string, string>) => {
  const next = { ...current };
  if (text === null) delete next[name];
  else next[name] = text;
  return next;
};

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
  /** Per pack name: "Downloading…", "Downloading… 42 %" or "Installing…". */
  busy: Record<string, string>;
  /** Per pack name: last failure of install or remove. */
  errors: Record<string, string>;
  /** Per pack name: a neutral note, such as a cancelled download. */
  notes: Record<string, string>;
  /** Result of the last "Import from file…". */
  importNote: { kind: "ok" | "error"; text: string } | null;
  /** "Import from file…" is running (the dialog, then the copy). */
  importing: boolean;
  install(row: PackRow): Promise<void>;
  /** Stops a download; what has arrived is kept and the next install continues from it. */
  cancel(name: string): Promise<void>;
  remove(name: string): Promise<void>;
  /** Asks for a pack file and installs it. */
  importFile(): Promise<void>;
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
  const [notes, setNotes] = useState<Record<string, string>>({});
  const [importNote, setImportNote] = useState<Packs["importNote"]>(null);
  const [importing, setImporting] = useState(false);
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

  const setState = (name: string, text: string | null) => alive.current && setBusy(entry(name, text));
  const setError = (name: string, text: string | null) => alive.current && setErrors(entry(name, text));
  const setNote = (name: string, text: string | null) => alive.current && setNotes(entry(name, text));

  const install = useCallback(
    async (row: PackRow) => {
      const remote = row.server;
      if (!client || !remote || recording) return;
      setError(row.name, null);
      setNote(row.name, null);
      setImportNote(null);
      setState(row.name, "Downloading…");
      try {
        if (await downloadPack(client, remote, (text) => setState(row.name, text))) await refreshLocal();
        else setNote(row.name, CANCELLED_NOTE);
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
      setNote(name, null);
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

  const importFile = useCallback(async () => {
    if (recording) return;
    setImportNote(null);
    setImporting(true);
    try {
      const pack = await packsInstallFile();
      if (!pack) return; // the dialog was cancelled
      await refreshLocal();
      if (alive.current) setImportNote({ kind: "ok", text: `Installed ${pack.name} version ${pack.version}.` });
    } catch (failure) {
      if (alive.current) setImportNote({ kind: "error", text: describeError(failure) });
    } finally {
      if (alive.current) setImporting(false);
    }
  }, [recording, refreshLocal]);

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
    notes,
    importNote,
    importing,
    install,
    cancel: packsDownloadCancel,
    remove,
    importFile,
  };
}
