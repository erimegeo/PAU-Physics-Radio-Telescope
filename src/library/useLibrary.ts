/**
 * Library state for the Dashboard: local observations, the cloud rows loaded so far, and the team.
 * All operations run through one queue, so sync, upload and download never overlap. Without a
 * server configuration or a signed-in member only local observations are listed.
 */

import type { SupabaseClient } from "@supabase/supabase-js";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { describeError } from "../auth/messages";
import { useAuth } from "../auth/session";
import { serverOrigin, supabase } from "../lib/supabase";
import {
  observeClearUploaded,
  observeImport,
  observeListLocal,
  observeMarkUploaded,
  observeUpdateText,
  type LocalObservation,
} from "../observe/api";
import { appUploadDeps } from "../observe/upload";
import {
  cursorOf,
  downloadSpectraBytes,
  fetchByIds,
  fetchRow,
  listObservations,
  listTeam,
  type RemoteObservation,
  type TeamMember,
} from "../records/api";
import { mergeLibrary, mergePages, type LibraryEntry } from "./merge";
import {
  cloudNotice as noticeOf,
  downloadEntry,
  OperationQueue,
  operationBlock,
  SessionGeneration,
  syncMetadata,
  uploadAll,
  uploadOne,
  type SyncDeps,
  type UploadSummary,
} from "./sync";

const SYNC_INTERVAL_MS = 60_000;
const PAGE_SIZE = 50;
const LOCAL_ONLY = "No server is configured.";
const SIGNED_OUT = "Sign in to upload and see the team's observations.";
const DAMAGED_COPY = "A damaged copy of this observation is on this computer; delete its folder before downloading.";

export type Library = {
  /** `null` until the first load. */
  entries: LibraryEntry[] | null;
  team: TeamMember[] | null;
  hasMore: boolean;
  /** Last failure of a refresh or of loading more; cleared by the next success. */
  error: string | null;
  /** Why the cloud is not shown (offline or refused by the server); cleared by the next successful fetch. */
  cloudNotice: string | null;
  /** Ids of local observation folders that could not be read and are not listed. */
  unreadable: string[];
  refresh(): Promise<void>;
  loadMore(): Promise<void>;
  busyIds: Set<string>;
  download(id: string): Promise<string | null>;
  upload(id: string): Promise<string | null>;
  uploadAll(onProgress?: (done: number, total: number) => void): Promise<UploadSummary | string>;
  /** Runs an operation in the queue shared with sync, upload and download. */
  run<T>(operation: () => Promise<T>): Promise<T>;
};

function appSyncDeps(client: SupabaseClient): SyncDeps {
  return {
    clearUploaded: observeClearUploaded,
    updateText: observeUpdateText,
    markUploaded: observeMarkUploaded,
    importObservation: observeImport,
    fetchRow: (id) => fetchRow(client, id),
    downloadBytes: (remote) => downloadSpectraBytes(client, remote),
    upload: appUploadDeps(client, serverOrigin),
  };
}

export function useLibrary(): Library {
  const auth = useAuth();
  const client = supabase;
  const userId = auth.status === "signedIn" ? auth.userId : null;
  const online = client !== null && userId !== null;

  const [local, setLocal] = useState<LocalObservation[] | null>(null);
  const [remotePage, setRemotePage] = useState<RemoteObservation[] | null>(null);
  const [remoteForLocal, setRemoteForLocal] = useState<RemoteObservation[] | null>(null);
  const [team, setTeam] = useState<TeamMember[] | null>(null);
  const [hasMore, setHasMore] = useState(false);
  const [busyIds, setBusyIds] = useState<Set<string>>(() => new Set());
  const [error, setError] = useState<string | null>(null);
  const [cloudNotice, setCloudNotice] = useState<string | null>(null);
  const [unreadable, setUnreadable] = useState<string[]>([]);

  const queue = useRef(new OperationQueue()).current;
  const session = useRef(new SessionGeneration()).current;
  /** Latest merged list, read by operations that run later than the render that created them. */
  const latest = useRef<LibraryEntry[]>([]);
  const pageRef = useRef<RemoteObservation[] | null>(null);
  const unreadableRef = useRef<string[]>([]);
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);

  const deps = useMemo(() => (client ? appSyncDeps(client) : null), [client]);

  const entries = useMemo(
    () =>
      local === null ? null : mergeLibrary(local, online ? remotePage : null, online ? remoteForLocal : null, serverOrigin),
    [local, remotePage, remoteForLocal, online],
  );
  useEffect(() => {
    latest.current = entries ?? [];
  }, [entries]);

  const syncOnce = useCallback(async () => {
    const token = session.token();
    const current = () => alive.current && session.isCurrent(token);
    let listed = await observeListLocal();
    let page: RemoteObservation[] | null = null;
    let forLocal: RemoteObservation[] | null = null;
    let first: RemoteObservation[] | null = null;
    let members: TeamMember[] | null = null;
    let notice: string | null = null;
    if (client && deps && userId) {
      try {
        first = await listObservations(client, { limit: PAGE_SIZE });
        forLocal = await fetchByIds(client, listed.observations.map((item) => item.meta.id));
        page = mergePages(first, pageRef.current ?? [], PAGE_SIZE);
        members = await listTeam(client).catch(() => null);
      } catch (failure) {
        // Nothing is cleared; marks in sync.json stand in for the cloud.
        page = null;
        forLocal = null;
        first = null;
        notice = noticeOf(failure);
      }
      if (!current()) return;
      if (forLocal !== null) {
        const changed = await syncMetadata(deps, mergeLibrary(listed.observations, page, forLocal, serverOrigin), serverOrigin);
        if (changed > 0) listed = await observeListLocal();
      }
    }
    if (!current()) return;
    if (first !== null) {
      // A short first page holds every row; a full one decides only on the first load.
      if (first.length < PAGE_SIZE) setHasMore(false);
      else if (pageRef.current === null) setHasMore(true);
    }
    if (members) setTeam(members);
    pageRef.current = page;
    unreadableRef.current = listed.unreadable;
    setLocal(listed.observations);
    setUnreadable(listed.unreadable);
    setRemotePage(page);
    setRemoteForLocal(forLocal);
    setCloudNotice(notice);
    setError(null);
  }, [client, deps, userId, session]);

  /** The queued sync runs the newest `syncOnce`, so a request made after a sign-out never runs a stale closure. */
  const syncRef = useRef(syncOnce);
  useEffect(() => {
    syncRef.current = syncOnce;
  }, [syncOnce]);

  const refresh = useCallback(() => {
    const token = session.token();
    return queue
      .requestSync(() => syncRef.current())
      .catch((failure) => {
        if (alive.current && session.isCurrent(token)) setError(describeError(failure));
      });
  }, [queue, session]);

  useEffect(() => {
    session.bump();
    pageRef.current = null;
    if (!online) {
      setRemotePage(null);
      setRemoteForLocal(null);
      setTeam(null);
      setHasMore(false);
      setCloudNotice(null);
    }
    void refresh();
    if (!online) return;
    const timer = setInterval(() => void refresh(), SYNC_INTERVAL_MS);
    const onFocus = () => void refresh();
    window.addEventListener("focus", onFocus);
    return () => {
      clearInterval(timer);
      window.removeEventListener("focus", onFocus);
    };
  }, [online, userId, refresh, session]);

  const loadMore = useCallback(() => {
    const token = session.token();
    return queue
      .run(async () => {
        const loaded = pageRef.current;
        if (!client || !userId || !loaded || loaded.length === 0) return;
        const next = await listObservations(client, { before: cursorOf(loaded[loaded.length - 1]), limit: PAGE_SIZE });
        if (!alive.current || !session.isCurrent(token)) return;
        const known = new Set(loaded.map((row) => row.summary.id));
        const merged = [...loaded, ...next.filter((row) => !known.has(row.summary.id))];
        pageRef.current = merged;
        setRemotePage(merged);
        setHasMore(next.length === PAGE_SIZE);
        setError(null);
      })
      .catch((failure) => {
        if (alive.current && session.isCurrent(token)) setError(describeError(failure));
      });
  }, [queue, client, userId, session]);

  const withBusy = useCallback(
    async (ids: string[], operation: () => Promise<string | null>): Promise<string | null> => {
      const mark = (on: boolean) =>
        alive.current &&
        setBusyIds((current) => {
          const next = new Set(current);
          for (const id of ids) {
            if (on) next.add(id);
            else next.delete(id);
          }
          return next;
        });
      mark(true);
      try {
        return await queue.run(operation);
      } catch (error) {
        return describeError(error);
      } finally {
        mark(false);
        void refresh();
      }
    },
    [queue, refresh],
  );

  const download = useCallback(
    async (id: string) => {
      if (!deps) return LOCAL_ONLY;
      if (!userId) return SIGNED_OUT;
      return withBusy([id], async () => {
        if (unreadableRef.current.includes(id)) return DAMAGED_COPY;
        const entry = latest.current.find((item) => item.id === id);
        if (!entry) return "This observation is no longer in the list.";
        const blocked = operationBlock(entry, "download");
        if (blocked) return blocked;
        await downloadEntry(deps, entry, serverOrigin);
        return null;
      });
    },
    [deps, userId, withBusy],
  );

  const upload = useCallback(
    async (id: string) => {
      if (!deps) return LOCAL_ONLY;
      if (!userId) return SIGNED_OUT;
      return withBusy([id], async () => {
        const entry = latest.current.find((item) => item.id === id);
        if (!entry) return "This observation is no longer in the list.";
        const blocked = operationBlock(entry, "upload");
        if (blocked) return blocked;
        return uploadOne(deps, entry, userId);
      });
    },
    [deps, userId, withBusy],
  );

  const uploadEverything = useCallback(
    async (onProgress: (done: number, total: number) => void = () => undefined): Promise<UploadSummary | string> => {
      if (!deps) return LOCAL_ONLY;
      if (!userId) return SIGNED_OUT;
      let summary: UploadSummary | string = "Upload did not run.";
      const ids = latest.current.filter((item) => item.canUpload).map((item) => item.id);
      const error = await withBusy(ids, async () => {
        summary = await uploadAll(deps, latest.current, userId, onProgress);
        return null;
      });
      return error ?? summary;
    },
    [deps, userId, withBusy],
  );

  const run = useCallback(<T>(operation: () => Promise<T>) => queue.run(operation), [queue]);

  return {
    entries,
    team: online ? team : null,
    hasMore: online && hasMore,
    error,
    cloudNotice: online ? cloudNotice : null,
    unreadable,
    refresh,
    loadMore,
    busyIds,
    download,
    upload,
    uploadAll: uploadEverything,
    run,
  };
}
