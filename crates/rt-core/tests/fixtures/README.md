# Test fixtures

## hi4pi-test.rtpack

A coarse HI sky data pack built from the HI4PI survey, used by the `rt-core` tests
(`pack::tests::committed_hi4pi_test_pack`). It is too coarse for science: 10° FWHM, 4° grid
(l = 0..356°, b = −88..+88°; 90 × 45 directions), 171 channels of 2.576 km/s (pairs of source
channels averaged), float16.

Data: HI4PI Collaboration, Ben Bekhti, N., et al. 2016, A&A 594, A116; data: Zenodo,
doi:10.5281/zenodo.5500447 (CC BY 4.0). Source file `hi4pi_1.5deg.fits`, MD5
`b66067c52605414310ba55ce6229053d`. The pack is a smoothed and resampled version of that cube.

Built with:

```bash
cargo run --release -p rt-core --example hi4pi_pack -- hi4pi_1.5deg.fits \
  crates/rt-core/tests/fixtures/hi4pi-test.rtpack \
  --fwhm 10 --step 4 --vbin 2 --name hi4pi-sky-test --source-md5 b66067c52605414310ba55ce6229053d
```

Size 1 385 860 bytes, SHA-256
`062985064b6f9a176d70368a18de9277baf57f343f30e25540cb642df876dded`. A rebuild gives a different
SHA-256 because the header records the build time (`createdAt`).
