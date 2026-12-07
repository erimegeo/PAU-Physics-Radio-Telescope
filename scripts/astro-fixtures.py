"""Regenerate crates/rt-core/tests/fixtures/astro.json from astropy (developer machines only).

The app itself has no astropy dependency; the Rust tests compare rt_core::astro against this file.
No network access: IERS auto-download is off and dates beyond the bundled tables use degraded
accuracy, which is far below the 0.05 deg test tolerance.

lsrk_kms is the correction c with v_LSR = v_topo + c: astropy's barycentric radial-velocity
correction plus the projection of the Sun's LSRK motion onto the line of sight.
"""
import json
import pathlib

import astropy.units as u
import numpy as np
from astropy.coordinates import (AltAz, EarthLocation, Galactic, SkyCoord,
                                 get_sun)
from astropy.time import Time
from astropy.utils import iers

iers.conf.auto_download = False
iers.conf.iers_degraded_accuracy = "ignore"

LAT, LON, H = 37.78, 29.09, 350.0
SOLAR_MOTION_ICRS = np.array([0.28999706, -17.31726977, 10.00141199])  # astropy LSRK, km/s
UNIX = [1767268800, 1775001600, 1782864000, 1790812800, 1798761600, 1806537600]  # 2026-2027
site = EarthLocation(lat=LAT * u.deg, lon=LON * u.deg, height=H * u.m)

out = []
for unix in UNIX:
    t = Time(unix, format="unix")
    sun = get_sun(t)
    dirs = {
        "l30b0": SkyCoord(Galactic(l=30 * u.deg, b=0 * u.deg)).icrs,
        "cyga": SkyCoord(299.8682 * u.deg, 40.7339 * u.deg),
        "near_sun": SkyCoord(sun.ra, sun.dec + 3 * u.deg),
        "dec80": SkyCoord(120 * u.deg, 80 * u.deg),
    }
    for name, c in dirs.items():
        c = SkyCoord(c.ra, c.dec)  # ICRS
        altaz = c.transform_to(AltAz(obstime=t, location=site, pressure=0 * u.hPa))
        gal = c.galactic
        n = c.cartesian.xyz.value
        bary = c.radial_velocity_correction("barycentric", obstime=t, location=site).to(u.km / u.s).value
        out.append({
            "name": name, "unix": unix, "jd": t.jd,
            "lst_deg": t.sidereal_time("mean", longitude=LON * u.deg).deg,
            "ra_deg": c.ra.deg, "dec_deg": c.dec.deg,
            "az_deg": altaz.az.deg, "el_deg": altaz.alt.deg,
            "l_deg": gal.l.deg, "b_deg": gal.b.deg,
            "sun_ra_deg": sun.ra.deg, "sun_dec_deg": sun.dec.deg,
            "lsrk_kms": bary + float(SOLAR_MOTION_ICRS @ n),
        })

path = pathlib.Path(__file__).resolve().parent.parent / "crates/rt-core/tests/fixtures/astro.json"
path.write_text(json.dumps({"site": {"latitudeDeg": LAT, "longitudeDeg": LON, "heightM": H}, "cases": out}, indent=1))
print(f"{len(out)} cases -> {path}")
