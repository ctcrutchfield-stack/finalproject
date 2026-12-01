import os
import s3fs
import xarray as xr
import numpy as np
import pandas as pd
from io import BytesIO
from datetime import datetime
from concurrent.futures import ThreadPoolExecutor, as_completed

CSV_PATH = "data/california_goes_full_2023_2026.csv"
MAX_WORKERS = 16  # Fast parallel streaming (~60-90 seconds total)

CA_BOUNDS = {"lat_min": 32.0, "lat_max": 42.0, "lon_min": -126.0, "lon_max": -114.0}
REGIONS = {
    "norcal":  {"lat_min": 38.0, "lat_max": 42.0, "lon_min": -126.0, "lon_max": -119.5},
    "central": {"lat_min": 35.0, "lat_max": 38.0, "lon_min": -124.5, "lon_max": -117.5},
    "socal":   {"lat_min": 32.0, "lat_max": 35.0, "lon_min": -122.5, "lon_max": -114.0},
}

# High-confidence active fire Mask codes (10/30 = processed fire, 11/31 = saturated intense fire)
HIGH_CONF_FIRE_CODES = [10, 11, 30, 31]

def latlon_to_goes_radians(lat_deg, lon_deg, ds):
    proj = ds["goes_imager_projection"].attrs
    lon_0 = np.deg2rad(proj["longitude_of_projection_origin"])
    h = proj["perspective_point_height"]
    r_eq = proj["semi_major_axis"]
    r_pol = proj["semi_minor_axis"]
    e2 = 1.0 - (r_pol**2 / r_eq**2)

    lat = np.deg2rad(lat_deg)
    lon = np.deg2rad(lon_deg)
    phi_c = np.arctan((r_pol**2 / r_eq**2) * np.tan(lat))
    r_c = r_pol / np.sqrt(1.0 - e2 * np.cos(phi_c)**2)

    s_x = (h + r_eq) - r_c * np.cos(phi_c) * np.cos(lon - lon_0)
    s_y = -r_c * np.cos(phi_c) * np.sin(lon - lon_0)
    s_z = r_c * np.sin(phi_c)

    x = np.arcsin(-s_y / np.sqrt(s_x**2 + s_y**2 + s_z**2))
    y = np.arctan(s_z / s_x)
    return float(x), float(y)

def extract_fire_metrics(ds, bounds):
    x_min, y_min = latlon_to_goes_radians(bounds["lat_min"], bounds["lon_min"], ds)
    x_max, y_max = latlon_to_goes_radians(bounds["lat_max"], bounds["lon_max"], ds)

    x_slice = slice(min(x_min, x_max), max(x_min, x_max))
    y_slice = slice(max(y_min, y_max), min(y_min, y_max))

    mask_sub = ds["Mask"].sel(x=x_slice, y=y_slice).values
    power_sub = ds["Power"].sel(x=x_slice, y=y_slice).values

    active_fire = np.isin(mask_sub, HIGH_CONF_FIRE_CODES)
    pixel_count = int(np.sum(active_fire))

    if pixel_count == 0:
        return 0, 0.0, 0.0

    valid_power = power_sub[active_fire & ~np.isnan(power_sub)]
    total_frp = round(float(np.sum(valid_power)), 2) if len(valid_power) > 0 else 0.0
    max_frp = round(float(np.max(valid_power)), 2) if len(valid_power) > 0 else 0.0
    return pixel_count, total_frp, max_frp

def fetch_fire_for_date(date_str):
    fs = s3fs.S3FileSystem(anon=True)
    dt = datetime.strptime(date_str, "%Y-%m-%d")
    year = dt.year
    doy = dt.timetuple().tm_yday

    res = {
        "date": date_str,
        "ca_fire_pixels": 0,
        "ca_fire_frp_mw": 0.0,
        "ca_fire_max_mw": 0.0,
        "norcal_fire_frp_mw": 0.0,
        "central_fire_frp_mw": 0.0,
        "socal_fire_frp_mw": 0.0,
    }

    try:
        # 21:00 UTC (2:00 PM PDT) captures peak afternoon fire activity
        files = fs.ls(f"noaa-goes18/ABI-L2-FDCC/{year}/{doy:03d}/21/")
        if files:
            with fs.open(files[0], "rb") as f:
                ds = xr.open_dataset(BytesIO(f.read()), engine="h5netcdf")
                cnt, tot_frp, max_frp = extract_fire_metrics(ds, CA_BOUNDS)
                res["ca_fire_pixels"] = cnt
                res["ca_fire_frp_mw"] = tot_frp
                res["ca_fire_max_mw"] = max_frp

                for reg_name, reg_bounds in REGIONS.items():
                    _, r_frp, _ = extract_fire_metrics(ds, reg_bounds)
                    res[f"{reg_name}_fire_frp_mw"] = r_frp
                ds.close()
    except Exception:
        pass

    return res

def main():
    df = pd.read_csv(CSV_PATH)
    dates = df["date"].tolist()
    print(f"Enriching {len(dates)} rows in {CSV_PATH} with GOES-18 Wildfire FRP...")

    fire_results = {}
    completed = 0

    with ThreadPoolExecutor(max_workers=MAX_WORKERS) as executor:
        futures = {executor.submit(fetch_fire_for_date, d): d for d in dates}
        for future in as_completed(futures):
            row = future.result()
            fire_results[row["date"]] = row
            completed += 1
            if completed % 100 == 0 or completed == len(dates):
                print(f"[{completed}/{len(dates)}] Processed up to {row['date']} (FRP: {row['ca_fire_frp_mw']} MW)")

    fire_df = pd.DataFrame(list(fire_results.values()))
    # Drop old fire columns if re-running
    cols_to_drop = [c for c in fire_df.columns if c != "date" and c in df.columns]
    if cols_to_drop:
        df = df.drop(columns=cols_to_drop)

    merged = pd.merge(df, fire_df, on="date", how="left").sort_values("date")
    merged.to_csv(CSV_PATH, index=False)
    print(f"\nDone! Updated {CSV_PATH} with 6 wildfire columns.")

if __name__ == "__main__":
    main()