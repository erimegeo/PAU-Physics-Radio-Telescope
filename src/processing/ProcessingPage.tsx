/**
 * Data processing screen: a workspace with the observation, stage and view in the toolbar, the stage's
 * spectrum (or the waterfall) and the range editor in the plots, and the pipeline's steps in the right
 * panel. Every change re-runs `process_observation` after 150 ms of quiet, one run at a time; the last
 * result stays on screen until a newer one arrives, and a stored run is shown at once when an observation
 * is opened. The rotation curve is read again whenever a run is shown or the constants change.
 */

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { describeError } from "../auth/messages";
import { Workspace } from "../components/Workspace";
import { insideTauri } from "../lib/api";
import { useLibrary } from "../library/useLibrary";
import { packsList, type InstalledPack } from "../packs/api";
import {
  processingExportCsv,
  processingGet,
  processingSuggestSameReference,
  processingTangents,
  processingTangentsExportCsv,
  processObservation,
  type ProcessResponse,
  type ProcessRequest,
  type SameReferenceRequest,
  type SpectrumRange,
  type TangentPoint,
} from "./api";
import { csvFileName, processingCsv } from "./csv";
import { buildRequest, CONSTANTS, defaultPack, errorStep, formFromRequest, initialForm, targetOf, type ConstantsPreset, type ProcessingForm, type RequestContext } from "./form";
import { DEFAULT_OVERLAYS, type Run, type Stage } from "./plotData";
import { ProcessingInspector, type SuggestionState } from "./ProcessingInspector";
import { ProcessingPlots, type View } from "./ProcessingPlots";
import { ProcessingToolbar } from "./ProcessingToolbar";
import { addBand, outsideOf, type Bands } from "./ranges";
import { RotationCurve } from "./RotationCurve";
import { curveCsv, curveFileName } from "./curve";
import { LatestRunner } from "./runner";
import { useRecording } from "./useRecording";

/** Quiet time before a changed setting is processed [ms]. */
const DEBOUNCE_MS = 150;

/** The choices outlive the page, so coming back reopens the same observation. */
let remembered: { id: string; stage: Stage; view: View } | null = null;

type Notice = { kind: "ok" | "warn" | "error"; text: string };

export function ProcessingPage() {
  const library = useLibrary();
  const [packs, setPacks] = useState<InstalledPack[] | null>(null);
  const [selectedId, setSelectedId] = useState(remembered?.id ?? "");
  const [stage, setStage] = useState<Stage>(remembered?.stage ?? "calibrated");
  const [view, setView] = useState<View>(remembered?.view ?? "spectrum");
  const [overlays, setOverlays] = useState(DEFAULT_OVERLAYS);
  /** The form of the observation it was loaded for. */
  const [loaded, setLoaded] = useState<{ id: string; form: ProcessingForm } | null>(null);
  const [run, setRun] = useState<Run | null>(null);
  const [running, setRunning] = useState(false);
  const [runError, setRunError] = useState<string | null>(null);
  const [suggestion, setSuggestion] = useState<SuggestionState>({ kind: "idle" });
  const [downloading, setDownloading] = useState(false);
  const [exporting, setExporting] = useState(false);
  /** The points with the constants they were computed with, so the plot and the CSV never pair other constants with them. */
  const [curve, setCurve] = useState<{ points: TangentPoint[] | null; preset: ConstantsPreset; error: string | null }>({ points: null, preset: "iau", error: null });
  const [exportingCurve, setExportingCurve] = useState(false);
  const [notice, setNotice] = useState<Notice | null>(null);
  const runner = useRef(new LatestRunner<ProcessRequest, ProcessResponse>(processObservation, DEBOUNCE_MS)).current;
  const suggester = useRef(new LatestRunner<SameReferenceRequest, SpectrumRange[]>(processingSuggestSameReference, DEBOUNCE_MS)).current;
  /** Key of the request whose response is on screen. */
  const shownKey = useRef<string | null>(null);
  const triedSuggestion = useRef<string | null>(null);

  useEffect(() => {
    remembered = { id: selectedId, stage, view };
  }, [selectedId, stage, view]);

  useEffect(() => {
    if (insideTauri()) packsList().then(setPacks, () => setPacks([]));
    else setPacks([]);
    return () => {
      runner.cancel();
      suggester.cancel();
    };
  }, []);

  const entries = library.entries;
  const locals = useMemo(() => (entries ?? []).flatMap((entry) => (entry.local ? [entry.local.meta] : [])), [entries]);
  const meta = locals.find((m) => m.id === selectedId) ?? null;
  const entry = entries?.find((e) => e.id === selectedId) ?? null;
  const form = meta && loaded?.id === meta.id ? loaded.form : null;
  const context = useMemo<RequestContext | null>(
    () => (meta ? { id: meta.id, mode: meta.pointing.mode, count: (id) => locals.find((m) => m.id === id)?.spectrumCount } : null),
    [meta, locals],
  );
  const recording = useRecording(meta?.id ?? null, meta?.format.channels ?? 0);

  // The observation opened last time may have been deleted since.
  useEffect(() => {
    if (entries && selectedId !== "" && !entries.some((e) => e.id === selectedId)) {
      setSelectedId("");
      setNotice({ kind: "warn", text: "The observation opened last time is no longer on this computer. Choose one in the toolbar." });
    }
  }, [entries, selectedId]);

  // Opening an observation: its stored run, or the defaults.
  const metaId = meta?.id ?? null;
  useEffect(() => {
    runner.cancel();
    suggester.cancel();
    setRun(null);
    setRunning(false);
    setRunError(null);
    setSuggestion({ kind: "idle" });
    shownKey.current = null;
    if (!metaId || !context || packs === null) return;
    let current = true;
    processingGet(metaId)
      .then(
        (file) => ({ file, unreadable: false }),
        () => ({ file: null, unreadable: true }),
      )
      .then(({ file, unreadable }) => {
        if (!current || !meta) return;
        const cubes = packs.filter((pack) => pack.kind === "hi-cube").map((pack) => pack.name);
        const restored = file
          ? formFromRequest(file.request, context.count)
          : initialForm(meta.spectrumCount, defaultPack(packs, meta.hardware.dishDiameterM), meta.hardware.mainBeamEfficiency);
        const notes = unreadable ? ["The saved processing could not be read; starting from defaults."] : [];
        // A pack removed since is dropped, so the select and the request agree; the run is then redone.
        const dropped = restored.pack !== "" && !cubes.includes(restored.pack);
        if (dropped) {
          notes.push(`The data pack ${restored.pack} of the saved processing is no longer installed; choose another in the panel on the right.`);
          restored.pack = "";
        }
        if (file) {
          const built = buildRequest(restored, context).request;
          shownKey.current = built && !dropped ? JSON.stringify(built) : null;
          setRun({ request: file.request, response: file.response, processedAt: file.processedAt });
        }
        if (notes.length > 0) setNotice({ kind: "warn", text: notes.join(" ") });
        setLoaded({ id: metaId, form: restored });
      });
    return () => {
      current = false;
    };
    // Only opening another observation (or the first pack list) reloads the form, not a library refresh.
  }, [metaId, packs]);

  const update = useCallback((patch: Partial<ProcessingForm>) => {
    setLoaded((current) => (current ? { ...current, form: { ...current.form, ...patch } } : current));
  }, []);

  const built = useMemo(() => (form && context ? buildRequest(form, context) : null), [form, context]);
  const request = built?.request ?? null;
  const key = request ? JSON.stringify(request) : null;
  useEffect(() => {
    if (!request || key === shownKey.current) {
      // Nothing valid to run, or back at what is shown: a pending run is no longer wanted.
      runner.cancel();
      setRunning(false);
      if (request) setRunError(null);
      return;
    }
    setRunning(true);
    runner.submit(request, (outcome) => {
      setRunning(false);
      if (outcome.ok) {
        shownKey.current = key;
        setRun({ request, response: outcome.value, processedAt: new Date().toISOString() });
        setRunError(null);
      } else {
        setRunError(describeError(outcome.error));
      }
    });
    // `key` stands for `request`, which is a new object on every render.
  }, [key]);

  /**
   * Asks for a same-recording reference, debounced and one at a time like the run. `replace`: the user
   * asked for it; otherwise ranges drawn in the meantime are kept.
   */
  const suggest = useCallback(
    (replace: boolean) => {
      if (!form || !meta) return;
      const { id, pointing } = meta;
      const request = { id, onRanges: form.onRanges, target: targetOf(form, pointing.mode), pack: form.pack || null };
      const asked = (f: ProcessingForm) => JSON.stringify([f.onRanges, targetOf(f, pointing.mode), f.pack || null]);
      const key = asked(form);
      setSuggestion({ kind: "loading" });
      suggester.submit(request, (outcome) => {
        setSuggestion(outcome.ok ? { kind: "idle" } : { kind: "error", message: describeError(outcome.error) });
        if (!outcome.ok) return;
        setLoaded((current) => {
          // Not for this observation, ON ranges, target or pack any more, or a range was drawn meanwhile.
          if (current?.id !== id || asked(current.form) !== key || (!replace && current.form.sameRanges.length > 0)) return current;
          // Without a target the ON ranges are the selection, which a reference never overlaps.
          const ranges = request.target ? outcome.value : outsideOf(outcome.value, current.form.onRanges);
          return { ...current, form: { ...current.form, sameRanges: ranges } };
        });
      });
    },
    [form, meta],
  );

  // A same-recording reference of a drift recording is filled in from the data pack until one is drawn.
  const suggestKey =
    form && meta && form.referenceKind === "same" && form.sameRanges.length === 0 && meta.pointing.mode === "fixed" && form.pack
      ? JSON.stringify([meta.id, form.onRanges, targetOf(form, meta.pointing.mode), form.pack])
      : null;
  useEffect(() => {
    if (suggestKey && suggestKey !== triedSuggestion.current) {
      triedSuggestion.current = suggestKey;
      suggest(false);
    }
  }, [suggestKey, suggest]);

  // The ON band shows the target's selection once a run with this target and these ranges is on screen.
  const target = form && meta ? targetOf(form, meta.pointing.mode) : null;
  const selection =
    target && run && JSON.stringify(run.request.target) === JSON.stringify(target) && JSON.stringify(run.request.onRanges) === JSON.stringify(form?.onRanges)
      ? run.response.onRanges
      : null;
  const bands: Bands = { on: selection ?? form?.onRanges ?? [], ref: form?.referenceKind === "same" ? form.sameRanges : [] };
  const referenceRoom = addBand(bands, "ref", meta?.spectrumCount ?? 0, 1) !== null;
  const changeBands = (next: Bands) => {
    const patch: Partial<ProcessingForm> = {};
    if (form?.referenceKind === "same") patch.sameRanges = next.ref;
    // Drawing the ON range by hand replaces the target selection.
    if (next.on !== bands.on) Object.assign(patch, { onRanges: next.on, ...(target && { targetL: "", targetB: "" }) });
    update(patch);
  };

  // The curve follows the Tangent point constants (IAU while no observation is open) and every shown run,
  // whose processing.json is written before the run returns.
  const preset = form?.constants ?? "iau";
  const shownRun = run ? `${run.request.id} ${run.processedAt}` : "";
  useEffect(() => {
    if (!insideTauri()) return;
    let current = true;
    const { r0Kpc, v0Kms } = CONSTANTS[preset];
    processingTangents(r0Kpc, v0Kms).then(
      (points) => current && setCurve({ points, preset, error: null }),
      (error) => current && setCurve({ points: null, preset, error: describeError(error) }),
    );
    return () => {
      current = false;
    };
  }, [preset, shownRun]);

  const open = (id: string) => {
    setSelectedId(id);
    setNotice(null);
  };

  const download = async () => {
    setDownloading(true);
    const error = await library.download(selectedId);
    setDownloading(false);
    setNotice(error ? { kind: "error", text: `Could not download the observation: ${error}` } : null);
  };

  const saveCsv = async (save: () => Promise<string | null>, setBusy: (busy: boolean) => void) => {
    setBusy(true);
    setNotice(null);
    try {
      const path = await save();
      if (path) setNotice({ kind: "ok", text: `Saved: ${path}` });
    } catch (error) {
      setNotice({ kind: "error", text: `Could not save the CSV: ${describeError(error)}` });
    } finally {
      setBusy(false);
    }
  };
  const exportCsv = () => {
    if (run && meta) void saveCsv(() => processingExportCsv(csvFileName(meta), processingCsv(meta, run)), setExporting);
  };
  const exportCurve = () => {
    const { points, preset } = curve;
    if (points) void saveCsv(() => processingTangentsExportCsv(curveFileName(preset), curveCsv(points, preset)), setExportingCurve);
  };

  const placeholder = !insideTauri()
    ? "This page runs inside the desktop app. Start it with `pnpm app:dev`."
    : emptyText({
        loading: entries === null,
        none: (entries ?? []).length === 0,
        selected: selectedId !== "",
        remoteOnly: entry !== null && !entry.local,
        open: form !== null,
        needsReference: built?.errors.referenceKind !== undefined,
        running,
        failed: runError !== null,
      });

  return (
    <Workspace
      toolbar={
        <ProcessingToolbar
          entries={entries}
          selectedId={selectedId}
          onSelect={open}
          onDownload={entry && !entry.local && entry.canDownload ? download : null}
          downloading={downloading || library.busyIds.has(selectedId)}
          stage={stage}
          onStage={setStage}
          view={view}
          onView={setView}
          onExport={run && meta ? exportCsv : null}
          exporting={exporting}
          running={running}
          processedAt={run?.processedAt ?? null}
        />
      }
      inspector={
        form && meta && packs ? (
          <ProcessingInspector
            form={form}
            update={update}
            errors={built?.errors ?? {}}
            meta={meta}
            locals={locals}
            packs={packs}
            run={run}
            runError={runError ? { message: runError, step: errorStep(runError) } : null}
            suggestion={suggestion}
            onSuggest={() => suggest(true)}
            referenceRoom={referenceRoom}
          />
        ) : (
          <p className="muted inspector-banner">The processing steps appear once an observation on this computer is open.</p>
        )
      }
    >
      <ProcessingPlots
        meta={meta}
        placeholder={placeholder}
        run={run}
        stage={stage}
        view={view}
        overlays={overlays}
        onOverlay={(overlay) => setOverlays((current) => ({ ...current, [overlay]: !current[overlay] }))}
        recording={recording}
        bands={bands}
        onBands={changeBands}
        canAddReference={form?.referenceKind === "same"}
        referenceRoom={referenceRoom}
        curve={
          <RotationCurve
            points={insideTauri() ? curve.points : []}
            error={curve.error}
            preset={curve.preset}
            openId={selectedId}
            onOpen={open}
            onExport={exportCurve}
            exporting={exportingCurve}
          />
        }
        messages={
          notice && (
            <p className={`banner ${notice.kind} live-banner`} role={notice.kind === "ok" ? "status" : "alert"}>
              {notice.text}
            </p>
          )
        }
      />
    </Workspace>
  );
}

/** What the main pane says before there is a result to plot. */
export function emptyText(state: {
  loading: boolean;
  none: boolean;
  selected: boolean;
  remoteOnly: boolean;
  open: boolean;
  needsReference: boolean;
  running: boolean;
  failed: boolean;
}): string {
  if (state.loading) return "Loading the observations…";
  if (state.none) return "No observations yet. Record one on the Live observation page, or download one from the Dashboard.";
  if (!state.selected) return "Choose an observation in the toolbar.";
  if (state.remoteOnly) return "This observation is on the server. Download it to process it.";
  if (!state.open) return "Opening the observation…";
  if (state.needsReference) return "Choose a reference in the panel on the right to process this observation.";
  if (state.running) return "Processing…";
  if (state.failed) return "Processing failed; the message is in the panel on the right.";
  return "Check the settings marked in the panel on the right.";
}
