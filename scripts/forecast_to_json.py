"""
Convert the editable forecast workbook (data/forecast.xlsx) into data/forecast.json
for the dashboard. Re-run this whenever the workbook is updated.
"""

import json
import os
import sys

import pandas as pd

SHEET_NAME = "Forecast"
FORECAST_COLS = [
    f"Forecast_{m}" for m in ["Leads", "MQL", "SQL", "Opportunity", "Proposal", "ClosedWon", "Revenue"]
]
COLUMNS = ["Quarter", "Region", *FORECAST_COLS, "Last_Updated", "Updated_By"]


def to_number(value):
    number = float(value)
    return int(number) if number.is_integer() else number


def read_forecast(path):
    # keep_default_na=False stops pandas from reading the region "NA" as missing.
    df = pd.read_excel(path, sheet_name=SHEET_NAME, engine="openpyxl",
                       keep_default_na=False, na_values=[""], dtype=object)
    df.columns = [str(c).strip() for c in df.columns]
    missing = [c for c in COLUMNS if c not in df.columns]
    if missing:
        sys.exit(f"Missing columns in '{SHEET_NAME}' sheet: {', '.join(missing)}")

    df = df[COLUMNS].dropna(how="all")
    for col in ["Quarter", "Region"]:
        df[col] = df[col].fillna("").astype(str).str.strip()
        if (df[col] == "").any():
            sys.exit(f"Blank {col} on Excel row {df.index[df[col] == ''][0] + 2}")
    dupes = df[df.duplicated(["Quarter", "Region"])]
    if not dupes.empty:
        sys.exit(f"Duplicate row for {dupes.iloc[0]['Quarter']} / {dupes.iloc[0]['Region']}")

    for col in FORECAST_COLS:
        df[col] = pd.to_numeric(df[col], errors="coerce")
        bad = df[col].isna()
        if bad.any():
            sys.exit(f"Missing or non-numeric {col} on Excel row {df.index[bad][0] + 2}")

    df["Last_Updated"] = pd.to_datetime(df["Last_Updated"], errors="coerce")
    bad = df["Last_Updated"].isna()
    if bad.any():
        sys.exit(f"Missing or invalid Last_Updated on Excel row {df.index[bad][0] + 2}")
    return df


def to_records(df):
    records = []
    for row in df.to_dict("records"):
        record = {"Quarter": row["Quarter"], "Region": row["Region"]}
        record.update({col: to_number(row[col]) for col in FORECAST_COLS})
        record["Last_Updated"] = row["Last_Updated"].date().isoformat()
        record["Updated_By"] = "" if pd.isna(row["Updated_By"]) else str(row["Updated_By"]).strip()
        records.append(record)
    return records


def main():
    base_dir = os.path.dirname(os.path.abspath(__file__))
    data_dir = os.path.join(base_dir, "..", "data")

    records = to_records(read_forecast(os.path.join(data_dir, "forecast.xlsx")))
    with open(os.path.join(data_dir, "forecast.json"), "w", encoding="utf-8") as f:
        json.dump(records, f, indent=2)

    quarters = list(dict.fromkeys(r["Quarter"] for r in records))
    print(f"Converted {len(records)} rows to data/forecast.json")
    print(f"Quarters found ({len(quarters)}): {', '.join(quarters)}")


if __name__ == "__main__":
    main()
