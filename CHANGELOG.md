# Changelog

All notable changes to PAU Radio Telescope are recorded here, following
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/). Each release has the subsections
`Added`, `Changed` and `Fixed` as needed, and always `Recorded data`, which states any change to
the recording format, units, calibration or processing. The section of a release is published as
its release notes and shown to users in the update dialog.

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
