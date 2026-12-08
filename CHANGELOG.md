# Changelog

All notable changes to PAU Radio Telescope are recorded here, following
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/). Each release has the subsections
`Added`, `Changed` and `Fixed` as needed, and always `Recorded data`, which states any change to
the recording format, units, calibration or processing. The section of a release is published as
its release notes and shown to users in the update dialog.

## [0.3.0] - 2026-12-08

### Added

- Live observing workspace: a toolbar for the source, frequency, integration and gain; the
  spectrum (mean, max hold or last, in MHz or km/s, with the rest-frequency line); the power of
  the whole band and of the zoomed range over time; a waterfall of every spectrum; and a side panel
  for interference, cursor, target, pointing, receiver and further settings.
- Astronomy: Julian date and sidereal time, horizontal, equatorial (J2000) and Galactic
  coordinates, the Sun's position and the LSR correction (solar motion 20 km/s towards RA 18h,
  Dec +30° (B1900), as astropy's LSRK). Checked against astropy to 0.05° and 0.05 km/s.
- The live screen shows the current (l, b), v_LSR at the cursor, the az/el to point at for a
  tracked target and the meridian elevation and transit times for drift scans.
- Interference detection: max hold and spectral kurtosis flags in every integration (Nita and
  Gary 2010), band-power bursts against the last 60 s, and steady lines in the 60 s mean.
- The synthetic source can add a steady carrier and random bursts to test the detectors.
- A rest frequency setting (HI preset or any value) and a center frequency from 24 MHz to
  2.2 GHz; the sidebar groups the tools of the planned observing hub.
- Data packs: reference data downloaded from the team server and kept on the computer. The first
  pack is the HI4PI all-sky HI survey (HI4PI Collaboration, Ben Bekhti et al. 2016, A&A 594,
  A116; CC BY 4.0) smoothed to 2.5° on a 1° grid, 343 velocity channels from −220 to +220 km/s,
  about 45 MB. The Data packs page installs, updates and removes packs or imports a file, and the
  sidebar shows "Data update" when the server has a newer version. Every install is checked
  against its SHA-256 and a damaged download never replaces a working pack; packs cannot change
  during a recording.
- Server: a `data_packs` table and a private storage bucket; admins publish a pack with
  `supabase/scripts/upload-data-pack.mjs`.

### Recorded data

- Observation schema version 2.
- New file `flags.u8`: the spectral-kurtosis flag mask of every spectrum, ceil(channels/8)
  bytes per spectrum, in the order of `spectra.f32le`. It stays on the computer and is not
  uploaded.
- `meta.json` gains, on the computer only: the rest frequency, the max-hold spectrum of the
  recording, an interference summary (flagged fraction, bursts, steady lines) and a reference
  flag (always false for now).
- The hardware record gains a numeric dish diameter (default 4 m), which is uploaded with the
  other hardware fields. Synthetic recordings store their interference settings with the
  synthetic parameters.
- Spectrum values and units are unchanged; schema 1 observations still open.

## [0.2.1] - 2026-12-08

### Changed

- The macOS app is signed with a Developer ID certificate and notarized by Apple, so it opens
  without a Gatekeeper warning.
- The dish tool starts from the 4 m reference design (was 3 m); the sidebar and the hardware
  fields say 4 m.
- The README describes the 4 m dish, the motorized azimuth-elevation mount and the first-open
  steps on macOS and Windows.

### Recorded data

No change to recorded data.

## [0.2.0] - 2026-12-08

### Added

- RTL-SDR source: the app reads raw samples through `rtl_sdr` (librtlsdr) and computes the
  spectra with its own FFT, at integration times down to 0.1 s.
- Zoom on the spectrum plot: drag across it to pick a frequency range, scroll over it, or use
  + and − (0 resets, Esc cancels a drag).

### Recorded data

- New source kind `sdr`.
- Its unit is raw power: the FFT periodogram |X|²/N² with a rectangular window, averaged over
  the N-sample blocks of one spectrum; the receiver's DC offset is not removed.
- The recorded integration time is the number of averaged blocks × N / f_s, so it can differ
  slightly from the time asked for.
- Synthetic recordings are unchanged.

## [0.1.0] - 2026-11-30

### Added

- Dish geometry tool with the rib cutting table.
- Synthetic spectrum source (band shape, Gaussian HI components, radiometer noise).
- Recording sessions with averaging, local storage and recovery of interrupted recordings.
- Live and saved spectrum plots.
- Optional shared archive on Supabase with access-code sign-in.

### Recorded data

First release.
