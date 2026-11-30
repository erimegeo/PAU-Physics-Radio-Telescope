import { describe, expect, it } from "vitest";
import { beginInstall, canInstall, canRestart, initialUpdateState, reduce, type UpdateEvent, type UpdateState } from "./state";

const run = (events: UpdateEvent[], from: UpdateState = initialUpdateState) =>
  events.reduce(reduce, from);

const found = (version: string, manual = false): UpdateEvent[] => [
  { type: "check_started", manual },
  { type: "check_finished", version, manual },
];

describe("update state machine", () => {
  it("goes idle -> checking -> available and opens automatically", () => {
    const checking = run([{ type: "check_started", manual: false }]);
    expect(checking.phase).toBe("checking");
    const s = run(found("1.1.0"));
    expect(s).toMatchObject({ phase: "available", version: "1.1.0", open: true });
  });

  it("returns to idle when nothing is found", () => {
    const s = run([
      { type: "check_started", manual: true },
      { type: "check_finished", version: null, manual: true },
    ]);
    expect(s.phase).toBe("idle");
  });

  it("Later closes the dialog and suppresses the automatic open for that version only", () => {
    let s = run([...found("1.1.0"), { type: "dismiss" }]);
    expect(s).toMatchObject({ phase: "available", open: false, dismissedVersion: "1.1.0" });
    s = run(found("1.1.0"), s);
    expect(s.open).toBe(false);
    s = run(found("1.2.0"), s);
    expect(s).toMatchObject({ version: "1.2.0", open: true });
  });

  it("a manual check always opens, even for a dismissed version", () => {
    const s = run([...found("1.1.0"), { type: "dismiss" }, ...found("1.1.0", true)]);
    expect(s.open).toBe(true);
    const t = run([...found("1.1.0"), { type: "dismiss" }, { type: "check_started", manual: true }]);
    expect(t).toMatchObject({ phase: "available", open: true });
  });

  it("the sidebar can reopen a dismissed update", () => {
    const s = run([...found("1.1.0"), { type: "dismiss" }, { type: "open" }]);
    expect(s.open).toBe(true);
  });

  it("blocks install while recording and allows it afterwards", () => {
    let s = run([...found("1.1.0"), { type: "recording_changed", recording: true }]);
    expect(canInstall(s)).toBe(false);
    expect(run([{ type: "install_started" }], s).phase).toBe("available");
    s = run([{ type: "recording_changed", recording: false }], s);
    expect(canInstall(s)).toBe(true);
  });

  it("tracks download progress and the installed state", () => {
    const s = run([
      ...found("1.1.0"),
      { type: "install_started" },
      { type: "progress", received: 500, total: 1000 },
    ]);
    expect(s).toMatchObject({ phase: "downloading", received: 500, total: 1000 });
    const unknownTotal = run([{ type: "progress", received: 700, total: null }], s);
    expect(unknownTotal.total).toBeNull();
    expect(run([{ type: "installed" }], s).phase).toBe("installed");
  });

  it("ignores checks and Later while downloading", () => {
    const d = run([...found("1.1.0"), { type: "install_started" }]);
    expect(run([{ type: "check_started", manual: true }, { type: "dismiss" }], d)).toEqual(d);
    expect(run(found("9.9.9"), d)).toEqual(d);
  });

  it("Later closes the dialog after install, keeps the update ready and the sidebar reopens it", () => {
    const installed = run([...found("1.1.0"), { type: "install_started" }, { type: "installed" }]);
    const later = run([{ type: "dismiss" }], installed);
    expect(later).toMatchObject({ phase: "installed", open: false, version: "1.1.0" });
    expect(run([{ type: "open" }], later).open).toBe(true);
    expect(run(found("9.9.9", true), later)).toEqual(later);
  });

  it("keeps background failures silent but reports manual ones", () => {
    const silent = run([
      { type: "check_started", manual: false },
      { type: "check_failed", message: "offline", manual: false },
    ]);
    expect(silent).toMatchObject({ phase: "idle", error: null, open: false });
    const loud = run([
      { type: "check_started", manual: true },
      { type: "check_failed", message: "offline", manual: true },
    ]);
    expect(loud).toMatchObject({ phase: "error", error: "offline", open: true });
    expect(run([{ type: "dismiss" }], loud)).toMatchObject({ phase: "idle", error: null, open: false });
  });

  it("a manual failure does not discard an offered update", () => {
    const s = run([...found("1.1.0"), { type: "check_failed", message: "x", manual: true }]);
    expect(s.phase).toBe("available");
  });

  it("an install failure reports the error", () => {
    const s = run([...found("1.1.0"), { type: "install_started" }, { type: "install_failed", message: "bad signature" }]);
    expect(s).toMatchObject({ phase: "error", error: "bad signature" });
  });

  it("beginInstall reports whether the install was accepted", () => {
    const offered = run(found("1.1.0"));
    const ok = beginInstall(offered);
    expect(ok.accepted).toBe(true);
    expect(ok.state.phase).toBe("downloading");

    const recording = run([{ type: "recording_changed", recording: true }], offered);
    const refused = beginInstall(recording);
    expect(refused.accepted).toBe(false);
    expect(refused.state).toBe(recording);

    expect(beginInstall(initialUpdateState).accepted).toBe(false);
    expect(beginInstall(ok.state).accepted).toBe(false);
  });

  it("blocks restart while recording, also when recording starts after install", () => {
    const installed = run([...found("1.1.0"), { type: "install_started" }, { type: "installed" }]);
    expect(canRestart(installed)).toBe(true);
    const recording = run([{ type: "recording_changed", recording: true }], installed);
    expect(canRestart(recording)).toBe(false);
    expect(canRestart(run(found("1.1.0")))).toBe(false);
  });
});
