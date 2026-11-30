import { describe, expect, it } from "vitest";
import { initialUpdateState, type UpdateState } from "./state";
import {
  CHECK_FAILED,
  chooseBackend,
  dialogTitle,
  displayNotes,
  progressFraction,
  progressText,
  readDismissed,
  recordedDataChanges,
  releaseSummary,
  sidebarView,
  versionHeading,
  writeDismissed,
} from "./view";

const state = (patch: Partial<UpdateState>): UpdateState => ({ ...initialUpdateState, ...patch });

describe("chooseBackend", () => {
  it("uses the Tauri updater only with a repository inside the app", () => {
    expect(chooseBackend({ dev: false, hasFake: false, repo: "a/b", insideTauri: true })).toBe("tauri");
    expect(chooseBackend({ dev: false, hasFake: false, repo: "", insideTauri: true })).toBeNull();
    expect(chooseBackend({ dev: false, hasFake: false, repo: "  ", insideTauri: true })).toBeNull();
    expect(chooseBackend({ dev: false, hasFake: false, repo: "a/b", insideTauri: false })).toBeNull();
  });

  it("lets a fake replace the backend in development builds only", () => {
    expect(chooseBackend({ dev: true, hasFake: true, repo: "", insideTauri: false })).toBe("fake");
    expect(chooseBackend({ dev: true, hasFake: true, repo: "a/b", insideTauri: true })).toBe("fake");
    expect(chooseBackend({ dev: false, hasFake: true, repo: "", insideTauri: false })).toBeNull();
    expect(chooseBackend({ dev: false, hasFake: true, repo: "a/b", insideTauri: true })).toBe("tauri");
  });

  it("uses no backend in development builds without a fake, as their overlay has no updater", () => {
    expect(chooseBackend({ dev: true, hasFake: false, repo: "a/b", insideTauri: true })).toBeNull();
  });
});

describe("CHECK_FAILED", () => {
  it("names no cause, since a missing release and a lost connection look the same", () => {
    expect(CHECK_FAILED).toBe("The update check failed. Check the internet connection or try again later.");
  });
});

describe("progressText", () => {
  it("writes received and total in decimal megabytes", () => {
    expect(progressText(4_100_000, 9_800_000)).toBe("4.1 of 9.8 MB");
    expect(progressText(0, 9_800_000)).toBe("0.0 of 9.8 MB");
  });

  it("writes only the received amount when the total is unknown", () => {
    expect(progressText(4_100_000, null)).toBe("4.1 MB");
  });

  it("says the download is starting before the first chunk", () => {
    expect(progressText(0, null)).toBe("Starting the download");
  });

  it("gives a fraction in [0, 1], or null without a total", () => {
    expect(progressFraction(250, 1000)).toBe(0.25);
    expect(progressFraction(2000, 1000)).toBe(1);
    expect(progressFraction(5, 0)).toBeNull();
    expect(progressFraction(5, null)).toBeNull();
  });
});

describe("releaseSummary", () => {
  it("names the installed version, the release date and the download size", () => {
    expect(releaseSummary("0.1.0", "2026-12-03T10:00:00Z", 9_800_000, "UTC")).toBe(
      "You have 0.1.0. Released 3 Dec 2026. Download size 9.8 MB.",
    );
  });

  it("says Size unknown when the size could not be read", () => {
    expect(releaseSummary("0.1.0", "2026-12-03T10:00:00Z", null, "UTC")).toBe(
      "You have 0.1.0. Released 3 Dec 2026. Size unknown.",
    );
  });

  it("leaves out the size while it is loading and the date when absent or invalid", () => {
    expect(releaseSummary("0.1.0", null, "loading")).toBe("You have 0.1.0.");
    expect(releaseSummary("0.1.0", "nonsense", 1_000_000)).toBe("You have 0.1.0. Download size 1.0 MB.");
  });
});

describe("versionHeading", () => {
  it("adds the release date when known", () => {
    expect(versionHeading("0.2.0", "2026-12-03T10:00:00Z", "UTC")).toBe("Version 0.2.0, 3 Dec 2026");
    expect(versionHeading("0.2.0", null)).toBe("Version 0.2.0");
    expect(versionHeading("0.2.0", "bad")).toBe("Version 0.2.0");
  });
});

describe("displayNotes", () => {
  const found = { version: "0.3.0", date: "2026-12-05T00:00:00Z", body: "### Fixed\n\n- x" };

  it("uses the release list when it has notes", () => {
    const info = {
      sizeBytes: 10,
      notes: [
        { version: "0.3.0", date: null, body: "a" },
        { version: "0.2.0", date: null, body: "b" },
      ],
    };
    expect(displayNotes(found, info)).toBe(info.notes);
  });

  it("falls back to the manifest note when the list is missing or empty", () => {
    const fallback = [{ version: "0.3.0", date: "2026-12-05T00:00:00Z", body: "### Fixed\n\n- x" }];
    expect(displayNotes(found, null)).toEqual(fallback);
    expect(displayNotes(found, { notes: [], sizeBytes: null })).toEqual(fallback);
    expect(displayNotes({ ...found, body: null }, null)).toEqual([{ ...fallback[0], body: "" }]);
  });
});

describe("recordedDataChanges", () => {
  it("collects the Recorded data sections that announce a change, newest first", () => {
    const notes = [
      { version: "0.3.0", date: null, body: "### Recorded data\n\nSpectra gain an `lst` column." },
      { version: "0.2.0", date: null, body: "### Recorded data\n\nNo change to recorded data." },
      { version: "0.1.1", date: null, body: "### Recorded data\n\nUnits are now K." },
    ];
    expect(recordedDataChanges(notes)).toEqual([
      { version: "0.3.0", text: "Spectra gain an `lst` column." },
      { version: "0.1.1", text: "Units are now K." },
    ]);
    expect(recordedDataChanges([notes[1]])).toEqual([]);
  });
});

describe("sidebarView", () => {
  it("shows the pill for an offered update and the matching label later on", () => {
    expect(sidebarView(state({ phase: "available", version: "0.2.0" }), false).pill).toBe("Update available");
    expect(sidebarView(state({ phase: "downloading", version: "0.2.0" }), false).pill).toBe("Downloading update");
    expect(sidebarView(state({ phase: "installed", version: "0.2.0" }), false).pill).toBe("Restart to update");
    expect(sidebarView(state({ phase: "idle" }), false).pill).toBeNull();
    expect(sidebarView(state({ phase: "error", version: "0.2.0" }), false).pill).toBeNull();
  });

  it("reports a check in progress and an up-to-date result", () => {
    expect(sidebarView(state({ phase: "checking" }), false)).toMatchObject({ checking: true, status: null });
    expect(sidebarView(state({ phase: "idle" }), true).status).toBe("You have the latest version.");
    expect(sidebarView(state({ phase: "available", version: "0.2.0" }), true).status).toBeNull();
  });

  it("disables the check button while busy", () => {
    expect(sidebarView(state({ phase: "idle" }), false).canCheck).toBe(true);
    expect(sidebarView(state({ phase: "checking" }), false).canCheck).toBe(false);
    expect(sidebarView(state({ phase: "downloading" }), false).canCheck).toBe(false);
    expect(sidebarView(state({ phase: "installed" }), false).canCheck).toBe(false);
  });
});

describe("dialogTitle", () => {
  it("follows the phase", () => {
    expect(dialogTitle(state({ phase: "available", version: "0.2.0" }))).toBe("Version 0.2.0 is available");
    expect(dialogTitle(state({ phase: "downloading", version: "0.2.0" }))).toBe("Version 0.2.0 is available");
    expect(dialogTitle(state({ phase: "installed", version: "0.2.0" }))).toBe("Version 0.2.0 is ready");
    expect(dialogTitle(state({ phase: "checking" }))).toBe("Checking for updates");
    expect(dialogTitle(state({ phase: "idle" }))).toBe("You have the latest version");
    expect(dialogTitle(state({ phase: "error" }))).toBe("Update failed");
  });
});

describe("dismissed version storage", () => {
  const memory = () => {
    const data = new Map<string, string>();
    return {
      getItem: (k: string) => data.get(k) ?? null,
      setItem: (k: string, v: string) => void data.set(k, v),
      removeItem: (k: string) => void data.delete(k),
    };
  };

  it("round-trips and clears the dismissed version", () => {
    const storage = memory();
    expect(readDismissed(storage)).toBeNull();
    writeDismissed(storage, "0.2.0");
    expect(readDismissed(storage)).toBe("0.2.0");
    writeDismissed(storage, null);
    expect(readDismissed(storage)).toBeNull();
  });

  it("tolerates missing or failing storage", () => {
    const broken = {
      getItem: () => {
        throw new Error("denied");
      },
      setItem: () => {
        throw new Error("denied");
      },
      removeItem: () => {
        throw new Error("denied");
      },
    };
    expect(readDismissed(broken)).toBeNull();
    expect(() => writeDismissed(broken, "0.2.0")).not.toThrow();
    expect(readDismissed(null)).toBeNull();
    expect(() => writeDismissed(null, "0.2.0")).not.toThrow();
  });
});
