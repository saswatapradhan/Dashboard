"""
Synthetic B2B lead-to-conversion dataset for the PayPal Sales Analytics Dashboard.

Models leads moving through: Lead -> MQL -> SQL -> Opportunity -> Proposal -> Closed Won,
with drop-off to Closed Lost possible at any stage.

A deliberate anomaly is planted: Outbound-sourced leads in APAC show a sharp
SQL -> Opportunity conversion drop in the final 6 weeks of the window, so the
dashboard's insight engine has a real signal to find later.
"""

import json
import os
import random
from datetime import date, timedelta

import numpy as np
import pandas as pd
from faker import Faker

fake = Faker()
random.seed(42)
np.random.seed(42)

N_LEADS = 8000
WINDOW_DAYS = 180
ANOMALY_WINDOW_DAYS = 42
TODAY = date(2026, 12, 28)

STAGES = ["Lead", "MQL", "SQL", "Opportunity", "Proposal", "Closed Won"]
STAGE_DATE_FIELD = {
    "MQL": "mql_date", "SQL": "sql_date", "Opportunity": "opportunity_date",
    "Proposal": "proposal_date", "Closed Won": "closed_date",
}

LEAD_SOURCES = {"Paid Search": 0.25, "Referral": 0.15, "Webinar": 0.20, "Outbound": 0.25, "Partner": 0.15}
SEGMENTS = {"SMB": 0.45, "Mid-Market": 0.35, "Enterprise": 0.20}
REGIONS = {"NA": 0.40, "EMEA": 0.30, "APAC": 0.20, "LATAM": 0.10}
SALES_REPS = [f"{fake.first_name()} {fake.last_name()[0]}." for _ in range(12)]
LOST_REASONS = ["Budget", "Competitor", "No response", "Timing", "No fit"]

BASE_ADVANCE_PROB = {"Lead": 0.55, "MQL": 0.50, "SQL": 0.45, "Opportunity": 0.55, "Proposal": 0.60}
SEGMENT_MODIFIER = {"SMB": 0.95, "Mid-Market": 1.0, "Enterprise": 1.1}
STAGE_DWELL_DAYS = {"Lead": (2, 6), "MQL": (3, 10), "SQL": (4, 10), "Opportunity": (7, 21), "Proposal": (5, 18)}

def weighted_choice(options: dict):
    return np.random.choice(list(options.keys()), p=list(options.values()))


def generate_lead(lead_id: int) -> dict:
    created_date = TODAY - timedelta(days=int(np.random.randint(0, WINDOW_DAYS)))
    source, segment, region = weighted_choice(LEAD_SOURCES), weighted_choice(SEGMENTS), weighted_choice(REGIONS)

    record = {
        "lead_id": f"L-{lead_id:05d}", "created_date": created_date.isoformat(),
        "lead_source": source, "segment": segment, "region": region,
        "sales_rep": random.choice(SALES_REPS),
        "mql_date": None, "sql_date": None, "opportunity_date": None,
        "proposal_date": None, "closed_date": None,
        "current_stage": "Lead", "deal_value": None, "lost_reason": None,
    }

    cursor_date = created_date
    days_left = (TODAY - created_date).days

    for i, stage in enumerate(STAGES[:-1]):
        next_stage = STAGES[i + 1]
        prob = BASE_ADVANCE_PROB[stage] * SEGMENT_MODIFIER[segment]

        in_anomaly_window = (TODAY - created_date).days <= ANOMALY_WINDOW_DAYS
        if stage == "SQL" and source == "Outbound" and region == "APAC" and in_anomaly_window:
            prob *= 0.35  # planted anomaly

        prob = min(prob, 0.95)
        lo, hi = STAGE_DWELL_DAYS[stage]
        dwell = int(np.random.randint(lo, hi + 1))

        if days_left < dwell:
            break  # not enough time has passed — lead stays genuinely in-flight

        if np.random.random() > prob:
            record["current_stage"] = "Closed Lost"
            record["lost_reason"] = random.choice(LOST_REASONS)
            record["closed_date"] = (cursor_date + timedelta(days=dwell)).isoformat()
            break

        cursor_date += timedelta(days=dwell)
        days_left -= dwell
        record["current_stage"] = next_stage
        record[STAGE_DATE_FIELD[next_stage]] = cursor_date.isoformat()

        if next_stage == "Opportunity":
            base_value = {"SMB": 5000, "Mid-Market": 25000, "Enterprise": 90000}[segment]
            record["deal_value"] = int(np.random.normal(base_value, base_value * 0.3))

    return record


def main():
    base_dir = os.path.dirname(os.path.abspath(__file__))
    out_dir = os.path.join(base_dir, "..", "data")

    leads = [generate_lead(i + 1) for i in range(N_LEADS)]
    df = pd.DataFrame(leads)

    df.to_csv(os.path.join(out_dir, "leads.csv"), index=False)
    with open(os.path.join(out_dir, "leads.json"), "w") as f:
        json.dump(leads, f, indent=2)

    print(f"Generated {len(leads)} leads.")
    print(df["current_stage"].value_counts())

    print("\nReached-stage counts (cumulative funnel):")
    print(f"  Lead:        {len(df)}")
    for field in ["mql_date", "sql_date", "opportunity_date", "proposal_date"]:
        print(f"  {field}: {df[field].notna().sum()}")
    resolved = df[df['current_stage'].isin(['Closed Won', 'Closed Lost'])]
    win_rate = (resolved['current_stage'] == 'Closed Won').sum() / len(resolved)
    print(f"  Closed Won:  {(df['current_stage'] == 'Closed Won').sum()}")
    print(f"Win rate among resolved leads: {win_rate:.2%}")


if __name__ == "__main__":
    main()