<div align="center">

# PAU Radio Telescope

**Observation and design software for a small 21 cm neutral-hydrogen radio telescope**

[![License: PolyForm Noncommercial 1.0.0](https://img.shields.io/badge/license-PolyForm%20Noncommercial%201.0.0-informational)](LICENSE)
![Platforms](https://img.shields.io/badge/platform-macOS%20%7C%20Windows-lightgrey)
![Rust](https://img.shields.io/badge/core-Rust-b7410e)
![Tauri 2](https://img.shields.io/badge/shell-Tauri%202-24c8db)
![Status](https://img.shields.io/badge/status-pre--observation-yellow)

</div>

The project aims to measure the rotation curve of the inner Milky Way with a 3 m dish by observing
the 21 cm hyperfine line of neutral hydrogen (HI) at a set of Galactic longitudes and applying the
tangent-point method. This repository holds the software: a dish design tool, a recording pipeline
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
- [Remote database (optional)](#remote-database-optional)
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
built yet.

| Component | Reference design |
|---|---|
| Reflector | 3 m prime-focus paraboloid, f/D = 0.40, 24 ribs, galvanized wire-mesh surface |
| Feed | Circular-waveguide ("cantenna") feed, 150 mm diameter |
| Front end | Low-noise amplifier with SAW band-pass filter (Nooelec SAWbird+ H1) |
| Receiver | RTL-SDR Blog V4, 2.4 MS/s complex sampling |
| Mount | Elevation only; drift scans across the meridian |

Quantities computed by the dish tool for this design:

| Quantity | Value | Expression |
|---|---:|---|
| Focal length | 1.200 m | *f* = (f/D)·D |
| Depth | 468.8 mm | *z*(R) = R²/(4f) |
| Rim angle | 64.0° | ψ₀ = 2 atan(D/(4f)) |
| Surface area | 7.72 m² | paraboloid |
| Half-power beamwidth | 4.9° | θ ≈ 70 λ/D |
| Surface efficiency (ε = 8 mm rms) | 0.80 | exp(−(4πε/λ)²) (Ruze 1966) |
| Gain (aperture efficiency 0.55) | 30.4 dBi | η (πD/λ)² |

<p align="center">
  <img src="docs/images/dish-geometry.jpg" alt="Dish geometry tool showing the inputs, the scaled cross-section and computed results" width="900">
  <br>
  <sub>Dish geometry tool: scaled cross-section, focal length, rib length and a rib cutting table exported as CSV.</sub>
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
    S["Spectrum source<br/>(synthetic; SDR planned)"] --> A["Averaging<br/>rt-core"]
    A --> R["Recording session<br/>rt-observe"]
    R --> D[("Local store<br/>meta.json + spectra.f32le")]
    D --> UI["Interface<br/>plot, metadata"]
    D -. optional .-> DB[("Shared archive<br/>Supabase")]
```

- **`rt-core`** (Rust): pure computation without I/O. Dish geometry, the spectrum format and source
  interface, the synthetic source and observation metadata with validation.
- **`rt-observe`** (Rust): recording sessions on a separate thread, the on-disk store, recovery of
  interrupted recordings.
- **Tauri shell** (Rust): exposes both crates to the interface as commands and events.
- **Interface** (React, TypeScript): dish tool, live plot, saved observations, shared records.
- **Shared archive** (optional, Supabase): observation metadata in Postgres with row-level
  security, spectrum files in object storage.

The synthetic source models the band shape, a set of Gaussian HI components and noise that obeys
the radiometer equation. It exists to exercise the pipeline end to end before hardware is
available and never substitutes for a measurement.

## Status

| Component | State |
|---|---|
| Dish geometry tool and rib cutting table | Implemented |
| Synthetic spectrum source | Implemented |
| Recording, averaging, local storage, crash recovery | Implemented |
| Live and saved spectrum plots | Implemented |
| Shared archive with access-code sign-in | Implemented (optional) |
| SDR input (RTL-SDR) | Planned |
| Calibration with a noise source (Y-factor) | Planned |
| Velocity axis and LSR correction | Planned |
| Tangent-velocity extraction and rotation curve | Planned |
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
are stored on this computer, and there is no sign-in or upload.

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
8 characters (`MIN_CODE_LENGTH`); without a user name the code is the only credential, so choose
its length for the data you keep. Accounts that own observations cannot be deleted until their
observations are removed.

## Tests

| Command | Scope |
|---|---|
| `cargo test --workspace` | Physics and geometry (`rt-core`), store and recording session (`rt-observe`), the command contract between interface and Rust (`src-tauri`) |
| `pnpm test` | Interface logic, the upload flow against a fake server, the TypeScript side of the command contract, access-code derivation, team-list parsing |
| `pnpm test:rls` | Row-level security with two ordinary accounts |
| `pnpm test:integration` | End-to-end upload of an observation produced by the Rust code |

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
<uuid>/sync.json        upload record; present only after upload
<uuid>.partial/         recording in progress or interrupted (recovered at the next start)
```

Reading the spectra in Python:

```python
import numpy as np
spectra = np.fromfile("spectra.f32le", dtype="<f4").reshape(-1, channels)
```

Values are in raw units (uncalibrated power, bandpass not removed) unless the spectral format in
`meta.json` gives the unit as `kelvin`.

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
- Kerr, F. J., and Lynden-Bell, D. 1986, *Monthly Notices of the Royal Astronomical Society* 221,
  1023.
- Kraus, J. D. 1986, *Radio Astronomy*, 2nd ed., Cygnus-Quasar Books.
- Li, H.-Y., and Hu, J.-H. 2024, The rotation curve and spiral structure of the Milky Way from the
  hydrogen 21-cm line detection with a campus radio telescope, arXiv:2404.17893.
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
