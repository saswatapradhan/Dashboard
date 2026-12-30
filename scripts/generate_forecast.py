"""
One-time generator for a synthetic "client-submitted" quarterly sales forecast.

Builds data/forecast.xlsx from the actuals in data/leads.csv, as if a sales ops
team had set targets before each quarter. Re-running this overwrites the file.
Use forecast_to_json.py to refresh data/forecast.json after edits.
"""

import os

import numpy as np
import pandas as pd
from openpyxl.styles import Font

SEED = 42
GLOBAL_LABEL = "Global"

DEFAULT_MULT = (1.0, 0.06)   # (mean, std dev)
ANOMALY_MULT = (1.35, 0.05)  # forecast set before the conversion collapse was known
ANOMALY_REGION = "APAC"      # matches the planted anomaly in generate_data.py
ANOMALY_QUARTER = "Q4 2026"

DATE_COLS = ["created_date", "mql_date", "sql_date", "opportunity_date", "proposal_date", "closed_date"]
TOP_FUNNEL = ["Leads", "MQL", "SQL"]
LATE_FUNNEL = ["Opportunity", "Proposal", "ClosedWon", "Revenue"]
METRICS = TOP_FUNNEL + LATE_FUNNEL
FORECAST_COLS = [f"Forecast_{m}" for m in METRICS]

SUBMITTERS = ["Sales Ops Team", "FP&A - Sales Ops", "Revenue Planning Team"]


def quarter_label(period):
    return f"Q{period.quarter} {period.year}"


def load_leads(path):
    # keep_default_na=False stops pandas from reading the region "NA" as missing.
    df = pd.read_csv(path, keep_default_na=False, na_values=[""], parse_dates=DATE_COLS)
    return df


def build_quarters(df):
    """Calendar quarters that start inside the data range (skips a few stray days at the start)."""
    first, last = df["created_date"].min(), df["created_date"].max()
    quarters = pd.period_range(first, last, freq="Q")
    return [q for q in quarters if q.start_time >= first]


def compute_actuals(df, quarters, regions):
    won = df[df["current_stage"] == "Closed Won"]
    # (rows counted, date column used to assign each row to a quarter)
    count_rules = {
        "Leads": (df, "created_date"),
        "MQL": (df[df["mql_date"].notna()], "created_date"),
        "SQL": (df[df["sql_date"].notna()], "created_date"),
        "Opportunity": (df, "opportunity_date"),
        "Proposal": (df, "proposal_date"),
        "ClosedWon": (won, "closed_date"),
    }

    index = pd.MultiIndex.from_product([quarters, regions], names=["Quarter", "Region"])
    actuals = pd.DataFrame(index=index)
    for metric, (rows, date_col) in count_rules.items():
        rows = rows[rows[date_col].notna()]
        actuals[metric] = rows.groupby([rows[date_col].dt.to_period("Q"), "region"]).size()
    # Revenue counts Closed Won only; lost deals also carry a closed_date and deal_value.
    actuals["Revenue"] = won.groupby([won["closed_date"].dt.to_period("Q"), "region"])["deal_value"].sum()
    actuals = actuals.fillna(0).round().astype(int)
    actuals.index = pd.MultiIndex.from_tuples(
        [(quarter_label(q), r) for q, r in actuals.index], names=["Quarter", "Region"]
    )
    return add_global_rows(actuals)


def add_global_rows(regional):
    """Insert a Global row (sum of regions) at the top of each quarter."""
    frames = []
    for quarter, group in regional.groupby(level="Quarter", sort=False):
        total = pd.DataFrame([group.sum()], index=pd.MultiIndex.from_tuples(
            [(quarter, GLOBAL_LABEL)], names=["Quarter", "Region"]))
        frames += [total, group]
    return pd.concat(frames)


def build_forecast(actuals, rng):
    regional = actuals[actuals.index.get_level_values("Region") != GLOBAL_LABEL]
    forecast = regional.copy()
    for (quarter, region), row in regional.iterrows():
        for metric in METRICS:
            is_anomaly = region == ANOMALY_REGION and quarter == ANOMALY_QUARTER and metric in LATE_FUNNEL
            mean, std = ANOMALY_MULT if is_anomaly else DEFAULT_MULT
            # Round before rolling up so Global always equals the sum of the regions.
            forecast.loc[(quarter, region), metric] = max(0, int(round(row[metric] * rng.normal(mean, std))))
    return add_global_rows(forecast)


def to_sheet(forecast, quarters, rng):
    sheet = forecast.rename(columns=lambda m: f"Forecast_{m}").reset_index()
    submitted, submitter = {}, {}
    for i, q in enumerate(quarters):
        lead_days = int(rng.integers(10, 16))
        submitted[quarter_label(q)] = (q.start_time - pd.Timedelta(days=lead_days)).date()
        submitter[quarter_label(q)] = SUBMITTERS[i % len(SUBMITTERS)]
    sheet["Last_Updated"] = sheet["Quarter"].map(submitted)
    sheet["Updated_By"] = sheet["Quarter"].map(submitter)
    return sheet[["Quarter", "Region", *FORECAST_COLS, "Last_Updated", "Updated_By"]]


def write_excel(sheet, path):
    with pd.ExcelWriter(path, engine="openpyxl") as writer:
        sheet.to_excel(writer, sheet_name="Forecast", index=False)
        ws = writer.sheets["Forecast"]
        ws.freeze_panes = "A2"
        for column in ws.columns:
            header = column[0]
            header.font = Font(bold=True)
            for cell in column[1:]:
                if header.value == "Forecast_Revenue":
                    cell.number_format = "#,##0"
                elif header.value == "Last_Updated":
                    cell.number_format = "yyyy-mm-dd"
            width = max(len(str(cell.value)) for cell in column)
            ws.column_dimensions[header.column_letter].width = width + 4


def print_validation_summary(actuals, forecast):
    print(f"Total rows: {len(forecast)}")

    print(f"\n{GLOBAL_LABEL} forecast for {ANOMALY_QUARTER}:")
    for metric, value in forecast.loc[(ANOMALY_QUARTER, GLOBAL_LABEL)].items():
        print(f"  Forecast_{metric:<12} {value:>12,}")

    print(f"\n{ANOMALY_REGION} {ANOMALY_QUARTER}, actual vs forecast:")
    print(f"  {'Metric':<12}{'Actual':>12}{'Forecast':>12}{'Actual/Fcst':>14}")
    key = (ANOMALY_QUARTER, ANOMALY_REGION)
    for metric in LATE_FUNNEL:
        actual, target = actuals.loc[key, metric], forecast.loc[key, metric]
        print(f"  {metric:<12}{actual:>12,}{target:>12,}{actual / target:>14.1%}")

    print(f"\nRollup check for {ANOMALY_QUARTER} ({GLOBAL_LABEL} vs sum of regions):")
    group = forecast.loc[ANOMALY_QUARTER]
    region_sum = group.drop(index=GLOBAL_LABEL).sum()
    for metric in METRICS:
        status = "OK" if group.loc[GLOBAL_LABEL, metric] == region_sum[metric] else "MISMATCH"
        print(f"  {metric:<12}{group.loc[GLOBAL_LABEL, metric]:>12,}{region_sum[metric]:>12,}  {status}")


def main():
    base_dir = os.path.dirname(os.path.abspath(__file__))
    data_dir = os.path.join(base_dir, "..", "data")
    rng = np.random.default_rng(SEED)

    df = load_leads(os.path.join(data_dir, "leads.csv"))
    regions = sorted(df["region"].dropna().unique())
    quarters = build_quarters(df)

    actuals = compute_actuals(df, quarters, regions)
    forecast = build_forecast(actuals, rng)
    write_excel(to_sheet(forecast, quarters, rng), os.path.join(data_dir, "forecast.xlsx"))

    print("Wrote data/forecast.xlsx")
    print_validation_summary(actuals, forecast)


if __name__ == "__main__":
    main()
