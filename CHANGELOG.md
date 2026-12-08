# Changelog

All notable changes to PAU Radio Telescope are recorded here, following
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/). Each release has the subsections
`Added`, `Changed` and `Fixed` as needed, and always `Recorded data`, which states any change to
the recording format, units, calibration or processing. The section of a release is published as
its release notes and shown to users in the update dialog.

## [0.4.0] - 2026-12-08

### Added

- Data processing page: open an observation on this computer (one only on the server is downloaded
  first), mark its ON and reference ranges on the waterfall and set each step in the side panel. The
  stages Raw and Flagged are drawn against frequency, Bandpass and Calibrated against v_LSR
  increasing to the right; the calibrated profile can show the data pack's profile of the same
  directions and the residual. Every change is processed again after 150 ms, and the run exports
  as CSV with the recording's source and every parameter in its header.
- Calibration by a manual system temperature; by the Y factor of a hot-load and a cold-sky
  recording, T_rx = (T_hot − Y·T_cold)/(Y − 1) and T_sys = T_rx + T_cold, defaults 290 K and 10 K
  (arXiv:0903.0562; Pozar, Microwave Engineering); or by a least-squares fit of the profile to the
  HI4PI model of the same directions over the line window. T_B = T_A/η with η = 0.7, an assumed
  team value.
- References for the bandpass: a separate sky recording, whose own hydrogen from the data pack is
  taken into account, T = (P_on/P_ref)·(T_sys + T_ref) − T_sys (position switching; NRAO GBT
  calibration notes, Morgan 2019); a 50 Ω load at the receiver input, scaled by the system
  temperature on the load; or other spectra of the same recording, for a drift scan by default the
  10 minutes outside the ON range where the pack's hydrogen is weakest. A drift scan's ON spectra
  can be chosen by a target (l, b): those within half the beam width of it.
- Interference flagging after recording: samples more than k = 5 robust standard deviations
  (1.4826 × MAD, Rousseeuw and Croux 1993) from each channel's running median over 61 spectra, and
  whole spectra whose band power departs the same way, together with the recorded spectral-kurtosis
  mask.
- LSR regridding: each spectrum is divided by the reference on the frequency axis, where the
  bandpass is fixed, and only then moved to the LSR velocity grid with its own correction and
  averaged.
- Baseline: a polynomial of degree 0 to 3 (default 1) fitted outside the line window, which by
  default is where the pack's T_B exceeds 0.5 K, widened by 10 km/s on each side.
- Terminal velocity: v_t is fitted to the upper edge of the line as three error functions,
  T(v) = Σ a_i erfc((v − v_t)/Δv_i) with a_i ≥ 0 and the widths Δv_i = 6.3, 12.3 and 25.9 km/s
  held fixed (McClure-Griffiths and Dickey 2007, ApJ 671, 427, Eq. 4, mirrored for the first
  quadrant; the widths are their cold, warm and fast components), over the unsmoothed T_B from
  40 km/s below to 30 km/s above the threshold crossing, with v_t tried in steps of 0.05 km/s. Then
  R = R0 sin l and V = v_t + V0 sin l (Binney and Merrifield 1998) with the IAU constants 8.5 kpc
  and 220 km/s (Kerr and Lynden-Bell 1986) or 8.15 kpc and 236 km/s (Reid et al. 2019). On the
  HI4PI pack with the 4 m beam the fit gives 129.7, 109.0, 81.2, 66.3 and 40.1 km/s at l = 20°,
  30°, 40°, 50° and 60°.
- Threshold crossing, shown beside v_t for comparison and placing the fit's window: the largest
  velocity where T_B smoothed over 2.5 km/s, about two HI4PI channels, exceeds max(3σ, 1 K).
  Brightness-threshold methods over-estimate the terminal velocity (McClure-Griffiths and Dickey
  2007); with the 3.7° beam of a 4 m dish the crossing lies 14 to 24 km/s above the fitted v_t at
  l = 20° to 60° on the HI4PI pack. The smoothing keeps noise on the shallow edge of the line from
  moving the crossing outward, by 2.9 to 12.3 km/s on the raw 0.25 km/s channels in 12 synthetic
  test runs.
- Results: v_t with the rms of its fit, the threshold crossing, R, V(R) with the R0 and V0 used, the
  mean (l, b), the rms of the residual against the pack's profile next to the rms the radiometer
  equation predicts for the ON and reference times, the flagged share, T_sys and the data pack used.
  The calibrated profile marks v_t, and the threshold crossing more lightly.
- Rotation curve: V against R for every observation on this computer whose processing found a
  tangent velocity and that is not marked invalid, all with the chosen constants, beside a flat
  curve at V0 and, with the IAU constants, the HI rotation curve Θ(R) = Θ0·(0.171·R/R0 + 0.889) for
  3 to 8 kpc (McClure-Griffiths and Dickey 2016, ApJ 831, 124, §5.1), which was derived with them.
  A synthetic recording's point is hollow and named as simulated. A point opens its observation,
  and the points export as CSV with their source, v_t, the threshold crossing, the constants, the
  method and their sources.
- Synthetic recordings can take their HI line from the HI4PI data pack instead of the built-in
  components: η·T_B of the profile smoothed to the beam, toward where the dish points at each
  spectrum's time and shifted by that spectrum's LSR correction.
- While tracking, the live panel suggests a reference direction: within 10° of the target's
  elevation, at least 10° high 15 minutes later, where the pack's hydrogen is weakest
  (W = ∫T_B dv; N_HI = 1.823 × 10¹⁸ W cm⁻², Dickey and Lockman 1990).
- A recording can be marked as a reference recording; lists show it, and the processing page offers
  the nearest compatible reference recordings first. Tracking the suggested direction marks the
  recording, until another target is set.

### Recorded data

- Synthetic recordings made with the pack sky store it in `meta.synthetic.sky` (pack name, version,
  SHA-256 and η), which is uploaded with the other synthetic parameters.
- `meta.reference` is now set: true for a recording marked as a reference. It stays on the
  computer.
- New file `processing.json` next to the spectra: the last processing run of the observation, its
  request (ranges, reference, calibration, pack and parameters) and its result (the channel means,
  every series on the velocity grid, the results with v_t, its fit window, amplitudes and rms and
  the threshold crossing, the pack's name, version, SHA-256 and attribution, the warnings), with its
  own schema version 1, the app version and the time. Each run replaces it; it stays on the
  computer and is never uploaded.
- Spectrum values, units and the observation schema (version 2) are unchanged.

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
