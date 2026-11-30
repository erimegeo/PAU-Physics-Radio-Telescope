import { describe, expect, it } from "vitest";
import { MAX_UPLOAD_BYTES, summaryFromMeta, type ObservationMeta, type SyncState } from "../lib/observation";
import { sampleMeta } from "../lib/observation.fixture";
import { mergeLibrary, type LibraryEntry } from "../library/merge";
import type { LocalObservation } from "../observe/api";
import type { RemoteObservation } from "../records/api";
import {
  allowedActions,
  bannerOf,
  bannerText,
  deleteConfirmText,
  firstLine,
  forBuild,
  iconState,
  invalidatedText,
  locationText,
  sizeOf,
  uploadSummaryText,
  type Viewer,
} from "./view";

const SERVER = "https://rt-api.example.org";
/** Merge against the test server. */
const merge = (l: LocalObservation[], page: RemoteObservation[] | null, forLocal: RemoteObservation[] | null) =>
  mergeLibrary(l, page, forLocal, SERVER);

const ID_A = "00000000-0000-4000-8000-00000000000a";
const ID_B = "00000000-0000-4000-8000-00000000000b";
const ID_C = "00000000-0000-4000-8000-00000000000c";
const SYNC: SyncState = { uploadedAt: "2026-11-28T10:00:00Z", ownerId: "u1" };
const INVALID = { at: "2026-11-29T08:00:00Z", by: "u2", reason: "bad pointing", byName: "Grace" };

function local(overrides: Partial<ObservationMeta>, sync: SyncState | null = null, sizeBytes = 1000): LocalObservation {
  return { meta: sampleMeta(overrides), sync, sizeBytes };
}

function remote(overrides: Partial<ObservationMeta>, extra: Partial<RemoteObservation> = {}): RemoteObservation {
  const meta = sampleMeta(overrides);
  return {
    summary: summaryFromMeta(meta),
    createdBy: "u1",
    createdAt: "2026-11-28T10:00:00Z",
    ownerName: "Ada",
    spectraPath: `u1/${meta.id}/spectra.f32le`,
    sha256: meta.spectraSha256,
    invalidation: null,
    ...extra,
  };
}

const localOnly = (sizeBytes = 1000): LibraryEntry => merge([local({ id: ID_A }, null, sizeBytes)], [], [])[0];
const cloudOnly = (extra: Partial<RemoteObservation> = {}): LibraryEntry => merge([], [remote({ id: ID_B }, extra)], [])[0];
const both = (extra: Partial<RemoteObservation> = {}): LibraryEntry =>
  merge([local({ id: ID_C }, SYNC)], [], [remote({ id: ID_C }, extra)])[0];
/** Uploaded earlier, cloud unknown (signed out or offline): `both` from `sync.json` alone. */
const bothFromMark = (): LibraryEntry => merge([local({ id: ID_C }, SYNC)], null, null)[0];

const OWNER: Viewer = { remoteBuild: true, userId: "u1", role: "member" };
const OTHER: Viewer = { remoteBuild: true, userId: "u9", role: "member" };
const ADMIN: Viewer = { remoteBuild: true, userId: "u5", role: "admin" };
const SIGNED_OUT: Viewer = { remoteBuild: true, userId: null, role: null };
const LOCAL_BUILD: Viewer = { remoteBuild: false, userId: null, role: null };

describe("iconState", () => {
  it("offers upload for a local entry when signed in", () => {
    const icon = iconState(localOnly(), OWNER, false);
    expect(icon).toMatchObject({ computer: true, server: false, action: "upload", busyLabel: null });
    expect(icon.label).toBe("Upload to the server");
  });

  it("offers no upload when signed out and says why", () => {
    const icon = iconState(localOnly(), SIGNED_OUT, false);
    expect(icon.action).toBeNull();
    expect(icon.label).toMatch(/Sign in to upload/);
  });

  it("offers no upload for an oversize entry", () => {
    const icon = iconState(localOnly(MAX_UPLOAD_BYTES + 1), OWNER, false);
    expect(icon.action).toBeNull();
    expect(icon.label).toMatch(/50 MB/);
  });

  it("offers download for a valid cloud entry and none for an invalid one", () => {
    expect(iconState(cloudOnly(), OTHER, false)).toMatchObject({ computer: false, server: true, action: "download" });
    const invalid = iconState(cloudOnly({ invalidation: INVALID }), OTHER, false);
    expect(invalid.action).toBeNull();
    expect(invalid.label).toMatch(/invalidated/);
  });

  it("shows both icons and no action for an entry in both places", () => {
    expect(iconState(both(), OWNER, false)).toMatchObject({ computer: true, server: true, action: null });
  });

  it("shows only the computer icon, never a button, in a local-only build", () => {
    expect(iconState(localOnly(), LOCAL_BUILD, false)).toMatchObject({ computer: true, server: false, action: null });
    expect(iconState(bothFromMark(), LOCAL_BUILD, false)).toMatchObject({ computer: true, server: false, action: null });
  });

  it("labels the operation in progress by direction", () => {
    expect(iconState(localOnly(), OWNER, true)).toMatchObject({ action: null, busyLabel: "Uploading…" });
    expect(iconState(cloudOnly(), OWNER, true)).toMatchObject({ action: null, busyLabel: "Downloading…" });
  });
});

describe("allowedActions", () => {
  it("lets the owner edit, invalidate and delete the local copy, but not restore", () => {
    expect(allowedActions(both(), OWNER)).toEqual({ edit: "cloud", invalidate: true, restore: false, deleteLocal: true });
  });

  it("gives another member only the local delete", () => {
    expect(allowedActions(both(), OTHER)).toEqual({ edit: null, invalidate: false, restore: false, deleteLocal: true });
    expect(allowedActions(cloudOnly(), OTHER)).toEqual({ edit: null, invalidate: false, restore: false, deleteLocal: false });
  });

  it("lets an admin restore an invalid entry, and not invalidate it again", () => {
    expect(allowedActions(cloudOnly({ invalidation: INVALID }), ADMIN)).toEqual({
      edit: "cloud",
      invalidate: false,
      restore: true,
      deleteLocal: false,
    });
    expect(allowedActions(cloudOnly(), ADMIN).restore).toBe(false);
  });

  it("does not let the owner restore", () => {
    expect(allowedActions(both({ invalidation: INVALID }), OWNER).restore).toBe(false);
  });

  it("edits a local-only entry locally for anyone", () => {
    expect(allowedActions(localOnly(), OTHER).edit).toBe("local");
    expect(allowedActions(localOnly(), SIGNED_OUT).edit).toBe("local");
    expect(allowedActions(localOnly(), LOCAL_BUILD).edit).toBe("local");
  });

  it("does not edit an uploaded entry while the cloud copy is unknown", () => {
    expect(allowedActions(bothFromMark(), SIGNED_OUT)).toEqual({ edit: null, invalidate: false, restore: false, deleteLocal: true });
  });

  it("edits locally in a local-only build even if a folder carries an upload mark", () => {
    expect(allowedActions(bothFromMark(), LOCAL_BUILD).edit).toBe("local");
  });

  it("allows no cloud action when signed out", () => {
    expect(allowedActions(cloudOnly(), { ...SIGNED_OUT, role: "admin" })).toEqual({
      edit: null,
      invalidate: false,
      restore: false,
      deleteLocal: false,
    });
  });
});

describe("bannerOf", () => {
  const entries = merge(
    [local({ id: ID_A }), local({ id: ID_B }, null, MAX_UPLOAD_BYTES + 1), local({ id: ID_C }, SYNC)],
    [],
    [remote({ id: ID_C })],
  );

  it("counts valid local-only entries and the oversize ones among them", () => {
    expect(bannerOf(entries, true)).toEqual({ count: 2, oversize: 1, uploadable: 1 });
  });

  it("is absent in a local-only build, before the first load and with nothing unsynced", () => {
    expect(bannerOf(entries, false)).toBeNull();
    expect(bannerOf(null, true)).toBeNull();
    expect(bannerOf([both()], true)).toBeNull();
  });

  it("excludes invalid local entries", () => {
    const inv = { at: "2026-11-29T08:00:00Z", by: "u2", reason: "x" };
    expect(bannerOf(merge([local({ id: ID_A }, { ...SYNC, invalidation: inv })], [], []), true)).toBeNull();
  });
});

describe("texts", () => {
  it("phrases the banner in singular and plural", () => {
    expect(bannerText({ count: 1, oversize: 0, uploadable: 1 })).toBe("1 observation is only on this computer.");
    expect(bannerText({ count: 3, oversize: 0, uploadable: 3 })).toBe("3 observations are only on this computer.");
    expect(bannerText({ count: 3, oversize: 1, uploadable: 2 })).toBe(
      "3 observations are only on this computer. 1 is larger than 50 MB and is skipped by Upload all.",
    );
    expect(bannerText({ count: 2, oversize: 2, uploadable: 0 })).toBe(
      "2 observations are only on this computer. 2 are larger than 50 MB and are skipped by Upload all.",
    );
  });

  it("summarises an Upload all run", () => {
    expect(uploadSummaryText({ uploaded: 3, failed: 0, skippedOversize: 0 })).toBe("Uploaded 3 observations.");
    expect(uploadSummaryText({ uploaded: 1, failed: 2, skippedOversize: 1 })).toBe(
      "Uploaded 1 observation. 2 could not be uploaded. 1 larger than 50 MB was skipped.",
    );
    expect(uploadSummaryText({ uploaded: 0, failed: 0, skippedOversize: 0 })).toBe("Nothing to upload.");
  });

  it("takes the first non-empty line of the notes", () => {
    expect(firstLine("")).toBe("");
    expect(firstLine("\n  \n  second line  \nthird")).toBe("second line");
    expect(firstLine("one\r\ntwo")).toBe("one");
  });

  it("describes the location", () => {
    expect(locationText(localOnly(), OWNER)).toBe("On this computer only");
    expect(locationText(cloudOnly(), OWNER)).toBe("On the server only");
    expect(locationText(both(), OWNER)).toBe("On this computer and on the server");
    expect(locationText(bothFromMark(), LOCAL_BUILD)).toBe("On this computer");
  });

  it("warns before a local delete according to what survives", () => {
    expect(deleteConfirmText(both(), OWNER)).toMatch(/copy on the server stays/);
    expect(deleteConfirmText(localOnly(), OWNER)).toMatch(/never uploaded/);
    expect(deleteConfirmText(localOnly(), LOCAL_BUILD)).toMatch(/cannot be undone/);
  });

  it("warns that a both entry with different data cannot be recovered", () => {
    const entry = both({ sha256: "b".repeat(64) });
    expect(entry.differs).toBe(true);
    expect(deleteConfirmText(entry, OWNER)).toBe(
      "This observation will be deleted from this computer. The copy on the server has different data; " +
        "the spectra on this computer cannot be recovered after deletion.",
    );
  });

  it("adds a period after the invalidation reason only when it lacks terminal punctuation", () => {
    expect(invalidatedText("bad pointing", false)).toBe("Invalidated on the server: bad pointing.");
    expect(invalidatedText("Dish was mispointed.", true)).toBe("Invalidated on the server: Dish was mispointed. Delete the local copy?");
    expect(invalidatedText("RFI!", false)).toBe("Invalidated on the server: RFI!");
    expect(invalidatedText("Wrong target?", true)).toBe("Invalidated on the server: Wrong target? Delete the local copy?");
  });

  it("takes the size from the local file if present", () => {
    expect(sizeOf(localOnly(4096))).toBe(4096);
    const cloud = cloudOnly();
    expect(sizeOf(cloud)).toBe(cloud.summary.bytes);
  });
});

describe("forBuild", () => {
  it("keeps entries unchanged in a remote build", () => {
    const entries = [both({ invalidation: INVALID })];
    expect(forBuild(entries, true)).toBe(entries);
  });

  it("drops cloud state carried by sync.json marks in a local-only build", () => {
    const inv = { at: "2026-11-29T08:00:00Z", by: "u2", reason: "x" };
    const entries = merge([local({ id: ID_A }, { ...SYNC, invalidation: inv })], null, null);
    expect(entries[0]).toMatchObject({ location: "both", invalidation: { reason: "x" } });
    expect(forBuild(entries, false)[0]).toMatchObject({
      location: "local",
      invalidation: null,
      differs: false,
      canUpload: false,
      canDownload: false,
    });
  });
});
