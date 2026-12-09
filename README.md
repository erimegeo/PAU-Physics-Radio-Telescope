<div align="center">

# PAU Radio Telescope

**Observation and design software for a small 21 cm neutral-hydrogen radio telescope**

[![License: PolyForm Noncommercial 1.0.0](https://img.shields.io/badge/license-PolyForm%20Noncommercial%201.0.0-informational)](LICENSE)
![Platforms](https://img.shields.io/badge/platform-macOS%20%7C%20Windows-lightgrey)
![Rust](https://img.shields.io/badge/core-Rust-b7410e)
![Tauri 2](https://img.shields.io/badge/shell-Tauri%202-24c8db)
![Status](https://img.shields.io/badge/status-pre--observation-yellow)

</div>

The project aims to measure the rotation curve of the inner Milky Way with a 4 m dish by observing
the 21 cm hyperfine line of neutral hydrogen (HI) at a set of Galactic longitudes and applying the
tangent-point method. This repository holds the software: a dish page and calculator, a recording pipeline
that stores averaged spectra on disk, and an optional shared archive for a team. It was started by
physics undergraduates at Pamukkale University (PAU), Türkiye; nothing in it is tied to that site
or dish.

<p align="center">
  <img src="docs/images/saved-observation.jpg" alt="Saved observation: averaged spectrum around the HI rest frequency with recording metadata" width="900">
  <br>
  <sub>Averaged spectrum of a recording with the synthetic source (2048 channels, 2.4 MHz band). The dashed line marks the HI rest frequency.</sub>
</p>

> **Status.** No sky data has been taken yet. Until an SDR front end is connected, spectra come
> from a synthetic source and are labelled as such everywhere in the interface and in the data
> files. See [Status](#status) for what is implemented and what is planned.

## Contents

- [Scientific background](#scientific-background)
- [Instrument](#instrument)
- [Sensitivity](#sensitivity)
- [Software](#software)
- [Status](#status)
- [Getting started](#getting-started)
- [Processing an HI observation](#processing-an-hi-observation)
- [Remote database (optional)](#remote-database-optional)
- [Releases and automatic updates](#releases-and-automatic-updates)
- [Tests](#tests)
- [Data format](#data-format)
- [How to cite](#how-to-cite)
- [References](#references)
- [License](#license)

## Scientific background

**The 21 cm line.** The ground state of atomic hydrogen is split by the interaction of the proton
and electron spins. The transition between the two levels emits at

$$\nu_0 = 1420.405751768\ \text{MHz} \qquad (\lambda_0 \approx 21.1\ \text{cm})$$

(Hellwig et al. 1970). The line was predicted by van de Hulst in 1945 and first detected by Ewen and
Purcell (1951). Although the transition is strongly forbidden, the column densities of HI in the
Galactic disk make the line readily observable with small dishes.

**Radial velocity.** Gas moving along the line of sight shifts the observed frequency ν:

$$v_r = c \frac{\nu_0 - \nu}{\nu_0}, \qquad 1\ \text{km s}^{-1} \quad\leftrightarrow\quad 4.738\ \text{kHz}.$$

**Tangent-point method.** For a line of sight at Galactic longitude 0° < *l* < 90° in the Galactic
plane, the largest radial velocity v<sub>max</sub> comes from the point where the line of sight is
tangent to a circular orbit, at Galactocentric radius

$$R = R_0 \sin\ l, \qquad V(R) = v_{\max} + V_0 \sin\ l,$$

where *R*<sub>0</sub> is the Sun's distance from the Galactic centre and *V*<sub>0</sub> its circular
speed (Binney and Merrifield 1998; Rogers and Kimball 1999). Measuring v<sub>max</sub>, relative to
the local standard of rest, at several longitudes samples the rotation curve inside the solar
circle. The method assumes circular orbits and is not applicable outside R<sub>0</sub>.

**Galactic constants.** The IAU values *R*<sub>0</sub> = 8.5 kpc and *V*<sub>0</sub> = 220 km s⁻¹
(Kerr and Lynden-Bell 1986) are used as the default. Modern determinations give
*R*<sub>0</sub> = 8.122 ± 0.031 kpc (GRAVITY Collaboration 2018) and
*R*<sub>0</sub> = 8.15 ± 0.15 kpc, *V*<sub>0</sub> = 236 ± 7 km s⁻¹ (Reid et al. 2019).

**Expected tangent velocities** for a flat rotation curve (*V* = *V*<sub>0</sub>, IAU constants):

| *l* | 20° | 30° | 40° | 50° | 60° | 70° | 80° | 90° |
|---|---:|---:|---:|---:|---:|---:|---:|---:|
| *R* (kpc) | 2.91 | 4.25 | 5.46 | 6.51 | 7.36 | 7.99 | 8.37 | 8.50 |
| v<sub>max</sub> (km s⁻¹) | 144.8 | 110.0 | 78.6 | 51.5 | 29.5 | 13.3 | 3.3 | 0 |
| Doppler shift (kHz) | 686 | 521 | 372 | 244 | 140 | 63 | 16 | 0 |

Above *l* ≈ 70° the expected v<sub>max</sub> becomes comparable to the velocity dispersion of local
gas, so the useful range for a small telescope is roughly 20° to 60°.

## Instrument

The reference design, used as the software's default configuration. The hardware has not been
built yet. The dish itself is set on the Dish page (name, diameter, f/D, surface rms, aperture and
main-beam efficiency); the defaults are those of the table, with a main-beam efficiency of 0.7.

| Component | Reference design |
|---|---|
| Reflector | 4 m prime-focus paraboloid, f/D = 0.40, 24 ribs, galvanized wire-mesh surface |
| Feed | Circular-waveguide ("cantenna") feed, 150 mm diameter |
| Front end | Low-noise amplifier with SAW band-pass filter (Nooelec SAWbird+ H1) |
| Receiver | RTL-SDR Blog V4, 2.4 MS/s complex sampling |
| Mount | Motorized azimuth and elevation with tracking; drift scans across the meridian also possible |

Quantities computed by the Dish page and the dish calculator for this design:

| Quantity | Value | Expression |
|---|---:|---|
| Focal length | 1.600 m | *f* = (f/D)·D |
| Depth | 625.0 mm | *z*(R) = R²/(4f) |
| Rim angle | 64.0° | ψ₀ = 2 atan(D/(4f)) |
| Surface area | 13.72 m² | paraboloid |
| Half-power beamwidth | 3.7° | θ ≈ 70 λ/D |
| Surface efficiency (ε = 8 mm rms) | 0.80 | exp(−(4πε/λ)²) (Ruze 1966) |
| Gain (aperture efficiency 0.55) | 32.9 dBi | η (πD/λ)² |

<p align="center">
  <img src="docs/images/dish-geometry.jpg" alt="Dish calculator showing the inputs, the scaled cross-section and computed results" width="900">
  <br>
  <sub>Dish calculator, opened from the Dish page: scaled cross-section, focal length, rib length and a rib cutting table exported as CSV. It starts from the saved dish and never changes it.</sub>
</p>

## Sensitivity

The rms noise of an averaged spectrum follows the radiometer equation

$$\sigma_T = \frac{T_{\text{sys}}}{\sqrt{\Delta\nu \cdot t}},$$

with system temperature *T*<sub>sys</sub>, channel width Δν and integration time *t*
(Kraus 1986). For the default configuration (2.4 MHz band in 2048 channels, Δν = 1.172 kHz,
velocity resolution 0.25 km s⁻¹, coverage ±253 km s⁻¹) and an assumed *T*<sub>sys</sub> = 150 K:

| Integration time | 1 s | 1 min | 10 min | 30 min |
|---|---:|---:|---:|---:|
| σ<sub>T</sub> per channel | 4.38 K | 0.57 K | 0.18 K | 0.10 K |

*T*<sub>sys</sub> = 150 K is an assumption, not a measurement; it will be replaced by the value
from noise-source calibration.

## Software

```mermaid
flowchart LR
    S["Spectrum source<br/>(synthetic or RTL-SDR)"] --> A["Averaging<br/>rt-core"]
    A --> R["Recording session<br/>rt-observe"]
    R --> D[("Local store<br/>meta.json + spectra.f32le")]
    D --> UI["Interface<br/>plot, metadata"]
    D -. optional .-> DB[("Shared archive<br/>Supabase")]
```

- **`rt-core`** (Rust): pure computation without I/O. Dish geometry, the spectrum format and source
  interface, the FFT spectrometer with spectral-kurtosis flags, the synthetic source, astronomy
  (time, coordinate frames, LSR correction), observation metadata with validation, the HI
  processing pipeline and the reference-direction search.
- **`rt-observe`** (Rust): recording sessions on a separate thread, the interference tracker
  (bursts and steady lines), the on-disk store, recovery of interrupted recordings.
- **Tauri shell** (Rust): exposes both crates to the interface as commands and events.
- **Interface** (React, TypeScript): dashboard of local and team observations, the live observing
  workspace (spectrum, power over time, waterfall, interference, pointing), the data processing page
  with the rotation curve, the Dish page and dish calculator, data packs, update dialog.
- **Shared archive** (optional, Supabase): observation metadata in Postgres with row-level
  security, spectrum files in object storage.

The synthetic source models the band shape, a set of Gaussian HI components and noise that obeys
the radiometer equation. It exists to exercise the pipeline end to end before hardware is
available and never substitutes for a measurement.

## Status

| Component | State |
|---|---|
| Dish page: the dish in use, derived beam and gain, recommended sky pack | Implemented |
| Dish calculator and rib cutting table | Implemented |
| Data packs: resumable download, import from file, recommendation by dish size | Implemented; `hi4pi-sky-fine` and `hi4pi-sky-full` not built yet |
| Synthetic spectrum source | Implemented |
| Recording, averaging, local storage, crash recovery | Implemented |
| Live and saved spectrum plots | Implemented |
| Live workspace: waterfall of every spectrum, power over time, pointing helper | Implemented |
| Interference flags (spectral kurtosis), bursts and steady lines | Implemented |
| Dashboard: one list of local and team observations, upload, download | Implemented |
| Shared archive with access-code sign-in, invalidation instead of deletion | Implemented (optional) |
| Automatic updates from GitHub Releases | Implemented (optional) |
| Data processing page: flagging, bandpass, LSR regridding, baseline, waterfall range editor | Implemented; 3D surface view planned |
| RTL-SDR input (through `rtl_sdr`) | Implemented; not yet used on the sky |
| Calibration: manual *T*<sub>sys</sub>, Y factor from hot and cold recordings, fit to the HI4PI model | Implemented; not yet used on the sky |
| Velocity axis and LSR correction | Implemented |
| Tangent-velocity extraction and rotation curve | Implemented; tested on synthetic recordings |
| Feed and noise-budget tools | Planned |

## Getting started

Requirements: Rust 1.90 or newer, Node 22 or newer, pnpm, and the
[Tauri prerequisites](https://v2.tauri.app/start/prerequisites/) for your platform.

```bash
pnpm install
```

```bash
pnpm app:dev
```

Build an installer for your platform:

```bash
pnpm app:build
```

With the committed `.env` (empty values) the build is local-only: every tool works, observations
are stored on this computer, and there is no sign-in, upload, download, team panel or update
check.

## Processing an HI observation

The Data processing page turns a recording into a brightness-temperature profile and, for
0° < *l* < 90°, a point of the rotation curve. The HI4PI data pack, installed on the Data packs
page, supplies the expected profile for the calibration and the comparison.

**What to record.** A target and a reference for the bandpass, with the same centre frequency,
channel count, sample rate and integration time.

- *Tracking*: about 10 minutes on the target, then about 10 minutes on a sky reference. While
  tracking, the live panel suggests a direction near the target's elevation where the pack has the
  least hydrogen; "Track this reference" points there and marks the recording as a reference.
- *Load*: instead of the sky, about 10 minutes with a 50 Ω load on the LNA input. The scale is then
  the system temperature on the load (receiver plus the load's physical temperature), which the fit
  finds or which is entered.
- *Drift scan* (fixed pointing): let the target pass through the beam, about 15 minutes for a 4 m
  dish at *l* = 30°, and keep recording on both sides. With the target (*l*, *b*) entered, the ON
  spectra are those within half the beam width of it, and the reference is the 10 minutes of the
  same recording where the pack's hydrogen is weakest.

**Which calibration.**

- *Fit to the model*, the default with a data pack: *T*<sub>sys</sub> is the least-squares scale
  that matches the profile to the HI4PI profile of the same directions inside the line window. Use
  it until the receiver has been calibrated. The temperatures are then tied to the survey's scale,
  so the result tests the velocities and the line shape, not the absolute calibration.
- *Y factor*: two more recordings, the receiver looking at a hot load (ground or an absorber,
  290 K) and at cold sky (near the zenith, 10 K), give
  *T*<sub>rx</sub> = (*T*<sub>hot</sub> − Y·*T*<sub>cold</sub>)/(Y − 1) and
  *T*<sub>sys</sub> = *T*<sub>rx</sub> + *T*<sub>cold</sub>.
- *Manual*: a *T*<sub>sys</sub> known from elsewhere. With a sky or same-recording reference it is
  the system temperature at the reference position,
  *T*<sub>A</sub> = *T*<sub>sys</sub>·(*P*<sub>on</sub> − *P*<sub>ref</sub>)/*P*<sub>ref</sub>; with
  a load, the one at the ON position, unless the system temperature on the load is entered.

Then *T*<sub>B</sub> = *T*<sub>A</sub>/η with the main-beam efficiency η stored with the recording
(the Dish page setting, default 0.7, an assumed value until it is measured).

**What the results mean.** The Calibrated stage shows *T*<sub>B</sub> against v<sub>LSR</sub> with
the pack's profile for the same directions and the residual. The rms of the residual inside the line
window, next to the rms the radiometer equation predicts for the ON and reference times, says whether
the profile agrees with the survey within the noise. A ratio slightly above 1 is expected, since the
line's own power adds noise; in a drift scan it can be well below 1, because spectra with different
LSR corrections are interpolated between channels, which averages part of the noise.
The terminal velocity v<sub>t</sub> comes from fitting the upper edge of the profile with three error
functions of fixed widths 6.3, 12.3 and 25.9 km s⁻¹,
*T*(*v*) = Σ *a*<sub>i</sub> erfc((*v* − v<sub>t</sub>)/Δ*v*<sub>i</sub>) with *a*<sub>i</sub> ≥ 0
(McClure-Griffiths and Dickey 2007), over the unsmoothed profile from 40 km s⁻¹ below to 30 km s⁻¹
above the threshold crossing. The threshold crossing, the largest velocity where the profile
smoothed over 2.5 km s⁻¹ exceeds max(3σ, 1 K), is shown beside it for comparison: brightness
thresholds over-estimate the terminal velocity, and with the 3.7° beam of a 4 m dish the crossing
lies about 20 km s⁻¹ above v<sub>t</sub> on the HI4PI sky. *R* and *V*(*R*) follow from the
tangent-point formula in [Scientific background](#scientific-background) with v<sub>t</sub> as
v<sub>max</sub> and the mean *l* of the ON spectra.
Each run is kept in the observation's `processing.json`; the rotation curve plots every observation
with a tangent result that is not marked invalid, a synthetic recording as a hollow point, beside a
flat curve at *V*<sub>0</sub> and, with the IAU constants, the HI
rotation curve Θ(*R*)/Θ<sub>0</sub> = 0.171 *R*/*R*<sub>0</sub> + 0.889 for 3 to 8 kpc
(McClure-Griffiths and Dickey 2016), which was derived with those constants.

**Constants.** The IAU values *R*<sub>0</sub> = 8.5 kpc and *V*<sub>0</sub> = 220 km s⁻¹ (Kerr and
Lynden-Bell 1986) are the default; 8.15 kpc and 236 km s⁻¹ (Reid et al. 2019) can be chosen under
Tangent point. The rotation curve recomputes every point with the chosen pair, and both CSV exports
name the constants and their sources.

## Remote database (optional)

A team can share observations through a Supabase project. Configure it in `.env` before building:

```bash
VITE_SUPABASE_URL=
VITE_SUPABASE_ANON_KEY=
```

The values are compiled into the app. The packaged app's Content Security Policy is generated from
`VITE_SUPABASE_URL` by `scripts/tauri-env-config.mjs`; without a value it allows no remote server.
After filling in `.env`, keep it out of commits with `git update-index --skip-worktree .env`. The
`anon` key is public by design, and row-level security protects the data; never put the
`service_role` key in `.env`.

### Setting up a project

1. Create a project on [supabase.com](https://supabase.com) or self-host Supabase.
2. Apply `supabase/migrations/` with the Supabase CLI (`supabase link`, then `supabase db push`) or
   run the files in order in the SQL editor.
3. Disable public sign-ups; accounts are created by the team admin.
4. Fill in `.env` and rebuild.

Apply new files in `supabase/migrations/` before handing out a build that needs them; a build that
meets an older schema shows the server's error and keeps working on local observations.

### Observations on the server

Uploads are made in the name of the signed-in member. The app never deletes an observation from
the server: the owner or an admin marks a faulty one invalid with a written reason (1 to 500
characters), the record and its spectrum file stay, and only an admin restores it. Invalid
observations are not counted in the team panel and cannot be uploaded again. For observations
that exist both on a computer and on the server, the server copy is authoritative for the name,
the notes and the invalidation; the app synchronises them every 60 s while signed in and when its
window gains focus.

### Team accounts

Members sign in with an access code only. Supabase Auth requires an email and a password: the
password is the code, and the email is a non-existent address derived from the code with
PBKDF2-HMAC-SHA256 (600 000 iterations, `shared/access-code.mjs`). The scripts need the
`service_role` key in a git-ignored file such as `supabase/scripts/admin.local.env`
(`SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY`).

Write the team list as `supabase/scripts/team.local.csv` (header `name;role`, role `member` or
`admin`; see `team.example.csv`) and create the accounts:

```bash
node --env-file=supabase/scripts/admin.local.env supabase/scripts/create-accounts.mjs supabase/scripts/team.local.csv
```

Random codes (three groups of four characters, 60 bits) are written to
`supabase/scripts/access-codes-<date>.local.csv`, never to the screen. To replace a member's code:

```bash
node --env-file=supabase/scripts/admin.local.env supabase/scripts/reset-code.mjs "Full Name"
```

Add `--ask` to enter the code without echo or `--code=<code>` to pass it. Codes are at least
6 characters (`MIN_CODE_LENGTH`); without a user name the code is the only credential, so choose
its length for the data you keep. Accounts that own or invalidated observations cannot be deleted
until those rows are removed or reassigned with the `service_role` key.

### Data packs

Large reference data (the HI4PI sky survey) is shared as data packs: files in the private
`data-packs` bucket, described by `public.data_packs`. Apply the migration
`20261208120000_data_packs.sql`, generate a pack with the example from `rt-core`
(`cargo run --release -p rt-core --example hi4pi_pack -- <fits> <out.rtpack> --fwhm 2.5 --step 1 ...`, see the header of the example) and upload it:

```bash
node --env-file=supabase/scripts/admin.local.env supabase/scripts/upload-data-pack.mjs path/to/hi4pi-sky-v1.rtpack
```

The script reads the header, stores the file as `<name>/v<version>-<sha256 prefix>.rtpack`,
registers it and makes it the active version of its name (the previous version becomes inactive).
Re-running it with the same file only activates it; a different file under the same name and
version is refused, so raise the version. Files above 50 MiB, or any file with `--resumable`, are
sent through the storage TUS endpoint in 6 MiB chunks, with a streaming SHA-256 and bounded
retries. The bucket accepts files up to 4 GiB (migration `20261209120000_data_packs_4gib.sql`), but
the storage service has its own global limit (`file_size_limit` in `supabase/config.toml`, 50 MiB
by default; the 44.7 MB sky pack fits). On a self-hosted server set `UPLOAD_FILE_SIZE_LIMIT` of the
storage service (in Coolify) to at least 4 GiB, and raise any proxy body limit, before uploading a
larger pack.

Members install a pack from the Data packs page. The download streams to disk from a signed link,
resumes after an interruption and can be cancelled; a pack can also be imported from a file.

## Releases and automatic updates

The app can update itself from the GitHub Releases of the repository it was built for. A tagged
release is built for macOS (Apple Silicon and Intel), Windows 10 and 11 (x64) and Linux (x64) by
`.github/workflows/release.yml`; installed apps compare their version with
`https://github.com/<owner>/<repo>/releases/latest/download/latest.json` on start, every five
minutes and on "Check for updates". Every update package is signed, and the app installs nothing
whose signature does not verify against the public key compiled into it. This feature is off
unless both update values below are set (by the workflow for CI builds, in `.env` for local builds).

### One-time setup

1. Generate the key pair:

   ```bash
   pnpm updater:keys
   ```

   The CLI asks for a password. The private key is written to `~/.tauri/<repository>.key` and is
   never printed; the script prints the public key and where each value goes. Keep the private key
   and its password: an app can only verify updates signed with the key it was built with.
2. In the GitHub repository, under Settings, Secrets and variables, Actions, add the secrets
   `TAURI_SIGNING_PRIVATE_KEY` (the content of the key file) and
   `TAURI_SIGNING_PRIVATE_KEY_PASSWORD`, and the variable `TAURI_UPDATER_PUBKEY` (the public
   key). The variables `VITE_SUPABASE_URL` and `VITE_SUPABASE_ANON_KEY` are optional and enable the
   shared archive in released builds. CI sets `VITE_UPDATE_REPO` from the repository itself.
3. Optional: a macOS app that opens without a Gatekeeper warning needs a paid Apple Developer
   Program membership and a "Developer ID Application" certificate. Only the Account Holder can
   create one. If Xcode refuses (it may list the Account Holder's role as Admin), create a
   certificate signing request in Keychain Access (Certificate Assistant, Request a Certificate
   From a Certificate Authority, saved to disk), upload it under Certificates on
   developer.apple.com, and open the downloaded `.cer` so that it joins its private key in the login
   keychain. Export the certificate with its private key from Keychain Access as a `.p12` with an
   export password, and create an app-specific password for your Apple Account at
   account.apple.com. Then set the four secrets (`gh` asks for each value) and two variables:

   ```bash
   base64 -i certificate.p12 | gh secret set APPLE_CERTIFICATE
   ```

   ```bash
   gh secret set APPLE_CERTIFICATE_PASSWORD
   ```

   ```bash
   gh secret set APPLE_ID
   ```

   ```bash
   gh secret set APPLE_PASSWORD
   ```

   ```bash
   gh variable set APPLE_SIGNING_IDENTITY --body "Developer ID Application: Name (TEAMID)"
   ```

   ```bash
   gh variable set APPLE_TEAM_ID --body TEAMID
   ```

   `APPLE_CERTIFICATE_PASSWORD` is the export password of the `.p12`, `APPLE_ID` the Apple Account
   email and `APPLE_PASSWORD` the app-specific password. With all six values the workflow signs
   the macOS app with the certificate and has Apple notarize it; with none it builds an ad-hoc
   signed app and shows a warning; with only some of them the run stops.
4. For builds on your own computer, add the same two update values to your local `.env`:

   ```bash
   VITE_UPDATE_REPO=owner/repository
   TAURI_UPDATER_PUBKEY=
   ```

   The committed `.env` must keep empty values. After filling it in locally, run
   `git update-index --skip-worktree .env` so that the values are never committed. Local builds use
   the values in the local `.env`; CI builds never read `.env` and take the repository from the
   workflow (`github.repository`) and the public key from the repository variable. Local builds do
   not need the private key; without it no update packages are produced, which is enough for
   development. With only one of the two values set, the build stops with an error. Development
   builds (`pnpm app:dev`) never update themselves, whatever `.env` says.

### Each release

1. Add a section for the new version to `CHANGELOG.md`, above the previous one:

   ```markdown
   ## [0.2.0] - 2026-12-01

   ### Added
   - ...

   ### Recorded data
   No change to recorded data.
   ```

   The subsections are `Added`, `Changed` and `Fixed` as needed. `Recorded data` is mandatory: it
   states any change to the recording format, units, calibration or processing, because users
   compare observations across versions. The section is the release text and the notes in the
   update dialog.
2. Set the version and check the notes:

   ```bash
   pnpm release 0.2.0
   ```

   The script requires a version greater than the current one and a valid changelog section. It
   writes the version to `package.json` (the single source, read by `tauri.conf.json`), to the
   Cargo workspace and to `Cargo.lock`, then prints the git commands below without running them.
   `--dry-run` shows the planned edits only.
3. Commit, tag and push:

   ```bash
   git add package.json Cargo.toml Cargo.lock CHANGELOG.md
   git commit -m "Release 0.2.0"
   git tag -a v0.2.0 -m "Release 0.2.0"
   git push origin HEAD v0.2.0
   ```

   The tag must be annotated (`-a`) and pushed by name, and it must equal the version in
   `package.json`; the workflow stops otherwise.

The workflow first checks the configuration, the tag against the version and the changelog
section, and runs the Rust and interface tests. It then builds and signs the four platforms into
a draft release and publishes it only when `latest.json` lists every platform, so users never see
a partial release. A missing update variable or secret, or an incomplete set of Apple values, fails
the run at the start with a message naming it. In a fork, enable workflows once in the repository's Actions tab, or no tag will trigger them.
If a release run fails, use "Re-run failed jobs", not "Re-run all jobs": the latter creates a
second draft release.

### What users see

An installed app shows an "Update available" mark in the sidebar and a dialog with the new version,
its size and the notes of every version it skips, newest first; changes to recorded data are
highlighted. The user chooses "Download and install" or "Later" and restarts the app to finish. The
update cannot be installed while an observation is recording.

### First installation and forks

From 0.2.1 the macOS app is signed with a Developer ID certificate and notarized by Apple, so it
opens without a warning. Version 0.2.0 was only ad-hoc signed: macOS shows "“PAU Radio Telescope”
Not Opened" and says Apple could not verify it is free of malware. Choose "Done", then "Open Anyway"
under System Settings, Privacy & Security, and confirm. The Windows installers are not code-signed,
so SmartScreen may warn about an unknown publisher; choose "More info" and then "Run anyway" (to be
confirmed on a Windows computer). The update signature described above is separate and protects
every later update on every platform. On Linux, `latest.json` lists the AppImage, deb and rpm
packages; self-updating has not been tested there.

A fork builds with its own key pair and repository, so the CI builds of a fork update from the
fork's releases only, and the original project's releases never reach them. Without its own Apple
values a fork's macOS app is ad-hoc signed (`"signingIdentity": "-"` in
`src-tauri/tauri.conf.json`) and its users see the 0.2.0 warning above. A local build updates
from whatever repository its `.env` names.

## Tests

| Command | Scope |
|---|---|
| `cargo test --workspace` | Physics, geometry, data packs and the HI4PI pack generator (`rt-core`), store and recording session (`rt-observe`), the command contract between interface and Rust and the processing's acceptance cases on synthetic recordings with the test pack (`src-tauri`) |
| `pnpm test` | Interface logic, merging of local and server observations, synchronisation, the upload flow against a fake server, the update check and release notes, the TypeScript side of the command contract, access-code derivation, team-list parsing, the build and release scripts |
| `pnpm test:rls` | Row-level security with two ordinary accounts and, if its code is given, an admin: reading, writing, invalidation and restoration |
| `pnpm test:integration` | End-to-end upload of an observation produced by the Rust code |

The acceptance cases also run against the real sky pack, which is not in the repository:
`RT_REAL_PACK=path/to/hi4pi-sky-v1.rtpack cargo test -p pau-radio-telescope --release --lib -- --ignored real_pack --nocapture --test-threads=1`.
With the 10° test pack the *l* = 60° profile has no edge the fit can place inside its window, so that
case checks that the run and the noise-free profile agree there is none; with the real pack all five
longitudes give v<sub>t</sub>.

The astronomy tests compare against `crates/rt-core/tests/fixtures/astro.json`; regenerate it with `python3 scripts/astro-fixtures.py` in a virtualenv that has `astropy` (developer machines only, no network needed).

The last two need a running Supabase. A local stack for them uses ports 55321 (API) and 55322
(database):

```bash
supabase start
```

Write the URL and keys from `supabase status` to the git-ignored
`supabase/scripts/dev.local.env`, create test accounts with `create-accounts.mjs`, and put their
codes in `supabase/scripts/dev-test.local.env` as `RT_TEST_A_CODE`, `RT_TEST_B_CODE` and optionally
`RT_TEST_ADMIN_CODE`.

## Data format

Each observation is a folder in the operating system's app data directory under `observations`
(macOS: `~/Library/Application Support/io.github.erimegeo.radiotelescope/observations/`):

```
<uuid>/meta.json        metadata: time, site, pointing, hardware, spectral format, source
<uuid>/spectra.f32le    float32 little-endian, row-major [spectrum][channel], no header
<uuid>/flags.u8         SK flag mask, ceil(channels/8) bytes per spectrum: channel k in byte k/8, bit k mod 8, LSB first; local only, never uploaded
<uuid>/sync.json        server record after upload or download: server, uploader, invalidation
<uuid>/processing.json  last processing run: parameters, every stage, results, data pack; local only, never uploaded
<uuid>.partial/         recording in progress or interrupted (recovered at the next start)
<uuid>.import/          download in progress (removed at the next start if interrupted)
```

Reading the spectra in Python:

```python
import numpy as np
spectra = np.fromfile("spectra.f32le", dtype="<f4").reshape(-1, channels)
```

Values are in raw units (uncalibrated power, bandpass not removed) unless the spectral format in
`meta.json` gives the unit as `kelvin`.

### Data packs

Reference data such as the HI sky model comes as a data pack (`.rtpack`), kept outside the app and,
apart from a coarse test pack, outside the repository. A pack is the 8 bytes `RTPACK1\n`, a u32 little-endian header length, a UTF-8 JSON
header (name, version, source with its MD5 and attribution, galactic CAR grid, LSRK radio velocity
axis, unit `K`, resolution) padded with spaces to a multiple of 8 bytes, then brightness
temperatures as float16 little-endian in `[b][l][v]` order (each direction's spectrum contiguous).

| Pack | Resolution (FWHM) | Grid | Channels | Size |
|---|---|---|---|---|
| `hi4pi-sky` v1 | 2.5° | 1°, l 0..359°, b −90..+90° (360 × 181) | 343 × 1.288 km/s | 44.7 MB |
| `hi4pi-sky-test` (`crates/rt-core/tests/fixtures`) | 10° | 4°, l 0..356°, b −88..+88° (90 × 45) | 171 × 2.576 km/s | 1.4 MB |

Both are made from the HI4PI 1.5° cube by Gaussian smoothing on the sphere with a kernel of
FWHM √(FWHM² − 1.5²), weighted by pixel solid angle. Attribution, shown wherever a pack is shown:
HI4PI Collaboration, Ben Bekhti, N., et al. 2016, A&A 594, A116; data: Zenodo,
doi:10.5281/zenodo.5500447 (CC BY 4.0).

To rebuild `hi4pi-sky`, download `hi4pi_1.5deg.fits` (360 MB) from Zenodo record 5500447 and run:

```bash
cargo run --release -p rt-core --example hi4pi_pack -- hi4pi_1.5deg.fits hi4pi-sky-v1.rtpack \
  --fwhm 2.5 --step 1 --source-md5 b66067c52605414310ba55ce6229053d
```

The test pack's command is in `crates/rt-core/tests/fixtures/README.md`.

#### Which pack suits a dish

The app smooths a pack to the dish's beam, θ_b = 70 λ/D (3.7° for 4 m), with a Gaussian kernel of
FWHM √(θ_b² − θ_p²), where θ_p is the pack's resolution. A pack serves a dish when this kernel is at
least 2.3548 grid steps wide (the FWHM of a Gaussian of one step σ), so that the smoothing is
resolved on the grid. The Data packs page shows "Suitable for dishes up to X m" (rounded down) and
"Recommended for your D m dish"; Live and Processing use the recommended installed pack when none is
chosen.

| Pack | Resolution (FWHM) | Grid | Size | Dishes up to |
|---|---|---|---|---|
| `hi4pi-sky` | 2.5° | 1° | 44.7 MB | 4.3 m |
| `hi4pi-sky-fine` | 0.5° | 0.25° | about 0.71 GB | 19.1 m |
| `hi4pi-sky-full` | 16.2′ (HI4PI full resolution) | 0.125° | about 2.85 GB | 36.9 m |

`hi4pi-sky-fine` and `hi4pi-sky-full` are built from the HI4PI HEALPix data (CDS J/A+A/594/A116)
and are not on the server yet. Packs load in chunks of at most 8 MiB, with one copy in memory.

## How to cite

If you use this software, please cite it as described in [`CITATION.cff`](CITATION.cff)
(GitHub shows a "Cite this repository" button).

## References

Values in the code and the interface carry a tag: **S** sourced (numbered below), **C** computed in
this project, **U** unverified, **T** a team decision.

- Binney, J., and Merrifield, M. 1998, *Galactic Astronomy*, Princeton University Press.
- Ewen, H. I., and Purcell, E. M. 1951, *Nature* 168, 356.
- GRAVITY Collaboration 2018, *Astronomy and Astrophysics* 615, L15.
- **[S32]** Hellwig, H., et al. 1970, *IEEE Transactions on Instrumentation and Measurement*
  IM-19, 200.
- HI4PI Collaboration, Ben Bekhti, N., et al. 2016, *Astronomy and Astrophysics* 594, A116; data:
  Zenodo, doi:10.5281/zenodo.5500447.
- Kerr, F. J., and Lynden-Bell, D. 1986, *Monthly Notices of the Royal Astronomical Society* 221,
  1023.
- Kraus, J. D. 1986, *Radio Astronomy*, 2nd ed., Cygnus-Quasar Books.
- Li, H.-Y., and Hu, J.-H. 2024, The rotation curve and spiral structure of the Milky Way from the
  hydrogen 21-cm line detection with a campus radio telescope, arXiv:2404.17893.
- McClure-Griffiths, N. M., and Dickey, J. M. 2007, *The Astrophysical Journal* 671, 427
  (arXiv:0708.0870).
- McClure-Griffiths, N. M., and Dickey, J. M. 2016, *The Astrophysical Journal* 831, 124
  (arXiv:1608.03683).
- Reid, M. J., et al. 2019, *The Astrophysical Journal* 885, 131.
- Rogers, A. E. E., and Kimball, L. 1999, Measurement of Galactic rotation curve using 21-cm
  hydrogen emission, Haystack Observatory SRT Memo 006.
- **[S28]** Ruze, J. 1966, Antenna tolerance theory: a review, *Proceedings of the IEEE* 54(4), 633.
- **[S8]** Phelps 2024, a home radio telescope with a 1 m dish, arXiv:2411.00057; the CHART project,
  arXiv:2307.11173.
- **[S21]** Radiometer equation, lecture notes, UC Davis Physics 122,
  [Radiometers.pdf](https://122.physics.ucdavis.edu/course/cosmology/sites/default/files/files/CMB/Radiometers.pdf).

## License

[PolyForm Noncommercial 1.0.0](LICENSE). The software may be used, copied, modified, forked and
shared for any noncommercial purpose, including personal use, study, research, teaching, and use by
charities, schools, universities and public research or government institutions. Commercial use,
including of modified versions, is not permitted; for commercial licensing, open an issue.
This makes the project source-available; it is not an OSI-approved open source license.
