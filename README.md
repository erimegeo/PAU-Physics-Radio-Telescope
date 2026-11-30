# PAU Radio Telescope

Desktop software for a small radio telescope that observes the 21 cm line of neutral hydrogen
(1420.405 MHz) to measure the rotation curve of the Milky Way. It was started by a team of physics
undergraduates at Pamukkale University (PAU), Türkiye, for a 3 m dish, but nothing in it is tied to
that site or dish.

The core is written in Rust, the interface in Tauri 2, React and TypeScript. It runs on macOS and
Windows.

- **Antenna design.** The first tool computes dish geometry: focal length, rib profile and a rib
  cutting table you can export as CSV.
- **Observation.** Records averaged spectra from a source, plots them live and saves every
  observation on this computer. Until an SDR is connected the source is synthetic: a model with a
  bandpass, Gaussian HI components and noise that follows the radiometer equation. It is clearly
  marked as synthetic everywhere.
- **Shared records (optional).** With a Supabase project, team members can upload observations and
  browse everyone's uploads.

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

## Local-only or with a remote database

The app is configured with the `.env` file in the project root. It is committed with empty values:

```bash
VITE_SUPABASE_URL=
VITE_SUPABASE_ANON_KEY=
```

- **Both empty (default):** a local-only build. Every tool works and observations are stored on this
  computer only. There is no sign-in, no upload and no shared records page; the sidebar says that
  the build has no remote database.
- **Both filled in:** the build connects to that Supabase project. Sign-in, upload and shared
  records appear.

The values are baked into the app at build time (`pnpm app:dev` and `pnpm app:build` read `.env`).
The packaged app may only connect to the server named in `.env`: its Content Security Policy is
generated from that value by `scripts/tauri-env-config.mjs`, and without a value it allows no remote
server at all.

After filling in `.env`, keep your values out of commits:

```bash
git update-index --skip-worktree .env
```

The `anon` key is meant to be public; row-level security in the database protects the data. The
`service_role` key bypasses every rule: never put it in `.env` or in the app.

## Setting up your own Supabase project

1. Create a project on [supabase.com](https://supabase.com) or self-host Supabase.
2. Apply the schema in `supabase/migrations/`, either with the Supabase CLI
   (`supabase link` then `supabase db push`) or by running the files in order in the SQL editor.
3. Disable public sign-ups (Authentication settings). Accounts are created by the team admin with
   the scripts below.
4. Put the project URL and `anon` key in `.env` and rebuild.

### Team accounts and access codes

Team members sign in with an **access code** only; no name or email is asked, the code identifies
the account. Under the hood Supabase Auth needs an email and a password: the password is the code,
and the email is a non-existent address derived from the code with a slow hash (PBKDF2-SHA256,
600 000 iterations; see `shared/access-code.mjs`). The app uses the same derivation to sign in and
the scripts use it to create accounts.

The scripts need the `service_role` key. Put `SUPABASE_URL` and `SUPABASE_SERVICE_ROLE_KEY` in a
git-ignored file such as `supabase/scripts/admin.local.env`.

1. Write the team list as `supabase/scripts/team.local.csv` (header `name;role`, role `member` or
   `admin`; see `supabase/scripts/team.example.csv`).
2. Create the accounts:

```bash
node --env-file=supabase/scripts/admin.local.env supabase/scripts/create-accounts.mjs supabase/scripts/team.local.csv
```

The script generates a random code for every new account (three groups of four characters, for
example `K7WM-3RXP-9TQD`, 60 bits) and writes the codes to
`supabase/scripts/access-codes-<date>.local.csv`, never to the screen. Hand the codes out, then
delete the file. A person who already has an account with the same name is skipped. An optional
third column `code` sets a code by hand. Spaces, dashes and letter case are ignored when signing
in.

To change a member's code (forgotten, leaked, or the member wants their own):

```bash
node --env-file=supabase/scripts/admin.local.env supabase/scripts/reset-code.mjs "Full Name"
```

This generates a new random code. Add `--ask` to type the code without showing it on screen, or
`--code=<code>` to pass it on the command line. The old code stops working at once; the member's
observations and role do not change.

- A code is at least 8 characters (spaces and dashes do not count) and every account has a
  different code. To require longer codes, change `MIN_CODE_LENGTH` in `shared/access-code.mjs`.
- Without a user name the code is the only protection: anyone who knows or guesses a code can use
  that account. Choose the code length for the data you keep.
- An account that has uploaded observations cannot be deleted (the database prevents orphaned
  records); delete its observations first.

## Tests

```bash
cargo test --workspace
```

```bash
pnpm test
```

The next two need a running Supabase (see below):

```bash
pnpm test:rls
```

```bash
pnpm test:integration
```

| Command | What it checks |
|---|---|
| `cargo test --workspace` | Physics (`rt-core`), the local observation store and recording session (`rt-observe`), the contract between the interface and the Rust commands (`src-tauri`) |
| `pnpm test` | Pure interface functions, the upload flow against a fake server, the TypeScript side of the command contract, access code derivation, team list parsing |
| `pnpm test:rls` | Row-level security: with two ordinary accounts, who can read, insert, update and delete what |
| `pnpm test:integration` | Uploads a real observation produced by Rust with the app's own code, reads it with another account, deletes it |

### Local Supabase for the automated tests

Requirements: Docker and the [Supabase CLI](https://supabase.com/docs/guides/local-development/cli/getting-started).
The local stack uses ports 55321 (API) and 55322 (database) instead of the defaults, so it does not
clash with another Supabase project on the same computer.

```bash
supabase start
```

```bash
supabase status
```

The schema in `supabase/migrations/` is applied automatically. Write the URL and keys to the
git-ignored file `supabase/scripts/dev.local.env`: `SUPABASE_URL`, `SUPABASE_ANON_KEY`,
`SUPABASE_SERVICE_ROLE_KEY`. Create test accounts:

```bash
node --env-file=supabase/scripts/dev.local.env supabase/scripts/create-accounts.mjs supabase/scripts/test-accounts.local.csv
```

The tests read the accounts' access codes from `supabase/scripts/dev-test.local.env`:
`RT_TEST_A_CODE`, `RT_TEST_B_CODE` and optionally `RT_TEST_ADMIN_CODE`.

```bash
supabase stop
```

## Project layout

| Folder | Contents |
|---|---|
| `crates/rt-core` | Pure computation library: dish geometry, spectrum source interface, synthetic source, observation metadata. No file, network or clock access. |
| `crates/rt-observe` | Recording: the local observation store, the recording session, settings. Independent of Tauri. |
| `src-tauri` | The Tauri shell. Exposes both crates to the interface as commands and events. |
| `src` | The React interface. `src/tools/registry.ts` builds the sidebar. |
| `supabase` | Schema (`migrations`), account scripts (`scripts`), row-level security tests (`tests`), local test stack (`config.toml`). |
| `shared` | Access code derivation used by both the app and the scripts. |
| `scripts` | Build helpers. |
| `tests/integration` | End-to-end upload test. |

## Observation data on disk

Observations live in the operating system's app data folder, under `observations`
(macOS: `~/Library/Application Support/io.github.erimegeo.radiotelescope/observations/`).
One folder per observation:

```
<uuid>/meta.json        metadata
<uuid>/spectra.f32le    little-endian 32-bit floats, spectrum × channel, row by row, no header
<uuid>/sync.json        only if uploaded: when, and by whom
<uuid>.partial/         a recording in progress; recovered on the next start if the app quits
```

To read the spectra in Python: `numpy.fromfile("spectra.f32le", dtype="<f4").reshape(-1, channels)`.

## Adding a tool

1. A module under `crates/rt-core/src/`: input and output types, a `compute` function and tests.
2. A command in `src-tauri/src/commands.rs`, registered in the list in `lib.rs`.
3. A page under `src/tools/<name>/` and one line in `src/tools/registry.ts`.

Rust code is formatted with `cargo fmt --all` (`rustfmt.toml`).

## References

Values in the code and the interface carry a tag: **S** sourced (number below), **C** computed in
this project, **U** unverified, **T** a team decision.

- **S8** HI rest frequency and small-dish HI practice: Phelps, a home radio telescope with a 1 m
  dish, arXiv:2411.00057; the CHART project, arXiv:2307.11173.
- **S21** Radiometer equation σ = T<sub>sys</sub>/√(Δν·t): lecture notes, UC Davis Physics 122,
  [Radiometers.pdf](https://122.physics.ucdavis.edu/course/cosmology/sites/default/files/files/CMB/Radiometers.pdf).
- **S28** Surface efficiency exp(−(4πε/λ)²): J. Ruze, "Antenna tolerance theory: a review",
  Proc. IEEE 54(4), 1966.
- **S32** HI hyperfine frequency 1 420 405 751.768 Hz: Hellwig et al., IEEE Trans. Instrum. Meas.
  IM-19 (1970).

## License

[PolyForm Noncommercial 1.0.0](LICENSE). You may use, copy, modify, fork and share this software
for any noncommercial purpose: personal use, study, research, teaching, and use by charities,
schools, universities and public research or government institutions. Commercial use, including
of modified versions, is not permitted. For commercial licensing, open an issue.

This makes the project source-available; it is not an OSI-approved open source license.
