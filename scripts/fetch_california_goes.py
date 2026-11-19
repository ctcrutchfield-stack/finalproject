import os
import s3fs
import xarray as xr
import numpy as np
import pandas as pd
from io import BytesIO
from datetime import datetime, timedelta
from concurrent.futures import ThreadPoolExecutor, as_completed

# California + Offshore California Current Bounding Box
CA_BOUNDS = {
    "lat_min": 32.0,   # San Diego / Baja border
    "lat_max": 42.0,   # Oregon border
    "lon_min": -126.0, # ~200 miles offshore (California Current)
    "lon_max": -114.0  # Nevada / Arizona border
}

# Sub-regions to enrich your narrative (NorCal vs Central Coast vs SoCal)
REGIONS = {
    "norcal":  {"lat_min": 38.0, "lat_max": 42.0, "lon_min": -126.0, "lon_max": -119.5},
    "central": {"lat_min": 35.0, "lat_max": 38.0, "lon_min": -124.5, "lon_max": -117.5},
    "socal":   {"lat_min": 32.0, "lat_max": 35.0, "lon_min": -122.5, "lon_max": -114.0},
}

OUTPUT_PATH = "data/california_goes_full_2023_2026.csv"
MAX_WORKERS = 12  # Concurrent S3 streams

def latlon_to_goes_radians(lat_deg, lon_deg, ds):
    """Converts geographic (lat, lon) in degrees to GOES ABI Fixed Grid (x, y) radians."""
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

    if (h + r_eq) * ((h + r_eq) - s_x) < (s_y**2 + (r_eq**2 / r_pol**2) * s_z**2):
        raise ValueError("Point not visible from satellite.")

    x = np.arcsin(-s_y / np.sqrt(s_x**2 + s_y**2 + s_z**2))
    y = np.arctan(s_z / s_x)
    return float(x), float(y)

def slice_box(ds, var_name, bounds, kelvin_to_celsius=True):
    """Slices a GOES dataset to a lat/lon box and filters for good quality pixels."""
    x_min, y_min = latlon_to_goes_radians(bounds["lat_min"], bounds["lon_min"], ds)
    x_max, y_max = latlon_to_goes_radians(bounds["lat_max"], bounds["lon_max"], ds)

    x_slice = slice(min(x_min, x_max), max(x_min, x_max))
    y_slice = slice(max(y_min, y_max), min(y_min, y_max))

    # TPWC uses 'DQF_Overall', while LSTC and SSTF use 'DQF'
    dqf_var = "DQF_Overall" if "DQF_Overall" in ds.variables else "DQF"

    subset = ds[var_name].sel(x=x_slice, y=y_slice)
    dqf_sub = ds[dqf_var].sel(x=x_slice, y=y_slice)

    valid = subset.where(dqf_sub == 0)
    return (valid - 273.15) if kelvin_to_celsius else valid

def fetch_single_day(target_date):
    """Fetches Land Temp, Ocean Temp, and Moisture for one date."""
    fs = s3fs.S3FileSystem(anon=True)
    bucket = "noaa-goes18"
    year = target_date.year
    doy = target_date.timetuple().tm_yday
    date_str = target_date.strftime("%Y-%m-%d")

    row = {
        "date": date_str,
        "year": year,
        "month": target_date.month,
        "doy": doy
    }

    # 1. Land Surface Temperature (ABI-L2-LSTC) at 21:00 UTC (2:00 PM PDT)
    try:
        lst_files = fs.ls(f"{bucket}/ABI-L2-LSTC/{year}/{doy:03d}/21/")
        if lst_files:
            with fs.open(lst_files[0], "rb") as f:
                ds_lst = xr.open_dataset(BytesIO(f.read()), engine="h5netcdf")
                ca_lst = slice_box(ds_lst, "LST", CA_BOUNDS, kelvin_to_celsius=True)
                row["ca_land_mean_c"] = round(float(ca_lst.mean().values), 2)
                row["ca_land_p95_c"] = round(float(np.nanpercentile(ca_lst.values, 95)), 2)
                row["ca_land_std_c"] = round(float(ca_lst.std().values), 2)

                # Sub-region land temps
                for reg_name, reg_bounds in REGIONS.items():
                    reg_lst = slice_box(ds_lst, "LST", reg_bounds, kelvin_to_celsius=True)
                    row[f"{reg_name}_land_c"] = round(float(reg_lst.mean().values), 2)
                ds_lst.close()
    except Exception:
        pass

    # 2. Sea Surface Temperature (ABI-L2-SSTF) at 21:00 UTC
    try:
        sst_files = fs.ls(f"{bucket}/ABI-L2-SSTF/{year}/{doy:03d}/21/")
        if sst_files:
            with fs.open(sst_files[0], "rb") as f:
                ds_sst = xr.open_dataset(BytesIO(f.read()), engine="h5netcdf")
                ca_sst = slice_box(ds_sst, "SST", CA_BOUNDS, kelvin_to_celsius=True)
                row["ca_ocean_mean_c"] = round(float(ca_sst.mean().values), 2)
                row["ca_ocean_p95_c"] = round(float(np.nanpercentile(ca_sst.values, 95)), 2)

                # Sub-region ocean temps
                for reg_name, reg_bounds in REGIONS.items():
                    reg_sst = slice_box(ds_sst, "SST", reg_bounds, kelvin_to_celsius=True)
                    row[f"{reg_name}_ocean_c"] = round(float(reg_sst.mean().values), 2)
                ds_sst.close()
    except Exception:
        pass

    # 3. Atmospheric Moisture / Total Precipitable Water (ABI-L2-TPWC) at 21:00 UTC
    try:
        tpw_files = fs.ls(f"{bucket}/ABI-L2-TPWC/{year}/{doy:03d}/21/")
        if tpw_files:
            with fs.open(tpw_files[0], "rb") as f:
                ds_tpw = xr.open_dataset(BytesIO(f.read()), engine="h5netcdf")
                ca_tpw = slice_box(ds_tpw, "TPW", CA_BOUNDS, kelvin_to_celsius=False)
                row["ca_moisture_mean_mm"] = round(float(ca_tpw.mean().values), 2)
                row["ca_moisture_p95_mm"] = round(float(np.nanpercentile(ca_tpw.values, 95)), 2)
                row["ca_moisture_std_mm"] = round(float(ca_tpw.std().values), 2)

                valid_px = ca_tpw.values[~np.isnan(ca_tpw.values)]
                if len(valid_px) > 0:
                    row["ca_high_moisture_pct"] = round(float((valid_px > 30.0).mean() * 100), 2)
                ds_tpw.close()
    except Exception:
        pass

    if "ca_land_mean_c" in row and "ca_ocean_mean_c" in row:
        row["land_sea_gradient_c"] = round(row["ca_land_mean_c"] - row["ca_ocean_mean_c"], 2)

    return row

def build_full_dataset(start_date_str="2023-01-01", end_date_str="2026-11-15"):
    os.makedirs("data", exist_ok=True)
    start_dt = datetime.strptime(start_date_str, "%Y-%m-%d")
    end_dt = datetime.strptime(end_date_str, "%Y-%m-%d")

    all_dates = [start_dt + timedelta(days=i) for i in range((end_dt - start_dt).days + 1)]

    # Resume from existing file if interrupted
    existing_rows = {}
    if os.path.exists(OUTPUT_PATH):
        prev_df = pd.read_csv(OUTPUT_PATH)
        for _, r in prev_df.iterrows():
            existing_rows[r["date"]] = r.to_dict()

    dates_to_fetch = [d for d in all_dates if d.strftime("%Y-%m-%d") not in existing_rows]
    print(f"Total days: {len(all_dates)} | Already cached: {len(existing_rows)} | To fetch: {len(dates_to_fetch)}")

    completed = 0
    with ThreadPoolExecutor(max_workers=MAX_WORKERS) as executor:
        futures = {executor.submit(fetch_single_day, d): d for d in dates_to_fetch}

        for future in as_completed(futures):
            row = future.result()
            existing_rows[row["date"]] = row
            completed += 1

            if completed % 25 == 0 or completed == len(dates_to_fetch):
                df = pd.DataFrame(list(existing_rows.values())).sort_values("date")
                df.to_csv(OUTPUT_PATH, index=False)
                print(f"[{completed}/{len(dates_to_fetch)}] Checkpoint saved -> {row['date']} (Land: {row.get('ca_land_mean_c')}°C, Ocean: {row.get('ca_ocean_mean_c')}°C, Moisture: {row.get('ca_moisture_mean_mm')}mm)")

    print(f"\nDone! Full dataset saved to {OUTPUT_PATH} ({len(existing_rows)} rows).")

if __name__ == "__main__":
    build_full_dataset(start_date_str="2023-01-01", end_date_str="2026-11-15")