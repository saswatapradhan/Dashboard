const FUNNEL_STAGES = [
  { key: "Lead", reached: () => true },
  { key: "MQL", reached: (lead) => Boolean(lead.mql_date) },
  { key: "SQL", reached: (lead) => Boolean(lead.sql_date) },
  { key: "Opportunity", reached: (lead) => Boolean(lead.opportunity_date) },
  { key: "Proposal", reached: (lead) => Boolean(lead.proposal_date) },
  { key: "Closed Won", reached: (lead) => lead.current_stage === "Closed Won" },
];

const MS_PER_DAY = 1000 * 60 * 60 * 24;
const TODAY = new Date("2026-12-28");
const OUTBOUND_APAC_LOW_CONFIDENCE_N = 5;
const SEGMENT_SOURCES = ["Paid Search", "Referral", "Webinar", "Outbound", "Partner"];
const SEGMENT_REGIONS = ["NA", "EMEA", "APAC", "LATAM"];
const LOW_SAMPLE_THRESHOLD = 10;

function cssToken(name, fallback) {
  const value = getComputedStyle(document.documentElement).getPropertyValue(name).trim();
  return value || fallback;
}

function dashboardColors() {
  return {
    navy: cssToken("--navy", "#001c64"),
    blue: cssToken("--blue", "#0070ba"),
    blueDark: cssToken("--blue-dark", "#003087"),
    sky: cssToken("--sky", "#009cde"),
    skyLight: cssToken("--sky-light", "#4db8e8"),
    good: cssToken("--color-good", "#1f9d6a"),
    warning: cssToken("--color-warning", "#d4a017"),
    bad: cssToken("--color-bad", "#c2410c"),
    accent: cssToken("--color-accent", "#e85d04"),
    neutral: cssToken("--color-neutral", "#7a8499"),
    card: cssToken("--card", "#ffffff"),
    blueFill: cssToken("--blue-fill", "rgba(0, 112, 186, 0.12)"),
    accentFill: cssToken("--accent-fill", "rgba(232, 93, 4, 0.12)"),
  };
}

function funnelColors() {
  const colors = dashboardColors();
  return [colors.navy, colors.blueDark, colors.blue, colors.sky, colors.skyLight, colors.good];
}

function lostReasonColors() {
  const colors = dashboardColors();
  return {
    Budget: colors.navy,
    Competitor: colors.blue,
    "No fit": colors.sky,
    "No response": colors.good,
    Timing: colors.accent,
    Unknown: colors.neutral,
  };
}

async function loadJson(path, label) {
  const response = await fetch(path);
  if (!response.ok) {
    throw new Error(`Failed to load ${label} (${response.status})`);
  }
  return response.json();
}

async function loadData() {
  return loadJson("data/leads.json", "leads data");
}

async function loadForecastData() {
  return loadJson("data/forecast.json", "forecast data");
}

async function loadSpendData() {
  return loadJson("data/marketing_spend.json", "marketing spend data");
}

function computeFunnelCounts(leads) {
  return FUNNEL_STAGES.map((stage) => ({
    stage: stage.key,
    count: leads.filter(stage.reached).length,
  }));
}

function rateToPercent(converted, total) {
  if (total === 0) return null;
  return (converted / total) * 100;
}

function monthKeyFromDate(value) {
  if (value == null || value === "") return null;
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return null;
  return date.toISOString().slice(0, 7);
}

function formatMonthDisplay(monthKey) {
  const [year, month] = String(monthKey).split("-").map(Number);
  const names = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
  if (!year || !month || month < 1 || month > 12) return monthKey;
  return `${names[month - 1]} ${year}`;
}

const FUNNEL_STAGE_DATE = {
  Lead: (lead) => lead.created_date,
  MQL: (lead) => lead.mql_date,
  SQL: (lead) => lead.sql_date,
  Opportunity: (lead) => lead.opportunity_date,
  Proposal: (lead) => lead.proposal_date,
  "Closed Won": (lead) => (lead.current_stage === "Closed Won" ? lead.closed_date : null),
};
const UNIFIED_TREND_ALL_REGIONS = "ALL";
const UNIFIED_TREND_LOW_SAMPLE_N = OUTBOUND_APAC_LOW_CONFIDENCE_N;
const UNIFIED_TREND_GAP_PP = 5;
const UNIFIED_TREND_MOVE_PP = 1;
const UNIFIED_TREND_LOOKBACK = 3;

function monthlyTrendMonths(leads) {
  return ForecastEngine.computeMoMTrend(leads).map((row) => row.periodLabel);
}

function funnelStageTransitions() {
  return FUNNEL_STAGES.slice(0, -1).map((stage, index) => {
    const next = FUNNEL_STAGES[index + 1];
    return {
      key: `${stage.key}|${next.key}`,
      fromStage: stage.key,
      toStage: next.key,
      label: `${stage.key} → ${next.key}`,
      reachedFrom: stage.reached,
      reachedTo: next.reached,
      fromDate: FUNNEL_STAGE_DATE[stage.key],
    };
  });
}

function detectLeadRegions(leads) {
  const present = [...new Set(leads.map((lead) => lead.region).filter(Boolean))];
  const preferred = SEGMENT_REGIONS.filter((region) => present.includes(region));
  const extras = present.filter((region) => !SEGMENT_REGIONS.includes(region)).sort();
  return preferred.concat(extras);
}

function computeStageTransitionTrend(leads, { fromStage, toStage, region = UNIFIED_TREND_ALL_REGIONS, months } = {}) {
  const transition = funnelStageTransitions().find(
    (item) => item.fromStage === fromStage && item.toStage === toStage
  );
  const monthList = months || monthlyTrendMonths(leads);
  if (!transition) {
    return monthList.map((month) => ({
      month,
      fromCount: 0,
      toCount: 0,
      rate: null,
      isLowConfidence: true,
    }));
  }

  const buckets = new Map(monthList.map((month) => [month, { fromCount: 0, toCount: 0 }]));
  leads.forEach((lead) => {
    if (region !== UNIFIED_TREND_ALL_REGIONS && lead.region !== region) return;
    if (!transition.reachedFrom(lead)) return;
    const month = monthKeyFromDate(transition.fromDate(lead));
    const bucket = month ? buckets.get(month) : null;
    if (!bucket) return;
    bucket.fromCount += 1;
    if (transition.reachedTo(lead)) bucket.toCount += 1;
  });

  return monthList.map((month) => {
    const bucket = buckets.get(month);
    return {
      month,
      fromCount: bucket.fromCount,
      toCount: bucket.toCount,
      rate: rateToPercent(bucket.toCount, bucket.fromCount),
      isLowConfidence: bucket.fromCount < UNIFIED_TREND_LOW_SAMPLE_N,
    };
  });
}

function formatTrendRate(rate) {
  return rate == null || !Number.isFinite(rate) ? "n/a" : `${rate.toFixed(1)}%`;
}

function pickBestTrendMonth(rows) {
  const scored = rows.filter((row) => row.rate != null && Number.isFinite(row.rate));
  const confident = scored.filter((row) => !row.isLowConfidence);
  const pool = confident.length ? confident : scored;
  if (!pool.length) return null;
  return pool.reduce((best, row) => (row.rate > best.rate ? row : best));
}

function pickWorstTrendMonth(rows) {
  const scored = rows.filter((row) => row.rate != null && Number.isFinite(row.rate));
  const confident = scored.filter((row) => !row.isLowConfidence);
  const pool = confident.length ? confident : scored;
  if (!pool.length) return null;
  return pool.reduce((worst, row) => (row.rate < worst.rate ? row : worst));
}

function unifiedTrendInsightLines(overallRows, regionRows, { fromStage, toStage, region }) {
  const focusRows = region === UNIFIED_TREND_ALL_REGIONS ? overallRows : regionRows;
  const focusLabel = region === UNIFIED_TREND_ALL_REGIONS ? "Overall" : region;
  const best = pickBestTrendMonth(focusRows);
  const line1 = best
    ? `Best month: ${best.month} (${formatTrendRate(best.rate)} conversion${best.isLowConfidence ? ", low-confidence sample" : ""}).`
    : `Best month: no ${fromStage}→${toStage} conversion data for ${focusLabel}.`;

  let line2 = "";
  if (region !== UNIFIED_TREND_ALL_REGIONS) {
    const paired = overallRows
      .map((overall, index) => ({ overall, region: regionRows[index] }))
      .filter(
        (pair) =>
          pair.overall.rate != null &&
          pair.region.rate != null &&
          !pair.region.isLowConfidence
      );
    if (paired.length) {
      const meanGap =
        paired.reduce((sum, pair) => sum + (pair.overall.rate - pair.region.rate), 0) / paired.length;
      if (Math.abs(meanGap) >= UNIFIED_TREND_GAP_PP) {
        const direction = meanGap > 0 ? "below" : "above";
        line2 = `${region} ${fromStage}→${toStage} is ${Math.abs(meanGap).toFixed(1)} points ${direction} Overall on average.`;
      }
    }
  }

  if (!line2) {
    const confident = focusRows.filter((row) => row.rate != null && !row.isLowConfidence);
    const recent = confident.slice(-UNIFIED_TREND_LOOKBACK);
    if (recent.length >= 2) {
      const delta = recent[recent.length - 1].rate - recent[0].rate;
      const direction =
        delta > UNIFIED_TREND_MOVE_PP ? "improving" : delta < -UNIFIED_TREND_MOVE_PP ? "declining" : "flat";
      line2 = `Last ${recent.length} months are ${direction} (${formatTrendRate(recent[0].rate)} → ${formatTrendRate(recent[recent.length - 1].rate)}).`;
    }
  }

  if (!line2) {
    const worst = pickWorstTrendMonth(focusRows);
    line2 = worst
      ? `Worst month: ${worst.month} (${formatTrendRate(worst.rate)} conversion${worst.isLowConfidence ? ", low-confidence sample" : ""}).`
      : `No second insight is available for ${focusLabel} ${fromStage}→${toStage}.`;
  }

  return [line1, line2];
}

function logUnifiedTrendValidation(leads) {
  const months = monthlyTrendMonths(leads);
  const overall = computeStageTransitionTrend(leads, {
    fromStage: "SQL",
    toStage: "Opportunity",
    region: UNIFIED_TREND_ALL_REGIONS,
    months,
  });
  const apac = computeStageTransitionTrend(leads, {
    fromStage: "SQL",
    toStage: "Opportunity",
    region: "APAC",
    months,
  });
  console.log("Unified monthly conversion trend validation");
  console.table(
    months.map((month, index) => ({
      month,
      overallRate: overall[index].rate == null ? null : Number(overall[index].rate.toFixed(2)),
      overallN: overall[index].fromCount,
      apacRate: apac[index].rate == null ? null : Number(apac[index].rate.toFixed(2)),
      apacN: apac[index].fromCount,
      apacLowConfidence: apac[index].isLowConfidence,
    }))
  );
}

const SEGMENT_TRANSITIONS = {
  sqlToOpportunity: {
    reachedFrom: (lead) => lead.sql_date != null,
    converted: (lead) => lead.opportunity_date != null,
  },
  mqlToSql: {
    reachedFrom: (lead) => lead.mql_date != null,
    converted: (lead) => lead.mql_date != null && lead.sql_date != null,
  },
};

function computeSegmentationGrid(leads, transitionKey = "sqlToOpportunity") {
  const transition = SEGMENT_TRANSITIONS[transitionKey] || SEGMENT_TRANSITIONS.sqlToOpportunity;
  const grid = {};

  SEGMENT_SOURCES.forEach((source) => {
    grid[source] = {};
    SEGMENT_REGIONS.forEach((region) => {
      const subset = leads.filter(
        (lead) => lead.lead_source === source && lead.region === region
      );
      const n = subset.filter(transition.reachedFrom).length;
      const converted = subset.filter(transition.converted).length;
      grid[source][region] = {
        n,
        rate: n === 0 ? null : (converted / n) * 100,
      };
    });
  });

  return grid;
}

function heatClassForRate(rate) {
  if (rate < 15) return "heat-red";
  if (rate < 25) return "heat-orange";
  if (rate <= 40) return "heat-yellow";
  return "heat-green";
}

function renderSegmentationTable(grid, tableId = "segmentation-table") {
  const table = document.getElementById(tableId);
  if (!table) return;

  const headerCells = ['<th scope="col"></th>']
    .concat(SEGMENT_REGIONS.map((region) => `<th scope="col">${region}</th>`))
    .join("");

  const bodyRows = SEGMENT_SOURCES.map((source) => {
    const cells = SEGMENT_REGIONS.map((region) => {
      const cell = grid[source][region];
      const classes = ["heatmap-cell"];

      if (cell.rate == null) {
        classes.push("empty");
        return `<td class="${classes.join(" ")}"><span class="heatmap-rate">—</span></td>`;
      }

      const lowSample = cell.n < LOW_SAMPLE_THRESHOLD;
      if (lowSample) {
        classes.push("low-sample");
      } else {
        classes.push(heatClassForRate(cell.rate));
      }

      const meta = lowSample ? `(n=${cell.n}) · low sample` : `(n=${cell.n})`;
      return `<td class="${classes.join(" ")}"><span class="heatmap-rate">${cell.rate.toFixed(1)}%</span><span class="heatmap-meta">${meta}</span></td>`;
    }).join("");

    return `<tr><th scope="row">${source}</th>${cells}</tr>`;
  }).join("");

  table.innerHTML = `<thead><tr>${headerCells}</tr></thead><tbody>${bodyRows}</tbody>`;
}

function flattenSegmentationGrid(grid) {
  const rows = [];
  SEGMENT_SOURCES.forEach((source) => {
    SEGMENT_REGIONS.forEach((region) => {
      const cell = grid[source][region];
      rows.push({
        source,
        region,
        n: cell.n,
        rate: cell.rate,
        lowSample: cell.n < LOW_SAMPLE_THRESHOLD,
      });
    });
  });
  return rows;
}

function readRenderedHeatmap(tableId) {
  const table = document.getElementById(tableId);
  if (!table) return [];

  return [...table.querySelectorAll("tbody tr")].map((row) => ({
    source: row.cells[0].textContent.trim(),
    cells: SEGMENT_REGIONS.map((region, index) => ({
      region,
      text: row.cells[index + 1].textContent.trim(),
      lowSample: row.cells[index + 1].classList.contains("low-sample"),
    })),
  }));
}

function logSegmentationHeatmapValidation(sqlOpportunityGrid, mqlSqlGrid) {
  const mqlRows = flattenSegmentationGrid(mqlSqlGrid);
  console.log("Segmentation heatmap validation");
  console.log("a. MQL→SQL grid");
  console.table(
    mqlRows.map((row) => ({
      leadSource: row.source,
      region: row.region,
      n: row.n,
      rate: row.rate,
      renderedRate: row.rate == null ? "—" : `${row.rate.toFixed(1)}%`,
    }))
  );

  const renderedSql = readRenderedHeatmap("segmentation-table");
  const sqlMismatches = [];
  SEGMENT_SOURCES.forEach((source, sourceIndex) => {
    SEGMENT_REGIONS.forEach((region, regionIndex) => {
      const cell = sqlOpportunityGrid[source][region];
      const expectedRate = cell.rate == null ? "—" : `${cell.rate.toFixed(1)}%`;
      const expectedText = cell.rate == null
        ? "—"
        : `${expectedRate}(n=${cell.n})${cell.n < LOW_SAMPLE_THRESHOLD ? " · low sample" : ""}`;
      const rendered = renderedSql[sourceIndex]?.cells[regionIndex];
      const renderedText = rendered ? rendered.text.replace(/\s+/g, "") : "";
      if (!rendered || renderedText !== expectedText.replace(/\s+/g, "")) {
        sqlMismatches.push({
          source,
          region,
          expectedRate,
          expectedN: cell.n,
          rendered: rendered ? rendered.text : null,
        });
      }
    });
  });
  console.log("b. Existing SQL→Opportunity heatmap matches generalized grid");
  console.table([
    {
      cellsChecked: SEGMENT_SOURCES.length * SEGMENT_REGIONS.length,
      mismatchCount: sqlMismatches.length,
    },
  ]);
  if (sqlMismatches.length) console.table(sqlMismatches);

  const lowSampleCells = mqlRows.filter((row) => row.lowSample);
  console.log("c. MQL→SQL cells with n < 10");
  console.table([
    {
      lowSampleCount: lowSampleCells.length,
      cells: lowSampleCells.map((row) => `${row.source} + ${row.region} (n=${row.n})`).join(" | ") || "none",
    },
  ]);
  if (lowSampleCells.length) console.table(lowSampleCells);
}

function formatCacCurrency(value) {
  if (value == null || !Number.isFinite(value)) return "—";
  return new Intl.NumberFormat("en-US", {
    style: "currency",
    currency: "USD",
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  }).format(value);
}

function formatRoiMultiple(value) {
  return value == null || !Number.isFinite(value) ? "—" : `${value.toFixed(2)}x`;
}

function renderChannelPerformance(channelSummary, channelPerformance) {
  const table = document.getElementById("channel-performance-table");
  const note = document.getElementById("channel-performance-note");
  if (!table || !note || !window.CacRoiEngine) return;

  const summary = [...channelSummary].sort(
    (a, b) => (b.cohortROI || 0) - (a.cohortROI || 0)
  );
  const performance = channelPerformance;
  const immatureRow = performance.find(
    (row) => row.Quarter === "Q4 2026" && row.Region === "APAC" && row.Lead_Source === "Outbound"
  );
  const liveRoi = formatRoiMultiple(immatureRow?.cohortROI);

  table.innerHTML = `<thead><tr>
      <th scope="col">Lead Source</th>
      <th scope="col">Total Spend</th>
      <th scope="col">Leads Acquired</th>
      <th scope="col">CAC</th>
      <th scope="col">Cohort ROI</th>
    </tr></thead><tbody>${summary
      .map(
        (row) => `<tr>
        <th scope="row">${row.Lead_Source}</th>
        <td>${formatCurrency(row.Spend)}</td>
        <td>${Number(row.leadsCreated).toLocaleString("en-US")}</td>
        <td>${formatCacCurrency(row.CAC)}</td>
        <td>${formatRoiMultiple(row.cohortROI)}</td>
      </tr>`
      )
      .join("")}</tbody>`;

  note.textContent = `ROI reflects mature quarters only — Q4 2026 is excluded as its cohort hasn't fully closed yet (currently tracking at ${liveRoi}, likely to settle lower given this quarter's conversion anomaly).`;
  logChannelPerformanceValidation(summary, immatureRow, note.textContent);
}

function formatScorecardRate(value) {
  return value == null || !Number.isFinite(value) ? "—" : `${value.toFixed(1)}%`;
}

function renderRepScorecard(rows) {
  const table = document.getElementById("rep-scorecard-table");
  if (!table || !window.RepScorecardEngine) return;

  table.innerHTML = `<thead><tr>
      <th scope="col">Rep</th>
      <th scope="col">Region</th>
      <th scope="col">Leads Owned</th>
      <th scope="col">SQL→Opportunity Rate</th>
      <th scope="col">Win Rate</th>
      <th scope="col">Closed Won Revenue</th>
    </tr></thead><tbody>${rows
      .map(
        (row) => `<tr>
        <th scope="row">${row.owner}</th>
        <td>${row.region}</td>
        <td>${Number(row.leadsOwned).toLocaleString("en-US")}</td>
        <td>${formatScorecardRate(row.sqlToOpportunityRate)}</td>
        <td>${formatScorecardRate(row.winRate)}</td>
        <td>${formatCurrency(row.closedWonRevenue)}</td>
      </tr>`
      )
      .join("")}</tbody>`;

  logRepScorecardValidation(rows);
}

function formatAgingAvgValue(value) {
  return value == null || !Number.isFinite(value) ? "—" : formatCurrency(value);
}

function opportunityAgingStaleNote(aging) {
  const valuePct =
    aging.stalePercentOfValue == null || !Number.isFinite(aging.stalePercentOfValue)
      ? "n/a"
      : `${aging.stalePercentOfValue.toFixed(1)}%`;
  return `${valuePct} of open pipeline value (${Number(aging.staleCount).toLocaleString("en-US")} deals) has been open 90+ days.`;
}

function renderOpportunityAging(leads, aging) {
  const table = document.getElementById("opportunity-aging-table");
  const staleNote = document.getElementById("opportunity-aging-stale-note");
  if (!table || !window.ForecastEngine) return null;

  table.innerHTML = `<thead><tr>
      <th scope="col">Bucket</th>
      <th scope="col">Count</th>
      <th scope="col">Total Value</th>
      <th scope="col">Avg Value</th>
    </tr></thead><tbody>${aging.buckets
      .map(
        (row) => `<tr>
        <th scope="row">${row.bucket}</th>
        <td>${Number(row.count).toLocaleString("en-US")}</td>
        <td>${formatCurrency(row.totalValue)}</td>
        <td>${formatAgingAvgValue(row.avgValue)}</td>
      </tr>`
      )
      .join("")}</tbody>`;

  if (staleNote) {
    staleNote.classList.add("opportunity-aging-stale-note");
    staleNote.textContent = opportunityAgingStaleNote(aging);
  }

  logOpportunityAgingValidation(leads, aging);
  return aging;
}

function logOpportunityAgingValidation(leads, aging) {
  const openLeads = leads.filter(
    (lead) => lead.current_stage === "Opportunity" || lead.current_stage === "Proposal"
  );
  const bucketCountSum = aging.buckets.reduce((sum, row) => sum + row.count, 0);
  const renderedRows = [...document.querySelectorAll("#opportunity-aging-table tbody tr")];

  console.log("Opportunity Aging validation");
  console.log("a. All 4 buckets with count, totalValue, avgValue");
  console.table(
    aging.buckets.map((row) => ({
      bucket: row.bucket,
      count: row.count,
      totalValue: row.totalValue,
      avgValue: row.avgValue,
    }))
  );

  console.log("b. Stale 90+ share");
  console.table([
    {
      staleCount: aging.staleCount,
      staleValue: aging.staleValue,
      stalePercentOfCount: aging.stalePercentOfCount,
      stalePercentOfValue: aging.stalePercentOfValue,
      renderedStaleNote: document.getElementById("opportunity-aging-stale-note")?.textContent.trim() || "",
    },
  ]);

  console.log("c. Bucket count sum vs currently-open Opportunity + Proposal leads");
  console.table([
    {
      bucketCountSum,
      currentlyOpenCount: openLeads.length,
      countsMatch: bucketCountSum === openLeads.length,
      renderedRowCount: renderedRows.length,
    },
  ]);

  const staleLeads = openLeads
    .map((lead) => {
      const created = new Date(lead.created_date);
      const ageDays = Math.floor((TODAY - created) / MS_PER_DAY);
      return {
        lead_id: lead.lead_id,
        current_stage: lead.current_stage,
        created_date: lead.created_date,
        ageDays,
        olderThan90Days: ageDays > 90,
      };
    })
    .filter((row) => row.ageDays > 90)
    .sort((a, b) => b.ageDays - a.ageDays);
  const spotChecks = staleLeads.slice(0, 3);
  const staleBucket = aging.buckets.find((row) => row.bucket === "90+ days");

  console.log("d. Spot-check 90+ days bucket against created_date older than 90 days before today");
  console.table([
    {
      asOf: TODAY.toISOString().slice(0, 10),
      staleBucketCount: staleBucket?.count ?? 0,
      independentlyOlderThan90: staleLeads.length,
      spotCheckCount: spotChecks.length,
      allSpotChecksOlderThan90: spotChecks.every((row) => row.olderThan90Days),
    },
  ]);
  if (spotChecks.length) {
    console.table(spotChecks);
  } else {
    console.log("No currently-open Opportunity or Proposal leads are older than 90 days in this snapshot.");
  }
}

function logRepScorecardValidation(rows) {
  const SKILL_CLIP_MIN = 0.75;
  const SKILL_CLIP_MAX = 1.25;
  // Win rate compounds SQL→Opportunity and later close steps, plus sampling noise.
  const WILD_OUTLIER_MIN = 0.6;
  const WILD_OUTLIER_MAX = 1.7;

  console.log("Rep Scorecard validation");
  console.log("a. All reps, sorted by win rate");
  console.table(
    rows.map((row) => ({
      rep: row.owner,
      region: row.region,
      leadsOwned: row.leadsOwned,
      sqlToOpportunityRate: row.sqlToOpportunityRate,
      winRate: row.winRate,
      closedWonRevenue: row.closedWonRevenue,
      closedCount: row.closedCount,
      wonCount: row.wonCount,
    }))
  );

  const rated = rows.filter((row) => row.winRate != null && Number.isFinite(row.winRate));
  const closedTotal = rated.reduce((sum, row) => sum + row.closedCount, 0);
  const wonTotal = rated.reduce((sum, row) => sum + row.wonCount, 0);
  const overallWinRate = closedTotal === 0 ? null : (wonTotal / closedTotal) * 100;
  const winRates = rated.map((row) => row.winRate);
  const minWinRate = winRates.length ? Math.min(...winRates) : null;
  const maxWinRate = winRates.length ? Math.max(...winRates) : null;
  const winRateRatio = minWinRate ? maxWinRate / minWinRate : null;

  const relativeRows = rated.map((row) => {
    const relativeWinRate = overallWinRate ? row.winRate / overallWinRate : null;
    return {
      rep: row.owner,
      winRate: row.winRate,
      relativeWinRate,
      insideSkillClip:
        relativeWinRate != null && relativeWinRate >= SKILL_CLIP_MIN && relativeWinRate <= SKILL_CLIP_MAX,
      wildOutlier:
        relativeWinRate == null || relativeWinRate < WILD_OUTLIER_MIN || relativeWinRate > WILD_OUTLIER_MAX,
    };
  });

  console.log("b. Win-rate spread versus generator skill variance (±10-15%, clipped to 0.75-1.25x)");
  console.table([
    {
      repCount: rows.length,
      overallWinRate,
      minWinRate,
      maxWinRate,
      maxOverMin: winRateRatio,
      skillClip: `${SKILL_CLIP_MIN}-${SKILL_CLIP_MAX}`,
      wildOutlierCount: relativeRows.filter((row) => row.wildOutlier).length,
    },
  ]);
  console.table(relativeRows);

  const fingerprints = new Map();
  rows.forEach((row) => {
    const key = [
      row.leadsOwned,
      row.sqlToOpportunityRate == null ? "null" : row.sqlToOpportunityRate.toFixed(6),
      row.winRate == null ? "null" : row.winRate.toFixed(6),
      row.closedWonRevenue,
    ].join("|");
    if (!fingerprints.has(key)) fingerprints.set(key, []);
    fingerprints.get(key).push(row.owner);
  });
  const duplicateGroups = [...fingerprints.values()].filter((owners) => owners.length > 1);
  console.log("c. Duplicate rep fingerprints (leads owned + SQL→Opportunity + win rate + revenue)");
  console.table([
    {
      duplicateGroupCount: duplicateGroups.length,
      duplicateGroups: duplicateGroups.map((owners) => owners.join(", ")).join(" | ") || "none",
    },
  ]);
}

function logChannelPerformanceValidation(summary, immatureRow, noteText) {
  const renderedRows = [...document.querySelectorAll("#channel-performance-table tbody tr")].map((row) => ({
    leadSource: row.cells[0].textContent.trim(),
    spend: row.cells[1].textContent.trim(),
    leads: row.cells[2].textContent.trim(),
    cac: row.cells[3].textContent.trim(),
    roi: row.cells[4].textContent.trim(),
  }));

  console.log("Channel Performance validation");
  console.log("a. Summary rows sorted by Cohort ROI");
  console.table(
    summary.map((row, index) => ({
      leadSource: row.Lead_Source,
      cac: row.CAC,
      cohortROI: row.cohortROI,
      renderedSource: renderedRows[index]?.leadSource,
      renderedCac: renderedRows[index]?.cac,
      renderedRoi: renderedRows[index]?.roi,
    }))
  );

  const liveRoi = formatRoiMultiple(immatureRow?.cohortROI);
  console.log("b. Immature-quarter note");
  console.table([
    {
      quarter: immatureRow?.Quarter,
      region: immatureRow?.Region,
      leadSource: immatureRow?.Lead_Source,
      liveCohortROI: immatureRow?.cohortROI,
      formattedLiveRoi: liveRoi,
      noteIncludesLiveRoi: noteText.includes(liveRoi),
      noteText,
    },
  ]);
}

let tabChangeHandler = null;

function activateTab(targetId) {
  const tabButtons = document.querySelectorAll(".tab-button");
  const tabSections = document.querySelectorAll(".tab-section");

  tabButtons.forEach((btn) => btn.classList.toggle("active", btn.dataset.tab === targetId));
  tabSections.forEach((section) => {
    section.classList.toggle("active", section.id === targetId);
  });

  if (typeof tabChangeHandler === "function") {
    tabChangeHandler(targetId);
  }
}

function setupTabSwitching(onTabChange) {
  tabChangeHandler = onTabChange;
  document.querySelectorAll(".tab-button").forEach((button) => {
    button.addEventListener("click", () => {
      activateTab(button.dataset.tab);
    });
  });
}

function computeOverviewKpis(leads) {
  const totalLeads = leads.length;

  const resolved = leads.filter(
    (lead) => lead.current_stage === "Closed Won" || lead.current_stage === "Closed Lost"
  );
  const wonCount = resolved.filter((lead) => lead.current_stage === "Closed Won").length;
  const winRate = resolved.length === 0 ? 0 : (wonCount / resolved.length) * 100;

  const closedWon = leads.filter((lead) => lead.current_stage === "Closed Won");
  const cycleDays = closedWon
    .filter((lead) => lead.created_date && lead.closed_date)
    .map((lead) => {
      const created = new Date(lead.created_date);
      const closed = new Date(lead.closed_date);
      return (closed - created) / MS_PER_DAY;
    });
  const avgDealCycle =
    cycleDays.length === 0 ? 0 : cycleDays.reduce((sum, days) => sum + days, 0) / cycleDays.length;
  const medianDealCycle = medianCycleDays(cycleDays);

  const openPipelineValue = leads
    .filter(
      (lead) =>
        lead.deal_value != null &&
        lead.current_stage !== "Closed Won" &&
        lead.current_stage !== "Closed Lost"
    )
    .reduce((sum, lead) => sum + Number(lead.deal_value), 0);

  return { totalLeads, winRate, avgDealCycle, medianDealCycle, openPipelineValue };
}

function medianCycleDays(cycleDays) {
  if (cycleDays.length === 0) return 0;
  const sorted = [...cycleDays].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

function cycleGapPercent(mean, median) {
  if (!Number.isFinite(mean) || mean === 0 || !Number.isFinite(median)) return null;
  return (Math.abs(mean - median) / mean) * 100;
}

function formatMedianCycle(value) {
  if (value == null || !Number.isFinite(value)) return "Median: —";
  const rounded = Math.round(value * 10) / 10;
  const display = Number.isInteger(rounded) ? String(rounded) : rounded.toFixed(1);
  return `Median: ${display} days`;
}

const CYCLE_GAP_TOOLTIP_THRESHOLD = 10;
const CYCLE_GAP_TOOLTIP =
  "Mean is pulled upward by a small number of unusually long deals; median reflects the typical deal.";

function computeAvgClosedWonDealValue(leads) {
  const closedWon = leads.filter(
    (lead) => lead.current_stage === "Closed Won" && lead.deal_value != null
  );
  if (closedWon.length === 0) return 0;
  return closedWon.reduce((sum, lead) => sum + Number(lead.deal_value), 0) / closedWon.length;
}

function computeSalesVelocity(funnelCounts, kpis, leads) {
  const opportunityStage = funnelCounts.find((stage) => stage.stage === "Opportunity");
  const opportunityCount = opportunityStage ? opportunityStage.count : 0;
  const winRatePercent = kpis.winRate;
  const winRateDecimal = winRatePercent / 100;
  const avgDealValue = computeAvgClosedWonDealValue(leads);
  const avgSalesCycleDays = kpis.avgDealCycle;
  const salesVelocity =
    avgSalesCycleDays === 0
      ? null
      : (opportunityCount * winRateDecimal * avgDealValue) / avgSalesCycleDays;

  return {
    opportunityCount,
    winRatePercent,
    winRateDecimal,
    avgDealValue,
    avgSalesCycleDays,
    salesVelocity,
  };
}

function formatCurrency(value) {
  return new Intl.NumberFormat("en-US", {
    style: "currency",
    currency: "USD",
    maximumFractionDigits: 0,
  }).format(value);
}

function getKpiTooltip() {
  return document.querySelector(".kpi-row .funnel-tooltip");
}

function hideKpiTooltip() {
  const tooltip = getKpiTooltip();
  if (tooltip) tooltip.hidden = true;
}

function showKpiTooltip(event, html) {
  const root = document.querySelector(".kpi-row");
  const tooltip = getKpiTooltip();
  if (!tooltip || !root) return;

  tooltip.innerHTML = html;
  tooltip.hidden = false;
  const rootBox = root.getBoundingClientRect();
  const offsetX = event.clientX - rootBox.left + 12;
  const offsetY = event.clientY - rootBox.top + 12;
  const maxLeft = root.clientWidth - tooltip.offsetWidth - 8;
  const maxTop = root.clientHeight - tooltip.offsetHeight - 8;
  tooltip.style.left = `${Math.max(8, Math.min(offsetX, maxLeft))}px`;
  tooltip.style.top = `${Math.max(8, Math.min(offsetY, maxTop))}px`;
}

function bindCycleTooltip(kpis) {
  const tile = document.getElementById("kpi-cycle-tile");
  if (!tile) return;

  tile.classList.remove("has-cycle-tooltip");
  tile.removeAttribute("data-cycle-tooltip");
  hideKpiTooltip();

  const gapPercent = cycleGapPercent(kpis.avgDealCycle, kpis.medianDealCycle);
  const showTooltip = gapPercent != null && gapPercent > CYCLE_GAP_TOOLTIP_THRESHOLD;
  tile.dataset.cycleTooltip = showTooltip ? "on" : "off";
  if (!showTooltip) return;

  tile.classList.add("has-cycle-tooltip");
  tile.addEventListener("mousemove", (event) => showKpiTooltip(event, CYCLE_GAP_TOOLTIP));
  tile.addEventListener("mouseleave", hideKpiTooltip);
}

function renderKpiTiles(kpis) {
  document.getElementById("kpi-total-leads").textContent = kpis.totalLeads.toLocaleString("en-US");
  document.getElementById("kpi-win-rate").textContent = `${kpis.winRate.toFixed(1)}%`;
  document.getElementById("kpi-avg-cycle").textContent = kpis.avgDealCycle.toFixed(1);
  document.getElementById("kpi-median-cycle").textContent = formatMedianCycle(kpis.medianDealCycle);
  document.getElementById("kpi-pipeline").textContent = formatCurrency(kpis.openPipelineValue);
  bindCycleTooltip(kpis);
}

function logMedianDealCycleValidation(kpis) {
  const renderedMean = document.getElementById("kpi-avg-cycle")?.textContent.trim();
  const renderedMedian = document.getElementById("kpi-median-cycle")?.textContent.trim();
  const gapPercent = cycleGapPercent(kpis.avgDealCycle, kpis.medianDealCycle);
  const tooltipShouldShow = gapPercent != null && gapPercent > CYCLE_GAP_TOOLTIP_THRESHOLD;
  const tile = document.getElementById("kpi-cycle-tile");
  const tooltipFlag = tile?.dataset.cycleTooltip || "";
  const tooltipBound = tooltipFlag === "on";

  console.log("Median Deal Cycle validation");
  console.log("a. Mean and median cycle length");
  console.table([
    {
      meanDays: kpis.avgDealCycle,
      meanDisplay: kpis.avgDealCycle.toFixed(1),
      medianDays: kpis.medianDealCycle,
      medianDisplay: formatMedianCycle(kpis.medianDealCycle),
      renderedMean,
      renderedMedian,
      meanMatchesTile: renderedMean === kpis.avgDealCycle.toFixed(1),
    },
  ]);

  console.log("b. Mean vs median gap and tooltip visibility");
  console.table([
    {
      gapPercent,
      thresholdPercent: CYCLE_GAP_TOOLTIP_THRESHOLD,
      tooltipShouldShow,
      tooltipBound,
      tooltipFlag,
      tooltipMatchesGapRule: tooltipBound === tooltipShouldShow,
    },
  ]);
}

function formatSalesVelocity(value) {
  if (value == null || !Number.isFinite(value)) return "—";
  return `${formatCurrency(value)}/day`;
}

function renderSalesVelocityTile(salesVelocity) {
  const tile = document.getElementById("kpi-sales-velocity");
  if (!tile) return;
  tile.textContent = formatSalesVelocity(salesVelocity.salesVelocity);
}

function logSalesVelocityValidation(salesVelocity) {
  const renderedWinRate = document.getElementById("kpi-win-rate")?.textContent.trim();
  const renderedCycle = document.getElementById("kpi-avg-cycle")?.textContent.trim();
  const expectedWinRate = `${salesVelocity.winRatePercent.toFixed(1)}%`;
  const expectedCycle = salesVelocity.avgSalesCycleDays.toFixed(1);
  const formula =
    `${salesVelocity.opportunityCount} opps × ${salesVelocity.winRatePercent}% win rate × ` +
    `${formatCurrency(salesVelocity.avgDealValue)} avg deal ÷ ${salesVelocity.avgSalesCycleDays} days = ` +
    `${formatSalesVelocity(salesVelocity.salesVelocity)}`;

  console.log("Sales Velocity validation");
  console.log("a. Reused inputs");
  console.table([
    {
      opportunityCount: salesVelocity.opportunityCount,
      winRateDecimal: salesVelocity.winRateDecimal,
      winRatePercent: salesVelocity.winRatePercent,
      avgDealValue: salesVelocity.avgDealValue,
      avgSalesCycleDays: salesVelocity.avgSalesCycleDays,
      renderedWinRate,
      renderedCycle,
      winRateMatchesTile: renderedWinRate === expectedWinRate,
      cycleMatchesTile: renderedCycle === expectedCycle,
    },
  ]);

  console.log("b. Sales Velocity formula");
  console.log(formula);
  console.table([
    {
      salesVelocity: salesVelocity.salesVelocity,
      rendered: document.getElementById("kpi-sales-velocity")?.textContent.trim(),
    },
  ]);
}

function formatTrendChangePct(value) {
  if (value == null || !Number.isFinite(value)) return "n/a";
  const sign = value > 0 ? "+" : "";
  return `${sign}${value.toFixed(1)}%`;
}

function unifiedTrendSelection() {
  const stageSelect = document.getElementById("unified-trend-stage");
  const regionSelect = document.getElementById("unified-trend-region");
  const [fromStage, toStage] = String(stageSelect?.value || "SQL|Opportunity").split("|");
  return {
    fromStage: fromStage || "SQL",
    toStage: toStage || "Opportunity",
    region: regionSelect?.value || UNIFIED_TREND_ALL_REGIONS,
  };
}

function renderUnifiedTrendChart(leads) {
  const canvas = document.getElementById("unifiedTrendChart");
  if (!canvas || typeof Chart === "undefined") return;

  const { fromStage, toStage, region } = unifiedTrendSelection();
  const months = monthlyTrendMonths(leads);
  const overallRows = computeStageTransitionTrend(leads, {
    fromStage,
    toStage,
    region: UNIFIED_TREND_ALL_REGIONS,
    months,
  });
  const regionRows =
    region === UNIFIED_TREND_ALL_REGIONS
      ? overallRows
      : computeStageTransitionTrend(leads, { fromStage, toStage, region, months });

  const colors = dashboardColors();
  const hollowOverall = region === UNIFIED_TREND_ALL_REGIONS;
  const datasets = [
    {
      label: `Overall ${fromStage}→${toStage} rate`,
      data: overallRows.map((row) => row.rate),
      borderColor: colors.blue,
      backgroundColor: colors.blueFill,
      pointBackgroundColor: overallRows.map((row) =>
        hollowOverall && row.isLowConfidence ? colors.card : colors.blue
      ),
      pointBorderColor: colors.blue,
      pointBorderWidth: overallRows.map((row) => (hollowOverall && row.isLowConfidence ? 2 : 1)),
      pointRadius: 3,
      borderWidth: 2.5,
      tension: 0.2,
      spanGaps: false,
    },
  ];

  if (region !== UNIFIED_TREND_ALL_REGIONS) {
    datasets.push({
      label: `${region} ${fromStage}→${toStage} rate`,
      data: regionRows.map((row) => row.rate),
      borderColor: colors.accent,
      backgroundColor: colors.accentFill,
      pointBackgroundColor: regionRows.map((row) => (row.isLowConfidence ? colors.card : colors.accent)),
      pointBorderColor: colors.accent,
      pointBorderWidth: regionRows.map((row) => (row.isLowConfidence ? 2 : 1)),
      pointRadius: 3,
      borderWidth: 2.5,
      tension: 0.2,
      spanGaps: false,
    });
  }

  const existing = Chart.getChart(canvas);
  if (existing) existing.destroy();

  new Chart(canvas, {
    type: "line",
    data: {
      labels: months,
      datasets,
    },
    options: {
      responsive: true,
      maintainAspectRatio: false,
      interaction: { mode: "index", intersect: false },
      plugins: {
        legend: { display: true, position: "top" },
        tooltip: {
          callbacks: {
            label: (context) => {
              const value = context.parsed.y;
              const rows = context.datasetIndex === 0 ? overallRows : regionRows;
              const row = rows[context.dataIndex];
              const monthLabel = row ? formatMonthDisplay(row.month) : context.label;
              if (value == null) return `${monthLabel}: no data (n=${row ? row.fromCount : 0})`;
              return `${context.dataset.label}: ${value.toFixed(1)}% (n=${row ? row.fromCount : 0})`;
            },
          },
        },
      },
      scales: {
        x: {
          title: { display: true, text: "Month" },
          ticks: { maxRotation: 45, minRotation: 0, autoSkip: true },
        },
        y: {
          min: 0,
          max: 100,
          title: { display: true, text: "Conversion rate %" },
          ticks: {
            callback: (value) => `${value}%`,
          },
        },
      },
    },
  });

  const stageCaption = document.getElementById("unified-trend-stage-caption");
  const sampleCaption = document.getElementById("unified-trend-sample-caption");
  const insights = document.getElementById("unified-trend-insights");
  if (stageCaption) {
    stageCaption.textContent = `Each point shows the conversion rate for leads that reached ${fromStage} in that month.`;
  }
  if (sampleCaption) {
    const sampleLabel = region === UNIFIED_TREND_ALL_REGIONS ? "" : `${region} `;
    sampleCaption.textContent = `Hollow points indicate months with fewer than 5 ${sampleLabel}leads reaching ${fromStage} — treat with caution.`;
  }
  if (insights) {
    insights.innerHTML = unifiedTrendInsightLines(overallRows, regionRows, { fromStage, toStage, region })
      .map((line) => `<p>${line}</p>`)
      .join("");
  }
}

function setupUnifiedTrendChart(leads) {
  const stageSelect = document.getElementById("unified-trend-stage");
  const regionSelect = document.getElementById("unified-trend-region");
  if (!stageSelect || !regionSelect) return;

  if (!stageSelect.options.length) {
    funnelStageTransitions().forEach((transition) => {
      const option = document.createElement("option");
      option.value = transition.key;
      option.textContent = transition.label;
      if (transition.key === "SQL|Opportunity") option.selected = true;
      stageSelect.appendChild(option);
    });
  }

  if (!regionSelect.options.length) {
    const allOption = document.createElement("option");
    allOption.value = UNIFIED_TREND_ALL_REGIONS;
    allOption.textContent = "All Regions / Overall";
    regionSelect.appendChild(allOption);
    detectLeadRegions(leads).forEach((region) => {
      const option = document.createElement("option");
      option.value = region;
      option.textContent = region;
      if (region === "APAC") option.selected = true;
      regionSelect.appendChild(option);
    });
    if (![...regionSelect.options].some((option) => option.selected && option.value !== UNIFIED_TREND_ALL_REGIONS) && regionSelect.options.length) {
      regionSelect.value = regionSelect.options[1] ? regionSelect.options[1].value : UNIFIED_TREND_ALL_REGIONS;
    }
  }

  if (!stageSelect.dataset.bound) {
    stageSelect.addEventListener("change", () => renderUnifiedTrendChart(leads));
    regionSelect.addEventListener("change", () => renderUnifiedTrendChart(leads));
    stageSelect.dataset.bound = "true";
  }

  renderUnifiedTrendChart(leads);
}

function isInvalidTrendNumber(value) {
  return typeof value === "number" && (Number.isNaN(value) || !Number.isFinite(value));
}

function logWoWTrendValidation(leads) {
  const wow = ForecastEngine.computeWoWTrend(leads);
  const last8 = wow.slice(-8);
  const rows = last8.map((row) => ({
    periodLabel: row.periodLabel,
    leadVolume: row.leadVolume,
    leadVolumeWoWPct: row.leadVolumeWoWPct,
    conversionRate: row.conversionRate,
    conversionRateWoWPct: row.conversionRateWoWPct,
  }));

  console.log("WoW trend validation (last 8 weeks)");
  console.table(rows);

  const flags = [];
  rows.forEach((row) => {
    ["periodLabel", "leadVolume", "leadVolumeWoWPct", "conversionRate", "conversionRateWoWPct"].forEach((key) => {
      if (row[key] === undefined) {
        flags.push(`${row.periodLabel}: ${key} is undefined`);
      } else if (isInvalidTrendNumber(row[key])) {
        flags.push(`${row.periodLabel}: ${key} is ${Number.isNaN(row[key]) ? "NaN" : "infinite"}`);
      }
    });
    if (typeof row.conversionRate === "number" && (row.conversionRate < 0 || row.conversionRate > 100)) {
      flags.push(`${row.periodLabel}: conversionRate ${row.conversionRate} is outside 0-100%`);
    }
  });

  if (flags.length) {
    console.warn("WoW validation flags:", flags);
  } else {
    console.log("WoW validation: no NaN, undefined, infinite, or out-of-range conversion rates in the last 8 weeks.");
  }

  return { rows, flags };
}

function insightKicker(insight) {
  if (insight.type === "anomaly") return "Warning";
  if (insight.type === "top_performer") return "Top performer";
  if (insight.type === "lost_reasons") return "Closed Lost reasons";
  return insight.severity;
}

const LOST_REASON_SHARE_MOVE_PP = 10;

function lostReasonColor(reason, index) {
  const palette = lostReasonColors();
  const fallback = funnelColors();
  return palette[reason] || fallback[index % fallback.length];
}

function lostReasonTrendCaption(trend) {
  const thinQuarters = trend.filter((row) => row.totalLost < LOW_SAMPLE_THRESHOLD);
  if (!thinQuarters.length) return "";
  const labels = thinQuarters
    .map((row) => `${row.quarter} (n=${row.totalLost.toLocaleString("en-US")})`)
    .join(", ");
  return `Closed Lost volume is small in ${labels}; treat those quarters' reason mix with caution.`;
}

function getLostReasonTrendTooltip() {
  return document.querySelector(".lost-reason-trend-card .funnel-tooltip");
}

function hideLostReasonTrendTooltip() {
  const tooltip = getLostReasonTrendTooltip();
  if (tooltip) tooltip.hidden = true;
}

function showLostReasonTrendTooltip(chart, tooltipModel, trend) {
  const tooltip = getLostReasonTrendTooltip();
  const wrap = chart.canvas.parentElement;
  if (!tooltip || !wrap) return;

  if (!tooltipModel.opacity) {
    tooltip.hidden = true;
    return;
  }

  const point = tooltipModel.dataPoints?.[0];
  const quarterIndex = point?.dataIndex;
  const reason = point?.dataset?.label;
  const quarterRow = Number.isInteger(quarterIndex) ? trend[quarterIndex] : null;
  const reasonRow = quarterRow?.reasons.find((item) => item.reason === reason);
  if (!quarterRow || !reasonRow) {
    tooltip.hidden = true;
    return;
  }

  tooltip.innerHTML = [
    `<strong>${reasonRow.reason}</strong>`,
    `${quarterRow.quarter}`,
    `Count: ${reasonRow.count.toLocaleString("en-US")}`,
    `Share: ${reasonRow.pct.toFixed(1)}%`,
  ].join("<br>");
  tooltip.hidden = false;

  const offsetX = tooltipModel.caretX + 12;
  const offsetY = tooltipModel.caretY + 12;
  const maxLeft = wrap.clientWidth - tooltip.offsetWidth - 8;
  const maxTop = wrap.clientHeight - tooltip.offsetHeight - 8;
  tooltip.style.left = `${Math.max(8, Math.min(offsetX, maxLeft))}px`;
  tooltip.style.top = `${Math.max(8, Math.min(offsetY, maxTop))}px`;
}

function renderLostReasonTrendChart(leads) {
  const canvas = document.getElementById("lostReasonTrendChart");
  const caption = document.getElementById("lost-reason-trend-caption");
  if (!canvas) return;

  const trend = InsightEngine.computeLostReasonTrend(leads);
  const reasons = trend[0]?.reasons.map((item) => item.reason) || [];
  const captionText = lostReasonTrendCaption(trend);
  if (caption) {
    caption.textContent = captionText;
    caption.hidden = captionText === "";
  }

  new Chart(canvas, {
    type: "bar",
    data: {
      labels: trend.map((row) => row.quarter),
      datasets: reasons.map((reason, index) => ({
        label: reason,
        data: trend.map((row) => row.reasons.find((item) => item.reason === reason)?.pct || 0),
        backgroundColor: lostReasonColor(reason, index),
        borderWidth: 0,
        stack: "lost-reason-mix",
      })),
    },
    options: {
      responsive: true,
      maintainAspectRatio: false,
      interaction: { mode: "nearest", intersect: true },
      plugins: {
        legend: { display: true, position: "top" },
        tooltip: {
          enabled: false,
          external: (context) => showLostReasonTrendTooltip(context.chart, context.tooltip, trend),
        },
      },
      scales: {
        x: {
          stacked: true,
          title: { display: true, text: "Quarter" },
        },
        y: {
          stacked: true,
          min: 0,
          max: 100,
          title: { display: true, text: "Share of Closed Lost %" },
          ticks: {
            callback: (value) => `${value}%`,
          },
        },
      },
    },
  });

  canvas.addEventListener("mouseleave", hideLostReasonTrendTooltip);
}

function logLostReasonTrendValidation(leads) {
  const trend = InsightEngine.computeLostReasonTrend(leads);
  const breakdownRows = [];
  trend.forEach((row) => {
    row.reasons.forEach((reason) => {
      breakdownRows.push({
        quarter: row.quarter,
        totalLost: row.totalLost,
        reason: reason.reason,
        count: reason.count,
        pct: reason.pct,
      });
    });
  });

  console.log("Lost Reason Mix by Quarter validation");
  console.log("a. Full per-quarter breakdown");
  console.table(
    trend.map((row) => ({
      quarter: row.quarter,
      totalLost: row.totalLost,
    }))
  );
  console.table(breakdownRows);

  const adequate = trend.filter((row) => row.totalLost >= LOW_SAMPLE_THRESHOLD);
  const earliest = adequate[0] || null;
  const latest = adequate.length ? adequate[adequate.length - 1] : null;
  const moves = [];
  if (earliest && latest && earliest.quarter !== latest.quarter) {
    earliest.reasons.forEach((reason) => {
      const latestReason = latest.reasons.find((item) => item.reason === reason.reason);
      const latestPct = latestReason ? latestReason.pct : 0;
      const movePp = latestPct - reason.pct;
      moves.push({
        reason: reason.reason,
        earliestQuarter: earliest.quarter,
        earliestPct: reason.pct,
        latestQuarter: latest.quarter,
        latestPct,
        movePp,
        absMovePp: Math.abs(movePp),
        meaningful: Math.abs(movePp) > LOST_REASON_SHARE_MOVE_PP,
      });
    });
  }

  const meaningfulMoves = moves.filter((row) => row.meaningful);
  console.log("b. Earliest vs latest adequate-sample quarter share movement");
  console.table([
    {
      earliestAdequateQuarter: earliest?.quarter || null,
      earliestTotalLost: earliest?.totalLost ?? null,
      latestAdequateQuarter: latest?.quarter || null,
      latestTotalLost: latest?.totalLost ?? null,
      thresholdPp: LOST_REASON_SHARE_MOVE_PP,
      meaningfulMove: meaningfulMoves.length > 0,
      trendRead: meaningfulMoves.length
        ? "at least one reason moved more than 10 percentage points"
        : "reason mix is still basically flat",
      captionShown: lostReasonTrendCaption(trend) !== "",
    },
  ]);
  if (moves.length) console.table(moves);
}

function insightCardHtml(insight, extraClass = "", definitionKey = "", definitionLabel = "") {
  const meta = [];
  if (insight.type === "anomaly") {
    meta.push(
      `Recent ${insight.recentRate.toFixed(1)}% (n=${insight.recentN}) · baseline ${insight.baselineRate.toFixed(1)}% (n=${insight.baselineN}) · drop ${insight.relativeDropPct.toFixed(1)}%`
    );
  }
  if (insight.type === "top_performer") {
    meta.push(`${insight.rate.toFixed(1)}% SQL→Opportunity · n=${insight.n}`);
  }

  const reasons =
    insight.type === "lost_reasons" && Array.isArray(insight.reasons)
      ? `<ul class="insight-reasons">${insight.reasons
          .map(
            (item) =>
              `<li><span>${item.reason}</span><span>${item.count.toLocaleString("en-US")} · ${item.pct.toFixed(1)}%</span></li>`
          )
          .join("")}</ul>`
      : "";

  const kicker =
    insight.type === "anomaly" && insight.confidenceTier && insight.confidenceTier !== "High"
      ? `${insight.confidenceTier} confidence`
      : insightKicker(insight);

  const kickerHtml = definitionKey
    ? `<p class="insight-kicker title-with-tip">${kicker} ${definitionTipButton(definitionKey, definitionLabel)}</p>`
    : `<p class="insight-kicker">${kicker}</p>`;

  return `<article class="insight-card severity-${insight.severity}${extraClass ? ` ${extraClass}` : ""}">
        ${kickerHtml}
        <p class="insight-message">${insight.message}</p>
        ${meta.length ? `<p class="insight-meta">${meta.join("")}</p>` : ""}
        ${reasons}
      </article>`;
}

function renderInsights(insights) {
  const list = document.getElementById("insights-list");
  if (!list) return;

  if (!insights.length) {
    list.innerHTML = '<p class="placeholder-message">No insights available for the current data.</p>';
    return;
  }

  const anomalies = insights.filter((insight) => insight.type === "anomaly");
  const highAnomalies = anomalies.filter((insight) => insight.confidenceTier === "High");
  const lowerAnomalies = anomalies.filter((insight) => insight.confidenceTier !== "High");
  const otherInsights = insights.filter((insight) => insight.type !== "anomaly");

  const highHtml = highAnomalies
    .map((insight, index) =>
      insightCardHtml(
        insight,
        "",
        index === 0 ? "high-confidence-anomalies" : "",
        "About high-confidence anomaly warnings"
      )
    )
    .join("");
  const lowerHtml = lowerAnomalies.length
    ? `<div class="insights-lower-confidence">
        <h3 class="insights-subsection-title title-with-tip">Lower-confidence signals — may be noise ${definitionTipButton("lower-confidence", "About lower-confidence signals")}</h3>
        <p class="insights-subsection-note">With ~20 segments checked for anomalies, a few will look unusual by chance alone even with no real change — these are flagged for awareness, not as confirmed problems.</p>
        ${lowerAnomalies.map((insight) => insightCardHtml(insight, "confidence-lower")).join("")}
      </div>`
    : "";
  const otherHtml = otherInsights
    .map((insight) => {
      if (insight.type === "top_performer") {
        return insightCardHtml(insight, "", "top-performer", "About the top performer");
      }
      if (insight.type === "lost_reasons") {
        return insightCardHtml(insight, "", "lost-reason-mix", "About Lost Reason Mix");
      }
      return insightCardHtml(insight);
    })
    .join("");

  list.innerHTML = `${highHtml}${lowerHtml}${otherHtml}`;
  bindDefinitionTooltips();
}

function logAnomalyConfidenceValidation(leads) {
  const anomalies = InsightEngine.detectRecencyAnomalies(leads);
  const outboundApac = anomalies.find((row) => row.source === "Outbound" && row.region === "APAC");
  const others = anomalies.filter((row) => !(row.source === "Outbound" && row.region === "APAC"));
  const otherHigh = others.filter((row) => row.confidenceTier === "High").length;
  const otherMediumOrLow = others.filter((row) => row.confidenceTier === "Medium" || row.confidenceTier === "Low").length;

  console.log("Anomaly confidence validation");
  console.log("a. Flagged anomalies with z-test fields");
  console.table(
    anomalies.map((row) => ({
      segment: `${row.source}+${row.region}`,
      recentRate: row.recentRate,
      recentN: row.recentN,
      baselineRate: row.baselineRate,
      baselineN: row.baselineN,
      zScore: row.zScore,
      pValue: row.pValue,
      correctedAlpha: row.correctedAlpha,
      confidenceTier: row.confidenceTier,
    }))
  );

  console.log("b. Outbound+APAC planted anomaly confidence");
  console.table([
    {
      segment: outboundApac ? `${outboundApac.source}+${outboundApac.region}` : null,
      confidenceTier: outboundApac?.confidenceTier ?? null,
      pValue: outboundApac?.pValue ?? null,
      correctedAlpha: outboundApac?.correctedAlpha ?? null,
      isHigh: outboundApac?.confidenceTier === "High",
    },
  ]);

  console.log("c. Other currently-flagged anomalies by confidence tier");
  console.table([
    {
      otherFlaggedCount: others.length,
      otherHigh,
      otherMediumOrLow,
      otherMedium: others.filter((row) => row.confidenceTier === "Medium").length,
      otherLow: others.filter((row) => row.confidenceTier === "Low").length,
    },
  ]);
}

const SVG_NS = "http://www.w3.org/2000/svg";

function formatFunnelCount(value) {
  return Number(value).toLocaleString("en-US");
}

function formatFunnelPct(value) {
  return `${value.toFixed(1)}%`;
}

function funnelStageConversionRates(funnelCounts) {
  return (funnelCounts || []).map((item, index) => {
    if (index === 0) return 100;
    const previousCount = funnelCounts[index - 1]?.count;
    if (!previousCount) return null;
    return (item.count / previousCount) * 100;
  });
}

function funnelStageLabel(stage, count, conversionPct, isFirstStage) {
  if (isFirstStage) {
    return `${stage} — ${formatFunnelCount(count)} (${formatFunnelPct(conversionPct)} of Leads)`;
  }
  const pctText =
    conversionPct == null || !Number.isFinite(conversionPct) ? "—" : formatFunnelPct(conversionPct);
  return `${stage} — ${formatFunnelCount(count)} (${pctText} conversion)`;
}

function funnelTooltipHtml(stage, index, funnelCounts, leadCount) {
  const count = funnelCounts[index].count;
  const pctOfLead = leadCount === 0 ? 0 : (count / leadCount) * 100;
  const lines = [
    `<strong>${stage}</strong>`,
    `Count: ${formatFunnelCount(count)}`,
    `Percent of Lead: ${formatFunnelPct(pctOfLead)}`,
  ];

  if (index === 0) {
    lines.push("Entry stage");
  } else {
    const previous = funnelCounts[index - 1];
    const stepRate = previous.count === 0 ? null : (count / previous.count) * 100;
    lines.push(
      stepRate == null
        ? `${previous.stage} → ${stage}: —`
        : `${previous.stage} → ${stage}: ${formatFunnelPct(stepRate)}`
    );
  }

  return lines.join("<br>");
}

function getOverviewTooltip() {
  return document.querySelector(".overview-split .funnel-tooltip");
}

function hideOverviewTooltip() {
  const tooltip = getOverviewTooltip();
  if (tooltip) tooltip.hidden = true;
}

function showOverviewTooltip(event, html) {
  const root = document.querySelector(".overview-split");
  const tooltip = getOverviewTooltip();
  if (!tooltip || !root) return;

  tooltip.innerHTML = html;
  tooltip.hidden = false;
  const rootBox = root.getBoundingClientRect();
  const offsetX = event.clientX - rootBox.left + 12;
  const offsetY = event.clientY - rootBox.top + 12;
  const maxLeft = root.clientWidth - tooltip.offsetWidth - 8;
  const maxTop = root.clientHeight - tooltip.offsetHeight - 8;
  tooltip.style.left = `${Math.max(8, Math.min(offsetX, maxLeft))}px`;
  tooltip.style.top = `${Math.max(8, Math.min(offsetY, maxTop))}px`;
}

function bindOverviewTooltip(element, html) {
  element.addEventListener("mousemove", (event) => showOverviewTooltip(event, html));
  element.addEventListener("mouseleave", hideOverviewTooltip);
}

const DEFINITION_TOOLTIPS = {
  "total-leads":
    "Total number of leads captured across all channels and regions, regardless of where they currently sit in the funnel.",
  "win-rate":
    "Share of all leads that ultimately convert all the way to a closed-won deal — the simplest top-level measure of how efficiently the funnel turns interest into revenue.",
  "avg-deal-cycle":
    "Average and median number of days between a lead entering the funnel and the deal closing won. Shorter cycles generally mean faster revenue and more efficient execution.",
  "open-pipeline":
    "Total dollar value of deals currently in Opportunity or Proposal stage — not yet won or lost. Represents potential revenue still in play.",
  "sales-velocity":
    "A single $-per-day estimate of how fast revenue is being generated, combining deal volume, win rate, deal size, and cycle length. Useful for spotting whether the whole engine is speeding up or slowing down.",
  funnel:
    "Shows how many leads make it from one stage to the next. The narrowing shape highlights where the biggest drop-offs happen — i.e. where the business is losing the most potential revenue. Percentages show stage-over-stage conversion rate, not share of total leads.",
  "forecast-momentum":
    "A quick-glance check on how actual performance compares to what was forecasted and to the same period last year, plus how fast the pipeline is currently moving.",
  "forecast-detail":
    "Compares actual results to forecasted targets and to the same quarter last year, by region. Colors flag whether a quarter is on pace, behind, or ahead.",
  "forecast-accuracy":
    "Measures, per funnel stage, how far off the forecast typically was from what actually happened. Lower % means that stage's forecast has historically been more reliable.",
  "unified-trend":
    "Compares overall conversion with a selected region for any funnel stage transition, month by month. Hollow points mark months with too few leads in the from-stage to trust the rate.",
  "mql-sql-heatmap":
    "Shows, for every channel/region combination, what share of marketing-qualified leads advance to sales-qualified status. Darker/lighter cells make it easy to spot over- or under-performing combinations.",
  "sql-opportunity-heatmap":
    "Same idea, one stage further down the funnel — which channel/region combinations are best or worst at turning a sales-qualified lead into a real sales opportunity.",
  "channel-performance":
    "Shows the cost to acquire a customer through each channel (CAC) versus the revenue that channel generates in return (ROI) — answers 'where should the next marketing dollar go?'",
  "rep-scorecard":
    "Compares individual sales reps on conversion rate, win rate, and revenue generated, to flag top performers and reps who might need coaching.",
  "opportunity-aging":
    "Shows how long currently-open deals have been sitting in the pipeline without closing. Deals that linger a long time are an early-warning sign of stalled or at-risk revenue.",
  "high-confidence-anomalies":
    "Flags channel/region combinations where conversion has dropped sharply and the drop is statistically unlikely to be random noise — these deserve real attention.",
  "lower-confidence":
    "Flags smaller or less certain dips that could just be normal month-to-month variation, not confirmed problems — shown for awareness, not alarm.",
  "top-performer":
    "Highlights the best-converting channel/region combination right now, showing where current strategy and execution are working best.",
  "lost-reason-mix":
    "Shows why lost deals are being lost (timing, budget, competitor, etc.) and whether any one reason is becoming more dominant over time. A flat, even distribution means losses aren't concentrated in one fixable cause.",
};

const EXPECTED_DEFINITION_TIP_COUNT = 20;

function definitionTipButton(key, label) {
  return `<button type="button" class="definition-tip" data-definition="${key}" aria-label="${label}">ⓘ</button>`;
}

function pointerFromElement(element) {
  const box = element.getBoundingClientRect();
  return { clientX: box.left + box.width / 2, clientY: box.bottom };
}

function getSectionTooltip(section) {
  return section?.querySelector(":scope > .funnel-tooltip") || null;
}

function hideSectionTooltip(section) {
  const tooltip = getSectionTooltip(section);
  if (tooltip) tooltip.hidden = true;
}

function showSectionTooltip(section, event, html) {
  const tooltip = getSectionTooltip(section);
  if (!tooltip || !section) return;

  tooltip.innerHTML = html;
  tooltip.hidden = false;
  const rootBox = section.getBoundingClientRect();
  const offsetX = event.clientX - rootBox.left + 12;
  const offsetY = event.clientY - rootBox.top + 12;
  const maxLeft = section.clientWidth - tooltip.offsetWidth - 8;
  const maxTop = section.clientHeight - tooltip.offsetHeight - 8;
  tooltip.style.left = `${Math.max(8, Math.min(offsetX, maxLeft))}px`;
  tooltip.style.top = `${Math.max(8, Math.min(offsetY, maxTop))}px`;
}

function definitionTooltipHost(icon) {
  const kpiRow = icon.closest(".kpi-row");
  if (kpiRow) {
    return {
      show: (event, html) => showKpiTooltip(event, html),
      hide: hideKpiTooltip,
      tooltip: getKpiTooltip(),
    };
  }

  const overviewSplit = icon.closest(".overview-split");
  if (overviewSplit) {
    return {
      show: (event, html) => showOverviewTooltip(event, html),
      hide: hideOverviewTooltip,
      tooltip: getOverviewTooltip(),
    };
  }

  const section = icon.closest(".tab-section");
  if (section) {
    return {
      show: (event, html) => showSectionTooltip(section, event, html),
      hide: () => hideSectionTooltip(section),
      tooltip: getSectionTooltip(section),
    };
  }

  return null;
}

function bindDefinitionTooltips() {
  document.querySelectorAll(".definition-tip").forEach((icon) => {
    if (icon.dataset.bound === "on") return;

    const html = DEFINITION_TOOLTIPS[icon.dataset.definition];
    const host = definitionTooltipHost(icon);
    if (!html || !host?.tooltip) return;

    icon.dataset.bound = "on";
    const showFromPointer = (event) => {
      event.stopPropagation();
      host.show(event, html);
    };
    const hideIfIdle = () => {
      requestAnimationFrame(() => {
        const hostRoot = icon.closest(".kpi-row, .overview-split, .tab-section");
        const focusedTip =
          document.activeElement?.classList?.contains("definition-tip") &&
          hostRoot?.contains(document.activeElement);
        const hoveredTip = hostRoot?.querySelector(".definition-tip:hover");
        if (focusedTip || hoveredTip) return;
        host.hide();
      });
    };

    icon.addEventListener("mouseenter", showFromPointer);
    icon.addEventListener("mousemove", showFromPointer);
    icon.addEventListener("mouseleave", (event) => {
      event.stopPropagation();
      hideIfIdle();
    });
    icon.addEventListener("focus", () => host.show(pointerFromElement(icon), html));
    icon.addEventListener("blur", hideIfIdle);
  });
}

function logDefinitionTooltipValidation(leads, forecastData) {
  const icons = [...document.querySelectorAll(".definition-tip")];
  console.log("Definition tooltip validation");
  console.log(
    `a. ⓘ icons added: ${icons.length} (expected ${EXPECTED_DEFINITION_TIP_COUNT}); match=${icons.length === EXPECTED_DEFINITION_TIP_COUNT}`
  );

  const asOf = new Date("2026-12-28");
  const pacing = ForecastEngine.computePacing(leads, forecastData, asOf);
  const globalPace = pacing.rows.find((row) => row.Region === "Global");
  const itf = findForecastRow(ForecastEngine.computeITF(leads, forecastData), "Q4 2026", "Global");
  const mom = ForecastEngine.computeMoMTrend(leads);
  const latest = mom[mom.length - 1];
  const previous = mom[mom.length - 2];
  const lvrRows = ForecastEngine.computeLeadVelocityRate(leads);
  const latestLvr = lvrRows[lvrRows.length - 1];
  const previousLvr = lvrRows[lvrRows.length - 2];
  const coverage = ForecastEngine.computePipelineCoverage(leads, forecastData);
  const expectedRowHtml = {
    pacing: globalPace ? pacingTooltipHtml(globalPace) : "Pacing data is unavailable",
    itf: itf ? itfTooltipHtml(itf) : "Index to Forecast data is unavailable",
    momentum: latest ? momentumTooltipHtml(latest, previous) : "Momentum data is unavailable",
    lvr: latestLvr ? lvrTooltipHtml(latestLvr, previousLvr) : "Lead Velocity Rate data is unavailable",
    coverage: coverage ? pipelineCoverageTooltipHtml(coverage, forecastData) : "Pipeline coverage data is unavailable",
  };

  const rowChecks = Object.keys(expectedRowHtml).map((key) => {
    const row = document.querySelector(`.forecast-stat-row[data-tooltip="${key}"]`);
    if (!row) return { key, unchanged: false, reason: "row missing" };
    const box = row.getBoundingClientRect();
    row.dispatchEvent(
      new MouseEvent("mousemove", {
        bubbles: true,
        clientX: box.left + 8,
        clientY: box.top + 8,
      })
    );
    const shown = getOverviewTooltip()?.innerHTML || "";
    row.dispatchEvent(new MouseEvent("mouseleave", { bubbles: true }));
    return { key, unchanged: shown === expectedRowHtml[key] };
  });
  const rowsUnchanged = rowChecks.every((row) => row.unchanged);
  console.log("b. Existing Forecast & Momentum row tooltips unchanged:", rowsUnchanged);
  console.table(rowChecks.map((row) => ({ row: row.key, unchanged: row.unchanged })));

  const focusIcon = icons[0];
  let focusShowsTooltip = false;
  if (focusIcon) {
    focusIcon.dispatchEvent(new FocusEvent("focus"));
    const host = definitionTooltipHost(focusIcon);
    focusShowsTooltip = Boolean(host?.tooltip && !host.tooltip.hidden && host.tooltip.innerHTML);
    focusIcon.dispatchEvent(new FocusEvent("blur"));
  }
  console.log("c. Keyboard focus reveals definition tooltip:", focusShowsTooltip);

  return { iconCount: icons.length, rowsUnchanged, focusShowsTooltip };
}

function pointsFromTarget(value) {
  return Math.abs(100 - value).toFixed(1);
}

function pacingInsightSentence(metric, pacingPct) {
  if (pacingPct == null || !Number.isFinite(pacingPct)) {
    return `${metric} pacing is unavailable`;
  }
  const points = pointsFromTarget(pacingPct);
  return pacingPct >= 100
    ? `${metric} pacing ${points} points ahead of target`
    : `${metric} pacing ${points} points behind target`;
}

function itfInsightSentence(itfPct) {
  if (itfPct == null || !Number.isFinite(itfPct)) {
    return "Q4 forecast comparison is unavailable";
  }
  const points = pointsFromTarget(itfPct);
  return itfPct >= 100
    ? `Beat the Q4 forecast by ${points} points`
    : `Missed the Q4 forecast by ${points} points`;
}

function momentumInsightSentence(volumeMomPct, conversionMomPct) {
  const volumeUp = volumeMomPct > 0;
  const conversionUp = conversionMomPct > 0;
  if (volumeUp && conversionUp) {
    return "Volume and conversion both improved month over month";
  }
  if (!volumeUp && !conversionUp) {
    return "Volume and conversion both declined month over month — a compounding headwind";
  }
  if (volumeUp && !conversionUp) {
    return "Lead volume grew but conversion weakened — more leads, lower quality or capacity strain";
  }
  return "Lead volume contracted but conversion improved — fewer but better-converting leads";
}

function pacingTooltipHtml(globalPace) {
  return [
    `Leads: ${formatFunnelCount(globalPace.actualToDate.Leads)} actual vs ${formatFunnelCount(Math.round(globalPace.proratedForecast.Leads))} prorated`,
    `Revenue: ${formatCurrency(globalPace.actualToDate.Revenue)} actual vs ${formatCurrency(globalPace.proratedForecast.Revenue)} prorated`,
    `${pacingInsightSentence("Leads", globalPace.pacing.Leads)}. ${pacingInsightSentence("Revenue", globalPace.pacing.Revenue)}.`,
  ].join("<br>");
}

function itfTooltipHtml(itf) {
  return [
    `Actual revenue: ${formatCurrency(itf.actual.Revenue)}`,
    `Forecast revenue: ${formatCurrency(itf.forecast.Revenue)}`,
    `${itfInsightSentence(itf.itf.Revenue)}.`,
  ].join("<br>");
}

function momentumTooltipHtml(latest, previous) {
  const latestConversion = latest.conversionRate == null ? "n/a" : `${latest.conversionRate.toFixed(1)}%`;
  const previousConversion = previous?.conversionRate == null ? "n/a" : `${previous.conversionRate.toFixed(1)}%`;
  return [
    `Lead volume: ${formatFunnelCount(latest.leadVolume)} this month vs ${formatFunnelCount(previous ? previous.leadVolume : 0)} last month`,
    `Conversion: ${latestConversion} this month vs ${previousConversion} last month`,
    momentumInsightSentence(latest.leadVolumeMoMPct, latest.conversionRateMoMPct),
  ].join("<br>");
}

function lvrInsightSentence(lvrPercent) {
  if (lvrPercent == null || !Number.isFinite(lvrPercent)) {
    return "Lead Velocity Rate is unavailable for the earliest month";
  }
  const magnitude = Math.abs(lvrPercent).toFixed(1);
  return lvrPercent >= 0
    ? `MQL volume grew ${magnitude}% month over month — a leading signal ahead of revenue`
    : `MQL volume contracted ${magnitude}% month over month — worth watching before it shows up in later-stage numbers`;
}

function lvrTooltipHtml(latest, previous) {
  return [
    `Current month MQL count: ${formatFunnelCount(latest.mqlCount)}`,
    `Prior month MQL count: ${formatFunnelCount(previous ? previous.mqlCount : 0)}`,
    lvrInsightSentence(latest.lvrPercent),
  ].join("<br>");
}

function pipelineCoverageValue(coverage) {
  if (!coverage) return "n/a";
  if (coverage.isQuotaExceeded) {
    const surplus = coverage.closedWonRevenueQTD - coverage.quarterRevenueTarget;
    return `Quota met — ${formatCurrency(surplus)} surplus`;
  }
  if (coverage.coverageRatio == null || !Number.isFinite(coverage.coverageRatio)) return "n/a";
  return `${coverage.coverageRatio.toFixed(2)}x`;
}

function pipelineCoverageInsightSentence(coverage) {
  if (!coverage) return "Pipeline coverage is unavailable";
  if (coverage.isQuotaExceeded) {
    return "The quarter revenue quota is already met, so remaining-quota coverage is no longer the constraint";
  }
  if (coverage.coverageRatio == null || !Number.isFinite(coverage.coverageRatio)) {
    return "Pipeline coverage is unavailable";
  }
  return coverage.coverageRatio >= 3
    ? `Coverage is ${coverage.coverageRatio.toFixed(2)}x — at or above the 3x rule of thumb, this quarter looks healthy`
    : `Coverage is ${coverage.coverageRatio.toFixed(2)}x — below the 3x rule of thumb, this quarter looks thin`;
}

function forecastQuarterBounds(label) {
  const match = /^Q([1-4])\s+(\d{4})$/.exec(String(label || ""));
  if (!match) return null;
  const quarterNumber = Number(match[1]);
  const year = Number(match[2]);
  return {
    start: new Date(Date.UTC(year, (quarterNumber - 1) * 3, 1)),
    end: new Date(Date.UTC(year, quarterNumber * 3, 0)),
  };
}

function latestForecastQuarter(forecastData) {
  const quarters = [...new Set((forecastData || []).map((row) => row.Quarter).filter(Boolean))];
  if (!quarters.length) return null;
  return quarters.sort((a, b) => {
    const aBounds = forecastQuarterBounds(a);
    const bBounds = forecastQuarterBounds(b);
    return (aBounds?.start || 0) - (bBounds?.start || 0);
  })[quarters.length - 1];
}

function quarterElapsedFraction(forecastData, asOf = TODAY) {
  const quarter = latestForecastQuarter(forecastData);
  const bounds = forecastQuarterBounds(quarter);
  if (!bounds || !asOf) return null;
  const totalDays = (bounds.end - bounds.start) / MS_PER_DAY + 1;
  const elapsedDays = Math.min(totalDays, Math.max(0, (asOf - bounds.start) / MS_PER_DAY + 1));
  return totalDays ? elapsedDays / totalDays : null;
}

const LATE_QUARTER_ELAPSED = 0.75;
const LATE_QUARTER_COVERAGE_NOTE =
  "Note: this is late in the quarter, so a high ratio partly reflects a shrinking remaining-quota denominator rather than unusually strong pipeline.";

function pipelineCoverageTooltipHtml(coverage, forecastData) {
  const lines = [
    `Open pipeline: ${formatCurrency(coverage.openPipelineValue)}`,
    `Closed Won revenue QTD: ${formatCurrency(coverage.closedWonRevenueQTD)}`,
    `Remaining quota: ${formatCurrency(coverage.remainingQuota)}`,
    "Coverage ratio is open pipeline divided by remaining quota. 3x+ coverage is generally considered healthy; below that is at-risk.",
  ];
  const elapsed = quarterElapsedFraction(forecastData);
  if (elapsed != null && elapsed > LATE_QUARTER_ELAPSED) {
    lines.push(LATE_QUARTER_COVERAGE_NOTE);
  }
  lines.push(pipelineCoverageInsightSentence(coverage));
  return lines.join("<br>");
}

function logPipelineCoverageValidation(leads, forecastData) {
  const coverage = ForecastEngine.computePipelineCoverage(leads, forecastData);
  const reconciled = coverage.openPipelineValue + coverage.closedWonRevenueQTD;
  const coincidentalMatch = Math.abs(reconciled - coverage.quarterRevenueTarget) < 1;
  const renderedRow = document.querySelector('.forecast-stat-row[data-tooltip="coverage"]');
  const renderedValue = renderedRow?.querySelector(".forecast-stat-value")?.textContent.trim() || "";

  console.log("Pipeline Coverage validation");
  console.log("a. Current-quarter coverage inputs and ratio");
  console.table([
    {
      quarter: coverage.quarter,
      openPipelineValue: coverage.openPipelineValue,
      closedWonRevenueQTD: coverage.closedWonRevenueQTD,
      quarterRevenueTarget: coverage.quarterRevenueTarget,
      remainingQuota: coverage.remainingQuota,
      isQuotaExceeded: coverage.isQuotaExceeded,
      coverageRatio: coverage.coverageRatio,
      renderedValue,
      expectedValue: pipelineCoverageValue(coverage),
      rowMatches: renderedValue === pipelineCoverageValue(coverage),
    },
  ]);

  console.log("b. Open pipeline + Closed Won QTD vs quarter target");
  console.table([
    {
      openPlusClosedWon: reconciled,
      quarterRevenueTarget: coverage.quarterRevenueTarget,
      delta: reconciled - coverage.quarterRevenueTarget,
      coincidentalMatch,
      looksLikeWrongField: coincidentalMatch,
    },
  ]);
}

function createSvgEl(name, attrs) {
  const el = document.createElementNS(SVG_NS, name);
  Object.entries(attrs).forEach(([key, value]) => {
    el.setAttribute(key, value);
  });
  return el;
}

function formatStatPct(value) {
  return value == null || !Number.isFinite(value) ? "n/a" : `${value.toFixed(1)}%`;
}

function findForecastRow(rows, quarter, region) {
  return rows.find((row) => row.Quarter === quarter && row.Region === region);
}

function logOverviewForecastValidation(leads, forecastData) {
  const asOf = new Date("2026-12-28");
  const pacing = ForecastEngine.computePacing(leads, forecastData, asOf);
  const globalPace = pacing.rows.find((row) => row.Region === "Global");
  const itf = findForecastRow(ForecastEngine.computeITF(leads, forecastData), "Q4 2026", "Global");
  const mom = ForecastEngine.computeMoMTrend(leads);
  const latest = mom[mom.length - 1];

  console.log("Overview forecast validation");
  console.log("a. Pacing, Global, as of 2026-12-28");
  console.table(
    ["Leads", "Revenue"].map((metric) => ({
      metric,
      actualToDate: globalPace.actualToDate[metric],
      proratedForecastToDate: globalPace.proratedForecast[metric],
      pacingPct: globalPace.pacing[metric],
    }))
  );

  console.log("b. ITF, Global, Q4 2026, Revenue");
  console.table([
    {
      actual: itf.actual.Revenue,
      forecast: itf.forecast.Revenue,
      itfPct: itf.itf.Revenue,
    },
  ]);

  console.log("c. Latest MoM trend entry");
  console.table([latest]);

  return { pacing, globalPace, itf, latest };
}

function logLeadVelocityRateValidation(leads) {
  const rows = ForecastEngine.computeLeadVelocityRate(leads);
  const lastSix = rows.slice(-6);
  const earliest = rows[0];
  const invalid = lastSix.filter(
    (row) =>
      row.mqlCount == null ||
      !Number.isFinite(row.mqlCount) ||
      (row.lvrPercent != null && !Number.isFinite(row.lvrPercent))
  );
  const latest = rows[rows.length - 1];
  const renderedRow = document.querySelector('.forecast-stat-row[data-tooltip="lvr"]');
  const renderedValue = renderedRow?.querySelector(".forecast-stat-value")?.textContent.trim() || "";
  const expectedValue = latest
    ? `${formatFunnelCount(latest.mqlCount)} MQLs · ${formatStatPct(latest.lvrPercent)}`
    : "n/a";
  const tooltipSentence = latest ? lvrInsightSentence(latest.lvrPercent) : "";
  const expectedSentence =
    latest?.lvrPercent == null
      ? "Lead Velocity Rate is unavailable for the earliest month"
      : latest.lvrPercent >= 0
        ? `MQL volume grew ${Math.abs(latest.lvrPercent).toFixed(1)}% month over month — a leading signal ahead of revenue`
        : `MQL volume contracted ${Math.abs(latest.lvrPercent).toFixed(1)}% month over month — worth watching before it shows up in later-stage numbers`;

  console.log("Lead Velocity Rate validation");
  console.log("a. Last 6 months of computeLeadVelocityRate");
  console.table(lastSix);
  console.table([
    {
      earliestPeriod: earliest?.periodLabel,
      earliestMqlCount: earliest?.mqlCount,
      earliestLvrPercent: earliest?.lvrPercent,
      earliestLvrIsNull: earliest ? earliest.lvrPercent == null : false,
      lastSixInvalidCount: invalid.length,
    },
  ]);

  console.log("b. Rendered latest-month row and tooltip sentence");
  console.table([
    {
      latestPeriod: latest?.periodLabel,
      latestMqlCount: latest?.mqlCount,
      latestLvrPercent: latest?.lvrPercent,
      renderedValue,
      expectedValue,
      rowMatches: renderedValue === expectedValue,
      tooltipSentence,
      expectedSentence,
      sentenceMatches: tooltipSentence === expectedSentence,
      sentencePolarity: latest?.lvrPercent == null ? "n/a" : latest.lvrPercent >= 0 ? "grew" : "contracted",
    },
  ]);
}

function buildForecastPanelData(leads, forecastData) {
  const asOf = new Date("2026-12-28");
  const pacing = ForecastEngine.computePacing(leads, forecastData, asOf);
  const globalPace = pacing.rows.find((row) => row.Region === "Global");
  const itfRows = ForecastEngine.computeITF(leads, forecastData);
  const itf = findForecastRow(itfRows, "Q4 2026", "Global");
  const mom = ForecastEngine.computeMoMTrend(leads);
  const latest = mom[mom.length - 1];
  const previous = mom[mom.length - 2];
  const lvrRows = ForecastEngine.computeLeadVelocityRate(leads);
  const latestLvr = lvrRows[lvrRows.length - 1];
  const previousLvr = lvrRows[lvrRows.length - 2];
  const coverage = ForecastEngine.computePipelineCoverage(leads, forecastData);

  return {
    leads,
    forecastData,
    pacing,
    globalPace,
    itfRows,
    itf,
    mom,
    latest,
    previous,
    lvrRows,
    latestLvr,
    previousLvr,
    coverage,
  };
}

function renderForecastMomentumPanel(panelData) {
  const list = document.getElementById("forecast-stat-list");
  const card = document.getElementById("forecast-momentum-card");
  const funnelCard = document.querySelector(".overview-funnel-card");
  if (!list || !card || !panelData) return;

  const { forecastData, globalPace, itf, latest, previous, latestLvr, previousLvr, coverage } = panelData;

  const leadsPacing = formatStatPct(globalPace?.pacing.Leads);
  const revenuePacing = formatStatPct(globalPace?.pacing.Revenue);
  const revenueItf = formatStatPct(itf?.itf.Revenue);
  const volumeMom = formatStatPct(latest?.leadVolumeMoMPct);
  const conversionMom = formatStatPct(latest?.conversionRateMoMPct);
  const latestLvrPct = formatStatPct(latestLvr?.lvrPercent);

  list.innerHTML = `
    <article class="forecast-stat-row" data-tooltip="pacing">
      <p class="forecast-stat-label">Pacing — Global, as of today (2026-12-28)</p>
      <p class="forecast-stat-value">Leads ${leadsPacing} · Revenue ${revenuePacing}</p>
      <p class="forecast-stat-caption">Leads: ${leadsPacing} of prorated target</p>
      <p class="forecast-stat-caption">Revenue: ${revenuePacing} of prorated target</p>
    </article>
    <article class="forecast-stat-row" data-tooltip="itf">
      <p class="forecast-stat-label">Index to Forecast — Global, Q4 2026 Revenue</p>
      <p class="forecast-stat-value">${revenueItf}</p>
      <p class="forecast-stat-caption">Closed-won revenue vs the Q4 2026 Global forecast</p>
    </article>
    <article class="forecast-stat-row" data-tooltip="momentum">
      <p class="forecast-stat-label">Momentum — latest month</p>
      <p class="forecast-stat-value">${latest ? latest.periodLabel : "n/a"}</p>
      <p class="forecast-stat-caption">Lead volume MoM ${volumeMom} · conversion MoM ${conversionMom}</p>
    </article>
    <article class="forecast-stat-row" data-tooltip="lvr">
      <p class="forecast-stat-label">Lead Velocity Rate — latest month</p>
      <p class="forecast-stat-value">${latestLvr ? `${formatFunnelCount(latestLvr.mqlCount)} MQLs · ${latestLvrPct}` : "n/a"}</p>
      <p class="forecast-stat-caption">${latestLvr ? latestLvr.periodLabel : "n/a"} MQL volume vs the prior month</p>
    </article>
    <article class="forecast-stat-row" data-tooltip="coverage">
      <p class="forecast-stat-label">Pipeline Coverage</p>
      <p class="forecast-stat-value">${pipelineCoverageValue(coverage)}</p>
      <p class="forecast-stat-caption">${coverage.quarter || "n/a"} open pipeline vs remaining revenue quota</p>
    </article>
  `;

  const tooltipHtml = {
    pacing: globalPace ? pacingTooltipHtml(globalPace) : "Pacing data is unavailable",
    itf: itf ? itfTooltipHtml(itf) : "Index to Forecast data is unavailable",
    momentum: latest ? momentumTooltipHtml(latest, previous) : "Momentum data is unavailable",
    lvr: latestLvr ? lvrTooltipHtml(latestLvr, previousLvr) : "Lead Velocity Rate data is unavailable",
    coverage: coverage ? pipelineCoverageTooltipHtml(coverage, forecastData) : "Pipeline coverage data is unavailable",
  };

  list.querySelectorAll(".forecast-stat-row").forEach((row) => {
    bindOverviewTooltip(row, tooltipHtml[row.dataset.tooltip]);
  });

  if (funnelCard) {
    card.style.maxHeight = `${funnelCard.offsetHeight}px`;
  }
}

function sortForecastDetailRows(rows) {
  const quarterOrder = ForecastEngine.QUARTERS;
  return [...rows].sort((a, b) => {
    const quarterDelta = quarterOrder.indexOf(a.Quarter) - quarterOrder.indexOf(b.Quarter);
    if (quarterDelta !== 0) return quarterDelta;
    if (a.Region === "Global") return -1;
    if (b.Region === "Global") return 1;
    return a.Region.localeCompare(b.Region);
  });
}

function itfBandClass(itfPct) {
  if (itfPct == null || !Number.isFinite(itfPct)) return "";
  if (itfPct >= 100) return "itf-green";
  if (itfPct >= 90) return "itf-amber";
  return "itf-red";
}

function formatForecastDetailValue(metric, value) {
  if (!Number.isFinite(value)) return "—";
  return metric === "Revenue" ? formatCurrency(value) : formatFunnelCount(value);
}

function formatForecastDetailItf(itfPct) {
  return itfPct == null || !Number.isFinite(itfPct) ? "—" : `${itfPct.toFixed(1)}%`;
}

function findItpyRow(itpyRows, quarter, region) {
  return itpyRows.find((row) => row.Quarter === quarter && row.Region === region);
}

function renderForecastDetailTable(itfRows, itpyRows, metric) {
  const table = document.getElementById("forecast-detail-table");
  if (!table) return;

  const bodyRows = itfRows
    .map((row) => {
      const actual = row.actual[metric];
      const forecast = row.forecast[metric];
      const itfPct = row.itf[metric];
      const itfBand = itfBandClass(itfPct);
      const itpyRow = findItpyRow(itpyRows, row.Quarter, row.Region);
      const priorActual = itpyRow ? itpyRow.priorActual[metric] : null;
      const itpyPct = itpyRow ? itpyRow.itpy[metric] : null;
      const itpyBand = itpyRow ? itfBandClass(itpyPct) : "";
      const priorText = itpyRow ? formatForecastDetailValue(metric, priorActual) : "—";
      const itpyText = itpyRow ? formatForecastDetailItf(itpyPct) : "—";
      return `<tr>
        <td>${row.Quarter}</td>
        <td>${row.Region}</td>
        <td>${formatForecastDetailValue(metric, actual)}</td>
        <td>${formatForecastDetailValue(metric, forecast)}</td>
        <td class="${itfBand}">${formatForecastDetailItf(itfPct)}</td>
        <td>${priorText}</td>
        <td class="${itpyBand}">${itpyText}</td>
      </tr>`;
    })
    .join("");

  table.innerHTML = `<thead><tr>
      <th scope="col">Quarter</th>
      <th scope="col">Region</th>
      <th scope="col">Actual</th>
      <th scope="col">Forecast</th>
      <th scope="col">ITF %</th>
      <th scope="col">Prior Year Actual</th>
      <th scope="col">ITPY %</th>
    </tr></thead><tbody>${bodyRows}</tbody>`;
}

function logForecastDetailValidation(itfRows, itpyRows) {
  const table = document.getElementById("forecast-detail-table");
  const renderedRows = table ? [...table.querySelectorAll("tbody tr")] : [];
  const metric = document.getElementById("forecast-detail-metric")?.value || "Revenue";

  console.log("Forecast Detail validation");

  const apacRow = renderedRows.find(
    (row) => row.cells[0].textContent.trim() === "Q4 2026" && row.cells[1].textContent.trim() === "APAC"
  );
  const apacItpy = findItpyRow(itpyRows, "Q4 2026", "APAC");
  console.log("a. APAC Q4 2026 Revenue ITPY");
  console.table([
    {
      quarter: "Q4 2026",
      region: "APAC",
      metric,
      priorYearActual: apacItpy ? apacItpy.priorActual[metric] : null,
      itpyPct: apacItpy ? apacItpy.itpy[metric] : null,
      renderedPriorYearActual: apacRow ? apacRow.cells[5].textContent.trim() : null,
      renderedItpyPct: apacRow ? apacRow.cells[6].textContent.trim() : null,
    },
  ]);

  const year2025Rows = renderedRows.filter((row) => /\b2025$/.test(row.cells[0].textContent.trim()));
  const year2025Regions = [...new Set(year2025Rows.map((row) => row.cells[1].textContent.trim()))];
  const year2025Broken = year2025Rows.filter((row) => {
    const prior = row.cells[5].textContent.trim();
    const itpy = row.cells[6].textContent.trim();
    const itpyClass = row.cells[6].className;
    return prior !== "—" || itpy !== "—" || /itf-(green|amber|red)/.test(itpyClass);
  });
  console.log(
    `b. Q1–Q4 2025 ITPY dashes: ${year2025Rows.length} rows across ${year2025Regions.length} regions (${year2025Regions.join(", ")}); mismatches: ${year2025Broken.length}`
  );
  if (year2025Broken.length) {
    console.table(
      year2025Broken.map((row) => ({
        quarter: row.cells[0].textContent.trim(),
        region: row.cells[1].textContent.trim(),
        priorYearActual: row.cells[5].textContent.trim(),
        itpyPct: row.cells[6].textContent.trim(),
        itpyClass: row.cells[6].className,
      }))
    );
  }

  const invalidItpy = renderedRows
    .map((row) => ({
      quarter: row.cells[0].textContent.trim(),
      region: row.cells[1].textContent.trim(),
      itpyPct: row.cells[6].textContent.trim(),
    }))
    .filter((row) => !row.itpyPct || /nan|undefined|null/i.test(row.itpyPct));
  console.log(`c. ITPY % cells with NaN/undefined/null: ${invalidItpy.length}`);
  if (invalidItpy.length) console.table(invalidItpy);
}

function formatForecastMetricLabel(metric) {
  return metric === "ClosedWon" ? "Closed Won" : metric;
}

function mapeBarColor(mape) {
  const colors = dashboardColors();
  if (mape == null || !Number.isFinite(mape)) return colors.neutral;
  if (mape < 5) return colors.good;
  if (mape <= 10) return colors.warning;
  return colors.bad;
}

function formatWorstMissCallout(worstMiss) {
  if (!worstMiss) return "";
  return `Biggest single miss: ${formatForecastMetricLabel(worstMiss.metric)} in ${worstMiss.region}, ${worstMiss.quarter} — Actual ${formatForecastDetailValue(worstMiss.metric, worstMiss.actual)} vs Forecast ${formatForecastDetailValue(worstMiss.metric, worstMiss.forecast)} (${worstMiss.absPercentError.toFixed(1)}% off)`;
}

function renderForecastAccuracyChart(rows) {
  const canvas = document.getElementById("forecast-accuracy-chart");
  if (!canvas || typeof Chart === "undefined") return null;

  const existing = Chart.getChart(canvas);
  if (existing) existing.destroy();

  const chartRows = ForecastEngine.METRICS.map((metric) => rows.find((row) => row.metric === metric)).filter(Boolean);

  return new Chart(canvas, {
    type: "bar",
    data: {
      labels: chartRows.map((row) => formatForecastMetricLabel(row.metric)),
      datasets: [
        {
          label: "MAPE",
          data: chartRows.map((row) => (row.mape == null || !Number.isFinite(row.mape) ? 0 : row.mape)),
          backgroundColor: chartRows.map((row) => mapeBarColor(row.mape)),
          borderWidth: 0,
        },
      ],
    },
    options: {
      indexAxis: "y",
      responsive: true,
      maintainAspectRatio: false,
      plugins: {
        legend: { display: false },
        tooltip: {
          callbacks: {
            label: (context) => `${context.parsed.x.toFixed(1)}%`,
          },
        },
      },
      scales: {
        x: {
          min: 0,
          max: 20,
          title: { display: true, text: "MAPE %" },
          ticks: {
            callback: (value) => `${value}%`,
          },
        },
        y: {
          ticks: { autoSkip: false },
        },
      },
    },
  });
}

function renderForecastAccuracy(leads, forecastData) {
  const table = document.getElementById("forecast-accuracy-table");
  if (!table) return [];

  const accuracy = ForecastEngine.computeForecastAccuracy(leads, forecastData);
  const rows = [...accuracy].sort((a, b) => {
    if (a.mape == null && b.mape == null) return 0;
    if (a.mape == null) return 1;
    if (b.mape == null) return -1;
    return a.mape - b.mape;
  });

  table.innerHTML = `<thead><tr>
      <th scope="col">Metric</th>
      <th scope="col">MAPE</th>
    </tr></thead><tbody>${rows
      .map(
        (row) => `<tr>
        <td>${formatForecastMetricLabel(row.metric)}</td>
        <td>${row.mape == null || !Number.isFinite(row.mape) ? "n/a" : `${row.mape.toFixed(1)}%`}</td>
      </tr>`
      )
      .join("")}</tbody>`;

  renderForecastAccuracyChart(accuracy);
  const callout = document.getElementById("forecast-accuracy-miss-callout");
  if (callout) callout.textContent = formatWorstMissCallout(accuracy.worstMiss);

  return rows;
}

function logForecastAccuracyValidation(leads, forecastData) {
  const rows = ForecastEngine.computeForecastAccuracy(leads, forecastData);
  const byMetric = Object.fromEntries(rows.map((row) => [row.metric, row]));
  const revenueMape = byMetric.Revenue?.mape;
  const earlyFunnelMapes = ["Leads", "MQL", "SQL"].map((metric) => byMetric[metric]?.mape);
  const revenueHigherThanEarlyFunnel = earlyFunnelMapes.every(
    (mape) => Number.isFinite(revenueMape) && Number.isFinite(mape) && revenueMape > mape
  );

  console.log("Forecast Accuracy (MAPE) validation");
  console.log("a. MAPE by metric");
  console.table(
    rows.map((row) => ({
      metric: row.metric,
      mape: row.mape,
      mapeDisplay: row.mape == null ? "n/a" : `${row.mape.toFixed(1)}%`,
      excludedZeroActualCount: row.excludedZeroActualCount,
    }))
  );

  const itfRows = ForecastEngine.computeITF(leads, forecastData);
  const apacQ4 = itfRows.find((row) => row.Quarter === "Q4 2026" && row.Region === "APAC");
  const apacRevenueError =
    apacQ4 && apacQ4.actual.Revenue
      ? (Math.abs(apacQ4.actual.Revenue - apacQ4.forecast.Revenue) / apacQ4.actual.Revenue) * 100
      : null;

  console.log("b. Revenue MAPE vs Leads/MQL/SQL");
  console.table([
    {
      leadsMape: byMetric.Leads?.mape,
      mqlMape: byMetric.MQL?.mape,
      sqlMape: byMetric.SQL?.mape,
      revenueMape,
      revenueHigherThanEarlyFunnel,
      apacQ4RevenueActual: apacQ4?.actual.Revenue ?? null,
      apacQ4RevenueForecast: apacQ4?.forecast.Revenue ?? null,
      apacQ4RevenueAbsPctError: apacRevenueError,
    },
  ]);

  const worstMiss = rows.worstMiss;
  const matchesPlantedAnomaly =
    worstMiss?.metric === "Revenue" && worstMiss?.region === "APAC" && worstMiss?.quarter === "Q4 2026";
  const chart = typeof Chart !== "undefined" ? Chart.getChart(document.getElementById("forecast-accuracy-chart")) : null;
  const barCount = chart?.data?.datasets?.[0]?.data?.length || 0;
  const calloutText = document.getElementById("forecast-accuracy-miss-callout")?.textContent.trim() || "";

  console.log("c. worstMiss object");
  console.table([worstMiss || {}]);

  console.log("d. worstMiss vs planted Outbound+APAC / Q4 2026 Revenue anomaly");
  console.table([
    {
      metric: worstMiss?.metric ?? null,
      region: worstMiss?.region ?? null,
      quarter: worstMiss?.quarter ?? null,
      expectedMetric: "Revenue",
      expectedRegion: "APAC",
      expectedQuarter: "Q4 2026",
      matchesPlantedAnomaly,
    },
  ]);

  console.log("e. Chart bars and callout box");
  console.table([
    {
      barCount,
      chartHasSevenBars: barCount === 7,
      calloutText,
      calloutPopulated: Boolean(calloutText) && !/undefined|null/i.test(calloutText),
    },
  ]);
}

function setupForecastDetail(leads, forecastData) {
  const select = document.getElementById("forecast-detail-metric");
  if (!select) return;

  const itfRows = sortForecastDetailRows(ForecastEngine.computeITF(leads, forecastData));
  const itpyRows = ForecastEngine.computeITPY(leads);
  const render = () => renderForecastDetailTable(itfRows, itpyRows, select.value);
  select.addEventListener("change", render);
  render();
  logForecastDetailValidation(itfRows, itpyRows);
}

function renderFunnelChart(funnelCounts) {
  const container = document.getElementById("funnelChart");
  if (!container) {
    console.error("Funnel container #funnelChart was not found when renderFunnelChart ran.");
    return;
  }

  const leadCount = funnelCounts[0] ? funnelCounts[0].count : 0;
  const conversionRates = funnelStageConversionRates(funnelCounts);

  function draw() {
    hideOverviewTooltip();
    const width = Math.max(container.clientWidth, 280);
    const height = Math.max(container.clientHeight, 360);
    const stageHeight = height / funnelCounts.length;
    const centerX = width / 2;

    const svg = createSvgEl("svg", {
      viewBox: `0 0 ${width} ${height}`,
      width: String(width),
      height: String(height),
      "aria-hidden": "true",
    });

    funnelCounts.forEach((item, index) => {
      const nextCount = index === funnelCounts.length - 1 ? item.count : funnelCounts[index + 1].count;
      const topWidth = leadCount === 0 ? 0 : (item.count / leadCount) * width;
      const bottomWidth = leadCount === 0 ? 0 : (nextCount / leadCount) * width;
      const topY = index * stageHeight;
      const bottomY = (index + 1) * stageHeight;
      const topLeft = centerX - topWidth / 2;
      const topRight = centerX + topWidth / 2;
      const bottomLeft = centerX - bottomWidth / 2;
      const bottomRight = centerX + bottomWidth / 2;
      const group = createSvgEl("g", {
        class: "funnel-stage",
        tabindex: "0",
        role: "listitem",
      });

      const polygon = createSvgEl("polygon", {
        points: `${topLeft},${topY} ${topRight},${topY} ${bottomRight},${bottomY} ${bottomLeft},${bottomY}`,
        fill: funnelColors()[index],
      });

      const labelText = funnelStageLabel(item.stage, item.count, conversionRates[index], index === 0);
      const label = createSvgEl("text", {
        class: "funnel-label",
        x: String(centerX),
        y: String(topY + stageHeight / 2),
      });
      label.textContent = labelText;

      const html = funnelTooltipHtml(item.stage, index, funnelCounts, leadCount);
      bindOverviewTooltip(polygon, html);
      group.addEventListener("focus", () => {
        const box = polygon.getBoundingClientRect();
        showOverviewTooltip({ clientX: box.left + box.width / 2, clientY: box.top + box.height / 2 }, html);
      });
      group.addEventListener("blur", hideOverviewTooltip);

      group.appendChild(polygon);
      group.appendChild(label);
      svg.appendChild(group);
    });

    container.replaceChildren(svg);

    [...svg.querySelectorAll(".funnel-stage")].forEach((group, index) => {
      const label = group.querySelector(".funnel-label");
      const item = funnelCounts[index];
      const nextCount = index === funnelCounts.length - 1 ? item.count : funnelCounts[index + 1].count;
      const topWidth = leadCount === 0 ? 0 : (item.count / leadCount) * width;
      const bottomWidth = leadCount === 0 ? 0 : (nextCount / leadCount) * width;
      const labelWidth = label.getComputedTextLength();
      if (labelWidth + 16 <= Math.min(topWidth, bottomWidth)) return;

      const pillWidth = labelWidth + 16;
      const pillHeight = 22;
      const topY = index * stageHeight;
      const pill = createSvgEl("rect", {
        class: "funnel-label-pill",
        x: String(centerX - pillWidth / 2),
        y: String(topY + stageHeight / 2 - pillHeight / 2),
        width: String(pillWidth),
        height: String(pillHeight),
        rx: "6",
      });
      label.classList.add("funnel-label-overflow");
      group.insertBefore(pill, label);
    });
  }

  draw();

  if (container._funnelObserver) {
    container._funnelObserver.disconnect();
  }
  container._funnelObserver = new ResizeObserver(() => draw());
  container._funnelObserver.observe(container);
}

const STORY_SKIN_TONE = "#F2C9A0";

const STORY_CAST = {
  Maya: {
    name: "Maya",
    role: "Sales Rep",
    hairShape: "cap",
    hairColor: "#3B2416",
    outfitColor: "#001c64",
    outfitToken: "--navy",
  },
  Jordan: {
    name: "Jordan",
    role: "Marketing/Channel Lead",
    hairShape: "side-swept",
    hairColor: "#6B3F24",
    outfitColor: "#0070ba",
    outfitToken: "--blue",
  },
  Priya: {
    name: "Priya",
    role: "Sales Ops/Analyst",
    hairShape: "bun",
    hairColor: "#1C1410",
    outfitColor: "#1f9d6a",
    outfitToken: "--color-good",
  },
  Sam: {
    name: "Sam",
    role: "VP Sales",
    hairShape: "flat-top",
    hairColor: "#4E4740",
    outfitColor: "#e85d04",
    outfitToken: "--color-accent",
  },
};

const STORY_SCENE_CAST = {
  1: {
    layout: "ensemble",
    people: [
      { name: "Maya", pose: "neutral" },
      { name: "Jordan", pose: "neutral" },
      { name: "Priya", pose: "neutral" },
      { name: "Sam", pose: "neutral" },
    ],
  },
  2: { layout: "side", person: { name: "Priya", pose: "pointing" } },
  3: { layout: "funnel-flow", person: { name: "Maya", pose: "walking" } },
  4: {
    layout: "handoff",
    people: [
      { name: "Priya", pose: "explaining" },
      { name: "Sam", pose: "explaining" },
    ],
  },
  5: { layout: "side", person: { name: "Jordan", pose: "worried" } },
  6: { layout: "side", person: { name: "Jordan", pose: "pointing" } },
  7: { layout: "side", person: { name: "Maya", pose: "celebrating" } },
  8: { layout: "side", person: { name: "Priya", pose: "thumbsup" } },
  9: { layout: "side", person: { name: "Sam", pose: "explaining" } },
  10: {
    layout: "ensemble",
    people: [
      { name: "Maya", pose: "celebrating" },
      { name: "Jordan", pose: "thumbsup" },
      { name: "Priya", pose: "thumbsup" },
      { name: "Sam", pose: "celebrating" },
    ],
  },
};

function storyHairSvg(shape, hairColor) {
  if (shape === "side-swept") {
    return `<path d="M50 50 C48 28 62 18 86 20 C112 22 120 38 112 52 C104 36 90 32 74 36 C64 38 56 44 50 50Z" fill="${hairColor}"/>
      <path d="M86 20 C108 16 124 28 118 46 C110 34 98 30 86 28Z" fill="${hairColor}"/>`;
  }
  if (shape === "bun") {
    return `<ellipse cx="80" cy="36" rx="29" ry="16" fill="${hairColor}"/>
      <circle cx="80" cy="18" r="10" fill="${hairColor}"/>
      <rect x="52" y="34" width="56" height="12" rx="6" fill="${hairColor}"/>`;
  }
  if (shape === "flat-top") {
    return `<rect x="54" y="16" width="52" height="16" rx="3" fill="${hairColor}"/>
      <rect x="52" y="28" width="56" height="16" rx="6" fill="${hairColor}"/>`;
  }
  return `<ellipse cx="80" cy="36" rx="30" ry="18" fill="${hairColor}"/>
    <path d="M50 50 C52 32 64 24 80 24 C96 24 108 32 110 50 C98 40 62 40 50 50Z" fill="${hairColor}"/>`;
}

function storyMouthSvg(pose) {
  if (pose === "worried") {
    return `<path d="M70 64 Q80 61 90 64" fill="none" stroke="#7A4A32" stroke-width="2.2" stroke-linecap="round"/>`;
  }
  if (pose === "celebrating") {
    return `<path d="M66 60 Q80 76 94 60" fill="none" stroke="#7A4A32" stroke-width="2.4" stroke-linecap="round"/>`;
  }
  if (pose === "thumbsup" || pose === "pointing" || pose === "explaining") {
    return `<path d="M70 61 Q80 70 90 61" fill="none" stroke="#7A4A32" stroke-width="2.2" stroke-linecap="round"/>`;
  }
  return `<path d="M72 62 Q80 67 88 62" fill="none" stroke="#7A4A32" stroke-width="2.2" stroke-linecap="round"/>`;
}

function storyArmSvg(side, angle, outfitColor) {
  const shoulderX = side === "left" ? 50 : 110;
  const rectX = side === "left" ? 44 : 104;
  return `<rect x="${rectX}" y="86" width="12" height="46" rx="6" fill="${outfitColor}" transform="rotate(${angle} ${shoulderX} 90)"/>`;
}

function storyPoseLimbs(pose, outfitColor) {
  if (pose === "pointing") {
    return {
      arms: `${storyArmSvg("left", 10, outfitColor)}${storyArmSvg("right", -128, outfitColor)}`,
      legs: `${storyLegSvg("left", 0)}${storyLegSvg("right", 0)}`,
    };
  }
  if (pose === "worried") {
    return {
      arms: `<path d="M46 94 C62 118 98 78 116 108" fill="none" stroke="${outfitColor}" stroke-width="12" stroke-linecap="round"/>
        <path d="M114 94 C98 118 62 78 44 108" fill="none" stroke="${outfitColor}" stroke-width="12" stroke-linecap="round"/>`,
      legs: `${storyLegSvg("left", 0)}${storyLegSvg("right", 0)}`,
    };
  }
  if (pose === "celebrating") {
    return {
      arms: `${storyArmSvg("left", 128, outfitColor)}${storyArmSvg("right", -128, outfitColor)}`,
      legs: `${storyLegSvg("left", 0)}${storyLegSvg("right", 0)}`,
    };
  }
  if (pose === "thumbsup") {
    return {
      arms: `${storyArmSvg("left", 10, outfitColor)}
        <path d="M110 94 C124 104 116 124 98 126" fill="none" stroke="${outfitColor}" stroke-width="12" stroke-linecap="round"/>
        <rect x="86" y="108" width="18" height="18" rx="6" fill="${outfitColor}"/>
        <rect x="100" y="90" width="10" height="22" rx="5" fill="${outfitColor}"/>`,
      legs: `${storyLegSvg("left", 0)}${storyLegSvg("right", 0)}`,
    };
  }
  if (pose === "explaining") {
    return {
      arms: `${storyArmSvg("left", -28, outfitColor)}${storyArmSvg("right", -22, outfitColor)}
        <rect x="64" y="108" width="30" height="36" rx="3" fill="#ffffff" stroke="#9aa3b5" stroke-width="1.5"/>
        <path d="M70 118 H88 M70 126 H88 M70 134 H84" stroke="#9aa3b5" stroke-width="1.6" stroke-linecap="round"/>`,
      legs: `${storyLegSvg("left", 0)}${storyLegSvg("right", 0)}`,
    };
  }
  if (pose === "walking") {
    return {
      arms: `${storyArmSvg("left", 22, outfitColor)}${storyArmSvg("right", -18, outfitColor)}`,
      legs: `${storyLegSvg("left", -16, 4)}${storyLegSvg("right", 16, -2)}`,
    };
  }
  return {
    arms: `${storyArmSvg("left", 8, outfitColor)}${storyArmSvg("right", -8, outfitColor)}`,
    legs: `${storyLegSvg("left", 0)}${storyLegSvg("right", 0)}`,
  };
}

function storyLegSvg(side, angle, dx = 0) {
  const x = (side === "left" ? 62 : 86) + dx;
  const pivotX = x + 6;
  return `<rect x="${x}" y="146" width="12" height="44" rx="6" fill="#2c3348" transform="rotate(${angle} ${pivotX} 148)"/>`;
}

function renderCharacterSvg({ name, pose, outfitColor, hairColor, flip }) {
  const cast = STORY_CAST[name] || {};
  const hairShape = cast.hairShape || "cap";
  const limbs = storyPoseLimbs(pose, outfitColor);
  const brows =
    pose === "worried"
      ? `<path d="M66 42 L74 45" stroke="#7A4A32" stroke-width="2" stroke-linecap="round"/>
         <path d="M94 42 L86 45" stroke="#7A4A32" stroke-width="2" stroke-linecap="round"/>`
      : "";
  const figure = `
    ${limbs.legs}
    <rect x="52" y="80" width="56" height="70" rx="16" fill="${outfitColor}"/>
    ${limbs.arms}
    <circle cx="80" cy="50" r="28" fill="${STORY_SKIN_TONE}"/>
    ${storyHairSvg(hairShape, hairColor)}
    <circle cx="70" cy="50" r="2.6" fill="#1a1f36"/>
    <circle cx="90" cy="50" r="2.6" fill="#1a1f36"/>
    ${brows}
    ${storyMouthSvg(pose)}
  `;

  return `<svg viewBox="0 0 160 200" role="img" aria-label="${name}, ${pose}">
    <g${flip ? ' transform="translate(160 0) scale(-1 1)"' : ""}>${figure}</g>
  </svg>`;
}

function storyCharacterFigure(person, { small = false, flip = false, enterFrom = "left", walkingIn = true, enter = walkingIn } = {}) {
  const cast = STORY_CAST[person.name];
  const pose = walkingIn ? "walking" : person.pose;
  const enterClass = enter ? ` is-entering story-enter-${enterFrom}` : "";
  return `<figure class="story-character${small ? " story-character-small" : ""}${enterClass}" data-name="${cast.name}" data-rest-pose="${person.pose}" data-flip="${flip ? "true" : "false"}">
    ${renderCharacterSvg({
      name: cast.name,
      pose,
      outfitColor: cssToken(cast.outfitToken, cast.outfitColor),
      hairColor: cast.hairColor,
      flip,
    })}
    <figcaption>${cast.name} — ${cast.role}</figcaption>
  </figure>`;
}

function wrapStorySceneHtml(scene) {
  const spec = STORY_SCENE_CAST[scene.id];
  if (!spec) return scene.html;

  if (spec.layout === "ensemble") {
    return `<div class="story-scene-layout story-scene-ensemble">
      <div class="story-scene-copy">${scene.html}</div>
      <div class="story-cast-row">${spec.people
        .map((person, index) =>
          storyCharacterFigure(person, { small: true, enterFrom: index < 2 ? "left" : "right" })
        )
        .join("")}</div>
    </div>`;
  }

  if (spec.layout === "funnel-flow") {
    const maya = `<div class="story-flow-maya">${storyCharacterFigure(spec.person, { walkingIn: true, enter: false })}</div>`;
    const html = scene.html.replace(
      '<div class="story-lead-tokens">',
      `${maya}<div class="story-lead-tokens">`
    );
    return `<div class="story-scene-layout story-scene-funnel-flow">
      <div class="story-scene-copy">${html}</div>
    </div>`;
  }

  if (spec.layout === "handoff") {
    return `<div class="story-scene-layout story-scene-handoff">
      <div class="story-handoff-stage">
        <div class="story-handoff-priya is-crossing">${storyCharacterFigure(spec.people[0], { enterFrom: "left", walkingIn: false })}</div>
        <div class="story-handoff-clipboard" aria-hidden="true"><span></span><span></span><span></span></div>
        <div class="story-handoff-sam">${storyCharacterFigure(spec.people[1], { enterFrom: "right", walkingIn: false })}</div>
      </div>
      <div class="story-scene-copy story-pulse-copy">${scene.html}</div>
    </div>`;
  }

  return `<div class="story-scene-layout">
    <div class="story-cast-slot">${storyCharacterFigure(spec.person, { enterFrom: "left" })}</div>
    <div class="story-scene-copy">${scene.html}</div>
  </div>`;
}

const storyMotionTimers = [];

function clearStoryMotionTimers() {
  while (storyMotionTimers.length) {
    clearTimeout(storyMotionTimers.pop());
  }
}

function settleStoryCharacter(figure, poseOverride) {
  if (!figure) return;
  const name = figure.dataset.name;
  const cast = STORY_CAST[name];
  const pose = poseOverride || figure.dataset.restPose;
  const flip = figure.dataset.flip === "true";
  const svg = figure.querySelector("svg");
  if (!cast || !svg) return;
  svg.outerHTML = renderCharacterSvg({
    name: cast.name,
    pose,
    outfitColor: cssToken(cast.outfitToken, cast.outfitColor),
    hairColor: cast.hairColor,
    flip,
  });
  figure.classList.remove("is-entering");
  figure.dataset.restPose = pose;
}

function playStorySceneMotion(sceneId) {
  clearStoryMotionTimers();
  const sceneEl = document.getElementById("story-scene");
  if (!sceneEl) return;

  if (sceneId === 3) {
    const flow = sceneEl.querySelector(".story-funnel-flow");
    const mayaWrap = sceneEl.querySelector(".story-flow-maya");
    requestAnimationFrame(() => {
      flow?.classList.add("is-running");
      mayaWrap?.classList.add("is-walking");
    });
    return;
  }

  const figures = [...sceneEl.querySelectorAll(".story-character")];
  requestAnimationFrame(() => {
    sceneEl.querySelector(".story-handoff-priya")?.classList.add("is-crossing");
  });

  storyMotionTimers.push(
    window.setTimeout(() => {
      figures.forEach((figure) => {
        if (sceneId === 4) return;
        settleStoryCharacter(figure);
      });
    }, 740)
  );

  if (sceneId !== 4) return;

  storyMotionTimers.push(
    window.setTimeout(() => {
      const stage = sceneEl.querySelector(".story-handoff-stage");
      const priya = sceneEl.querySelector('.story-handoff-priya .story-character');
      stage?.classList.add("is-handoff");
      settleStoryCharacter(priya, "neutral");
    }, 920)
  );
  storyMotionTimers.push(
    window.setTimeout(() => {
      const sam = sceneEl.querySelector('.story-handoff-sam .story-character');
      settleStoryCharacter(sam, "thumbsup");
    }, 1400)
  );
  storyMotionTimers.push(
    window.setTimeout(() => {
      sceneEl.querySelector(".story-pulse-copy")?.classList.add("is-visible");
    }, 1750)
  );
}

const STORY_SCENE_COUNT = 10;
const STORY_AUTO_ADVANCE_MS = 4000;
const STORY_SCENE_DWELL_MS = {
  3: 6000,
  4: 5000,
};

function storySceneDwellMs(sceneId) {
  return STORY_SCENE_DWELL_MS[sceneId] ?? STORY_AUTO_ADVANCE_MS;
}

const storyState = {
  index: 0,
  playing: false,
  timer: null,
  timerGeneration: 0,
  scenes: [],
  data: null,
  bound: false,
};

function storyTabIsActive() {
  return Boolean(document.getElementById("story")?.classList.contains("active"));
}

function formatStoryPct(value) {
  return value == null || !Number.isFinite(value) ? "n/a" : `${value.toFixed(1)}%`;
}

function pickChannelInvestRows(summary) {
  const rows = (summary || []).filter((row) => row && row.CAC != null && row.cohortROI != null);
  if (!rows.length) return { best: null, worst: null };

  const lowestCac = rows.reduce((best, row) => (row.CAC < best.CAC ? row : best));
  const highestRoi = rows.reduce((best, row) => (row.cohortROI > best.cohortROI ? row : best));
  const highestCac = rows.reduce((worst, row) => (row.CAC > worst.CAC ? row : worst));
  const lowestRoi = rows.reduce((worst, row) => (row.cohortROI < worst.cohortROI ? row : worst));

  return {
    best: lowestCac.Lead_Source === highestRoi.Lead_Source ? lowestCac : highestRoi,
    worst: highestCac.Lead_Source === lowestRoi.Lead_Source ? highestCac : lowestRoi,
    lowestCac,
    highestRoi,
    highestCac,
    lowestRoi,
  };
}

function highConfidenceAnomaly(insights) {
  return (insights || []).find((insight) => insight.type === "anomaly" && insight.confidenceTier === "High") || null;
}

function buildStoryScenes(data) {
  const { kpis, funnelCounts, forecastPanelData, channelSummary, opportunityAging, insights } = data;
  const leadCount = funnelCounts[0] ? funnelCounts[0].count : 0;
  const closedWon = funnelCounts.find((stage) => stage.stage === "Closed Won");
  const closedWonPct = leadCount === 0 || !closedWon ? 0 : (closedWon.count / leadCount) * 100;
  const globalPace = forecastPanelData.globalPace;
  const coverage = forecastPanelData.coverage;
  const anomaly = highConfidenceAnomaly(insights);
  const topPerformer = (insights || []).find((insight) => insight.type === "top_performer") || null;
  const lostReasons = (insights || []).find((insight) => insight.type === "lost_reasons") || null;
  const invest = pickChannelInvestRows(channelSummary);
  const leadsPacing = formatStatPct(globalPace?.pacing.Leads);
  const revenuePacing = formatStatPct(globalPace?.pacing.Revenue);
  const revenueItf = formatStatPct(forecastPanelData.itf?.itf.Revenue);
  const coverageLabel = pipelineCoverageValue(coverage);
  const stalePct = formatStoryPct(opportunityAging?.stalePercentOfValue);

  const funnelGates = funnelCounts
    .map((stage) => {
      const pctOfLead = leadCount === 0 ? 0 : (stage.count / leadCount) * 100;
      return `<div class="story-funnel-gate">
        <span class="story-funnel-gate-line"></span>
        <span class="story-funnel-gate-label">${stage.stage}</span>
        <span class="story-funnel-gate-pct">${formatFunnelCount(stage.count)} · ${formatFunnelPct(pctOfLead)} of Leads</span>
      </div>`;
    })
    .join("");
  const leadDropStages = [null, "closed", "proposal", "opportunity", "opportunity", "sql", "sql", "mql", "mql", "mql"];
  const leadTokens = leadDropStages
    .map(
      (drop, index) =>
        `<span class="story-lead-token" style="--token-i:${index}; top:${12 + (index % 3) * 12}px"${
          drop ? ` data-drop="${drop}"` : ""
        }></span>`
    )
    .join("");

  const lostItems = (lostReasons?.reasons || [])
    .map(
      (item) =>
        `<li><span>${item.reason}</span><span>${item.count.toLocaleString("en-US")} · ${item.pct.toFixed(1)}%</span></li>`
    )
    .join("");

  const investLine =
    invest.best && invest.worst
      ? `${invest.best.Lead_Source} is the efficient place to spend: CAC ${formatCacCurrency(invest.best.CAC)} and ROI ${formatRoiMultiple(invest.best.cohortROI)}. ${invest.worst.Lead_Source} is the expensive laggard: CAC ${formatCacCurrency(invest.worst.CAC)} and ROI ${formatRoiMultiple(invest.worst.cohortROI)}.`
      : "Channel CAC and ROI rows are unavailable.";

  const recapPulse = `Quarter pulse: Leads pacing ${leadsPacing}, revenue pacing ${revenuePacing}, index to forecast ${revenueItf}, pipeline coverage ${coverageLabel}.`;
  const recapProblem = anomaly
    ? `${anomaly.source} + ${anomaly.region} SQL→Opportunity conversion fell to ${formatStoryPct(anomaly.recentRate)} from a baseline of ${formatStoryPct(anomaly.baselineRate)} (${formatStoryPct(anomaly.relativeDropPct)} relative drop).`
    : "No high-confidence conversion anomaly is currently flagged.";
  const recapLost = lostReasons?.hasDominantReason
    ? lostReasons.message
    : "No single lost reason dominates — losses are spread evenly.";

  return [
    {
      id: 1,
      source:
        "Title uses kpis.totalLeads from computeOverviewKpis(leads); subtext is the requested date-range label.",
      html: `<p class="story-kicker">Scene 1 of ${STORY_SCENE_COUNT}</p>
        <h3>${kpis.totalLeads.toLocaleString("en-US")} leads. One funnel. Here's the story.</h3>
        <p class="story-subtext">Lead to Closed Won — Dec 2024 to Dec 2026</p>`,
    },
    {
      id: 2,
      source: "kpis.totalLeads from the same computeOverviewKpis(leads) object passed to renderKpiTiles.",
      html: `<p class="story-kicker">Scene 2 of ${STORY_SCENE_COUNT}</p>
        <h3>Total Leads</h3>
        <p class="story-hero-value" id="story-total-leads">${kpis.totalLeads.toLocaleString("en-US")}</p>
        <p class="story-line">Every deal starts here.</p>`,
    },
    {
      id: 3,
      source:
        "funnelCounts from computeFunnelCounts(leads); Closed Won % of Leads uses the same count/leadCount math as the Overview funnel.",
      html: `<p class="story-kicker">Scene 3 of ${STORY_SCENE_COUNT}</p>
        <h3>The Funnel</h3>
        <div class="story-funnel-flow">
          <div class="story-funnel-flow-head"><span>Leads · ${leadCount.toLocaleString("en-US")}</span><span>Customers</span></div>
          <div class="story-funnel-gates">${funnelGates}</div>
          <div class="story-lead-tokens">${leadTokens}</div>
        </div>
        <p class="story-line">Only ${formatFunnelPct(closedWonPct)} of leads become revenue.</p>`,
    },
    {
      id: 4,
      source:
        "forecastPanelData.globalPace.pacing, forecastPanelData.itf.itf.Revenue, and forecastPanelData.coverage from buildForecastPanelData — the same snapshot renderForecastMomentumPanel uses.",
      html: `<p class="story-kicker">Scene 4 of ${STORY_SCENE_COUNT}</p>
        <h3>Quarter Pulse</h3>
        <ul class="story-stat-list">
          <li><span>Pacing — Leads</span><span>${leadsPacing}</span></li>
          <li><span>Pacing — Revenue</span><span>${revenuePacing}</span></li>
          <li><span>Index to Forecast</span><span>${revenueItf}</span></li>
          <li><span>Pipeline Coverage</span><span>${coverageLabel}</span></li>
        </ul>
        <p class="story-line">Largely on track this quarter — but let's look closer.</p>`,
    },
    {
      id: 5,
      source:
        "High-confidence anomaly object from InsightEngine.generateInsights(leads): recentRate, baselineRate, relativeDropPct.",
      html: `<p class="story-kicker">Scene 5 of ${STORY_SCENE_COUNT}</p>
        <h3>The Problem</h3>
        <p class="story-hero-value">${anomaly ? `${anomaly.source} + ${anomaly.region}` : "No high-confidence anomaly"}</p>
        <ul class="story-stat-list">
          <li><span>Recent rate</span><span>${anomaly ? formatStoryPct(anomaly.recentRate) : "n/a"}</span></li>
          <li><span>Baseline rate</span><span>${anomaly ? formatStoryPct(anomaly.baselineRate) : "n/a"}</span></li>
          <li><span>Relative drop</span><span>${anomaly ? formatStoryPct(anomaly.relativeDropPct) : "n/a"}</span></li>
        </ul>
        <p class="story-line">One channel just broke down.</p>`,
    },
    {
      id: 6,
      source:
        "channelSummary from CacRoiEngine.computeChannelSummary(leads, spendData); best/worst rows are the lowest CAC + highest ROI vs highest CAC + lowest ROI.",
      html: `<p class="story-kicker">Scene 6 of ${STORY_SCENE_COUNT}</p>
        <h3>Where to Invest</h3>
        <ul class="story-stat-list">
          <li><span>Best CAC / ROI</span><span>${invest.best ? `${invest.best.Lead_Source} · ${formatCacCurrency(invest.best.CAC)} · ${formatRoiMultiple(invest.best.cohortROI)}` : "n/a"}</span></li>
          <li><span>Worst CAC / ROI</span><span>${invest.worst ? `${invest.worst.Lead_Source} · ${formatCacCurrency(invest.worst.CAC)} · ${formatRoiMultiple(invest.worst.cohortROI)}` : "n/a"}</span></li>
        </ul>
        <p class="story-line">${investLine}</p>`,
    },
    {
      id: 7,
      source: "Top performer insight from InsightEngine.generateInsights(leads): source, region, rate, n.",
      html: `<p class="story-kicker">Scene 7 of ${STORY_SCENE_COUNT}</p>
        <h3>The Bright Spot</h3>
        <p class="story-hero-value">${topPerformer ? `${topPerformer.source} + ${topPerformer.region}` : "n/a"}</p>
        <ul class="story-stat-list">
          <li><span>SQL→Opportunity rate</span><span>${topPerformer ? formatStoryPct(topPerformer.rate) : "n/a"}</span></li>
          <li><span>Sample size</span><span>${topPerformer ? `n=${topPerformer.n}` : "n/a"}</span></li>
        </ul>
        <p class="story-line">Not everything is struggling — this one is thriving.</p>`,
    },
    {
      id: 8,
      source:
        "opportunityAging.stalePercentOfValue from ForecastEngine.computeOpportunityAging(leads) and forecastPanelData.coverage from the Forecast & Momentum snapshot.",
      html: `<p class="story-kicker">Scene 8 of ${STORY_SCENE_COUNT}</p>
        <h3>Pipeline Health</h3>
        <ul class="story-stat-list">
          <li><span>Stale 90+ pipeline value</span><span>${stalePct}</span></li>
          <li><span>Pipeline Coverage</span><span>${coverageLabel}</span></li>
        </ul>
        <p class="story-line">Pipeline isn't stale, and coverage looks healthy for what's left this quarter.</p>`,
    },
    {
      id: 9,
      source: "lost_reasons insight from InsightEngine.generateInsights(leads): all five reasons with pct.",
      html: `<p class="story-kicker">Scene 9 of ${STORY_SCENE_COUNT}</p>
        <h3>Why Deals Are Lost</h3>
        <ul class="story-reason-list">${lostItems}</ul>
        <p class="story-line">No single reason dominates — losses are spread evenly.</p>`,
    },
    {
      id: 10,
      source:
        "Recap reuses scene 4 forecastPanelData values, scene 5 high-confidence anomaly fields, and scene 9 lost_reasons takeaway.",
      html: `<p class="story-kicker">Scene 10 of ${STORY_SCENE_COUNT}</p>
        <h3>Close</h3>
        <ul class="story-recap-list">
          <li>${recapPulse}</li>
          <li>${recapProblem}</li>
          <li>${recapLost}</li>
        </ul>
        <button type="button" class="story-control-btn story-explore-btn" id="story-explore-dashboard">Explore the full dashboard →</button>`,
    },
  ];
}

function renderStoryDots() {
  const dots = document.getElementById("story-dots");
  if (!dots) return;
  dots.innerHTML = Array.from({ length: STORY_SCENE_COUNT }, (_, index) => {
    const current = index === storyState.index;
    return `<button type="button" class="story-dot${current ? " active" : ""}" data-scene="${index}" aria-label="Go to scene ${index + 1}"${current ? ' aria-current="true"' : ""}></button>`;
  }).join("");
}

function renderStoryScene() {
  const sceneEl = document.getElementById("story-scene");
  const playBtn = document.getElementById("story-play-toggle");
  const scene = storyState.scenes[storyState.index];
  if (!sceneEl || !scene) return;

  sceneEl.innerHTML = wrapStorySceneHtml(scene);
  sceneEl.dataset.scene = String(storyState.index + 1);
  playStorySceneMotion(scene.id);
  renderStoryDots();

  if (playBtn) {
    playBtn.textContent = storyState.playing ? "Pause" : "Play";
    playBtn.setAttribute("aria-pressed", storyState.playing ? "true" : "false");
  }

  const exploreBtn = document.getElementById("story-explore-dashboard");
  if (exploreBtn) {
    exploreBtn.addEventListener("click", () => {
      pauseStoryPlayback();
      activateTab("overview");
    });
  }
}

function stopStoryTimer() {
  storyState.timerGeneration += 1;
  if (storyState.timer != null) {
    clearInterval(storyState.timer);
    clearTimeout(storyState.timer);
    storyState.timer = null;
  }
}

function pauseStoryPlayback() {
  storyState.playing = false;
  stopStoryTimer();
  const playBtn = document.getElementById("story-play-toggle");
  if (playBtn) {
    playBtn.textContent = "Play";
    playBtn.setAttribute("aria-pressed", "false");
  }
}

function scheduleStoryAdvance() {
  if (storyState.timer != null) {
    clearTimeout(storyState.timer);
    storyState.timer = null;
  }
  if (!storyState.playing) return;
  if (storyState.index >= STORY_SCENE_COUNT - 1) {
    pauseStoryPlayback();
    return;
  }
  const generation = storyState.timerGeneration;
  const sceneId = storyState.scenes[storyState.index]?.id ?? storyState.index + 1;
  storyState.timer = window.setTimeout(() => {
    if (generation !== storyState.timerGeneration || !storyState.playing) return;
    storyState.timer = null;
    if (storyState.index >= STORY_SCENE_COUNT - 1) {
      pauseStoryPlayback();
      return;
    }
    storyState.index += 1;
    renderStoryScene();
    if (storyState.index >= STORY_SCENE_COUNT - 1) {
      pauseStoryPlayback();
      return;
    }
    scheduleStoryAdvance();
  }, storySceneDwellMs(sceneId));
}

function startStoryPlayback() {
  stopStoryTimer();
  if (storyState.index >= STORY_SCENE_COUNT - 1) {
    pauseStoryPlayback();
    return;
  }
  storyState.playing = true;
  syncStoryPlayButton();
  scheduleStoryAdvance();
}

function syncStoryPlayButton() {
  const playBtn = document.getElementById("story-play-toggle");
  if (!playBtn) return;
  playBtn.textContent = storyState.playing ? "Pause" : "Play";
  playBtn.setAttribute("aria-pressed", storyState.playing ? "true" : "false");
}

function goToStoryScene(index, { manual = false } = {}) {
  const nextIndex = Math.max(0, Math.min(STORY_SCENE_COUNT - 1, index));
  if (manual) pauseStoryPlayback();
  storyState.index = nextIndex;
  renderStoryScene();
}

function bindStoryControls() {
  if (storyState.bound) return;
  storyState.bound = true;

  document.getElementById("story-play-toggle")?.addEventListener("click", () => {
    if (storyState.playing) pauseStoryPlayback();
    else startStoryPlayback();
    syncStoryPlayButton();
  });
  document.getElementById("story-prev")?.addEventListener("click", () => {
    goToStoryScene(storyState.index - 1, { manual: true });
  });
  document.getElementById("story-next")?.addEventListener("click", () => {
    goToStoryScene(storyState.index + 1, { manual: true });
  });
  document.getElementById("story-dots")?.addEventListener("click", (event) => {
    const dot = event.target.closest(".story-dot");
    if (!dot) return;
    goToStoryScene(Number(dot.dataset.scene), { manual: true });
  });
  document.addEventListener("keydown", (event) => {
    if (!storyTabIsActive()) return;
    if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
    event.preventDefault();
    if (event.key === "ArrowLeft") goToStoryScene(storyState.index - 1, { manual: true });
    if (event.key === "ArrowRight") goToStoryScene(storyState.index + 1, { manual: true });
  });
}

function setupStoryTab(data) {
  storyState.data = data;
  storyState.scenes = buildStoryScenes(data);
  storyState.index = 0;
  pauseStoryPlayback();
  bindStoryControls();
  renderStoryScene();
}

function logStoryTabValidation(data) {
  console.log("Story tab validation");
  console.log("a. Scene number sources (no hardcoded duplicate metrics)");
  console.table(storyState.scenes.map((scene) => ({ scene: scene.id, source: scene.source })));

  const overviewTotal = document.getElementById("kpi-total-leads")?.textContent.trim() || "";
  goToStoryScene(1);
  const scene2Total = document.getElementById("story-total-leads")?.textContent.trim() || "";
  console.log("b. Scene 2 Total Leads vs Overview tile");
  console.table([
    {
      overviewTotalLeads: overviewTotal,
      scene2TotalLeads: scene2Total,
      sameKpisReference: data.kpis === storyState.data.kpis,
      matches: overviewTotal === scene2Total && data.kpis.totalLeads.toLocaleString("en-US") === scene2Total,
    },
  ]);

  const anomaly = highConfidenceAnomaly(data.insights);
  const insightsMeta =
    [...document.querySelectorAll("#insights-list .insight-card")].find((card) =>
      card.querySelector(".insight-kicker")?.textContent.includes("Warning")
    )?.querySelector(".insight-meta")?.textContent.trim() || "";
  const expectedMeta = anomaly
    ? `Recent ${anomaly.recentRate.toFixed(1)}% (n=${anomaly.recentN}) · baseline ${anomaly.baselineRate.toFixed(1)}% (n=${anomaly.baselineN}) · drop ${anomaly.relativeDropPct.toFixed(1)}%`
    : "";
  goToStoryScene(4);
  const scene5Text = document.getElementById("story-scene")?.textContent || "";
  console.log("c. Scene 5 anomaly vs Insights High-confidence warning card");
  console.table([
    {
      source: anomaly?.source,
      region: anomaly?.region,
      recentRate: anomaly?.recentRate,
      baselineRate: anomaly?.baselineRate,
      relativeDropPct: anomaly?.relativeDropPct,
      insightsMeta,
      expectedMeta,
      insightsMatch: insightsMeta === expectedMeta,
      scene5HasRecent: anomaly ? scene5Text.includes(formatStoryPct(anomaly.recentRate)) : false,
      scene5HasBaseline: anomaly ? scene5Text.includes(formatStoryPct(anomaly.baselineRate)) : false,
      scene5HasDrop: anomaly ? scene5Text.includes(formatStoryPct(anomaly.relativeDropPct)) : false,
    },
  ]);

  const previouslyActive = document.querySelector(".tab-section.active")?.id || "overview";
  activateTab("story");
  goToStoryScene(0);
  document.getElementById("story-next")?.click();
  const afterNext = storyState.index;
  document.getElementById("story-prev")?.click();
  const afterPrev = storyState.index;
  document.querySelector('.story-dot[data-scene="6"]')?.click();
  const afterDot = storyState.index;
  document.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true }));
  const afterArrow = storyState.index;
  document.getElementById("story-play-toggle")?.click();
  const playingAfterPlay = storyState.playing;
  document.getElementById("story-play-toggle")?.click();
  const pausedAfterPause = !storyState.playing;
  goToStoryScene(STORY_SCENE_COUNT - 1, { manual: true });
  document.getElementById("story-next")?.click();
  const stoppedAtTen = storyState.index === STORY_SCENE_COUNT - 1;
  startStoryPlayback();
  const playOnLastSceneStopped = !storyState.playing && storyState.index === STORY_SCENE_COUNT - 1;
  goToStoryScene(0);
  pauseStoryPlayback();
  activateTab(previouslyActive);

  console.log("d. Story navigation controls");
  console.table([
    {
      afterNextIsScene2: afterNext === 1,
      afterPrevIsScene1: afterPrev === 0,
      afterDotIsScene7: afterDot === 6,
      afterArrowIsScene8: afterArrow === 7,
      playStarts: playingAfterPlay,
      pauseStops: pausedAfterPause,
      nextFromScene10StopsAt10: stoppedAtTen,
      playOnScene10DoesNotLoop: playOnLastSceneStopped,
      autoAdvanceMs: STORY_AUTO_ADVANCE_MS,
      scene3DwellMs: storySceneDwellMs(3),
      scene4DwellMs: storySceneDwellMs(4),
    },
  ]);
}

async function initDashboard() {
  let unifiedTrendRendered = false;
  let forecastDetailRendered = false;
  let forecastAccuracyRendered = false;
  let lostReasonTrendRendered = false;
  let dashboardLeads = null;
  let dashboardForecast = null;

  function renderTrendsTabIfNeeded() {
    if (!document.getElementById("trends")?.classList.contains("active")) return;

    if (!unifiedTrendRendered && dashboardLeads) {
      setupUnifiedTrendChart(dashboardLeads);
      unifiedTrendRendered = true;
    }

    if (!forecastDetailRendered && dashboardLeads && dashboardForecast) {
      setupForecastDetail(dashboardLeads, dashboardForecast);
      forecastDetailRendered = true;
    }

    if (!forecastAccuracyRendered && dashboardLeads && dashboardForecast) {
      renderForecastAccuracy(dashboardLeads, dashboardForecast);
      logForecastAccuracyValidation(dashboardLeads, dashboardForecast);
      forecastAccuracyRendered = true;
    }
  }

  function renderInsightsTabIfNeeded() {
    if (!document.getElementById("insights")?.classList.contains("active")) return;
    if (!lostReasonTrendRendered && dashboardLeads) {
      renderLostReasonTrendChart(dashboardLeads);
      lostReasonTrendRendered = true;
    }
  }

  setupTabSwitching((tabId) => {
    if (tabId === "trends") renderTrendsTabIfNeeded();
    if (tabId === "insights") renderInsightsTabIfNeeded();
    if (tabId !== "story") pauseStoryPlayback();
  });

  const [leads, forecastData, spendData] = await Promise.all([loadData(), loadForecastData(), loadSpendData()]);
  dashboardLeads = leads;
  dashboardForecast = forecastData;
  const funnelCounts = computeFunnelCounts(leads);
  const kpis = computeOverviewKpis(leads);
  const salesVelocity = computeSalesVelocity(funnelCounts, kpis, leads);
  logUnifiedTrendValidation(leads);
  const sqlOpportunityGrid = computeSegmentationGrid(leads, "sqlToOpportunity");
  const mqlSqlGrid = computeSegmentationGrid(leads, "mqlToSql");
  renderSegmentationTable(sqlOpportunityGrid);
  renderSegmentationTable(mqlSqlGrid, "mql-sql-segmentation-table");
  logSegmentationHeatmapValidation(sqlOpportunityGrid, mqlSqlGrid);
  const channelPerformance = CacRoiEngine.computeChannelPerformance(leads, spendData);
  const channelSummary = CacRoiEngine.computeChannelSummary(leads, spendData);
  const repScorecardRows = RepScorecardEngine.computeRepScorecard(leads);
  const opportunityAging = ForecastEngine.computeOpportunityAging(leads);
  const insights = InsightEngine.generateInsights(leads);
  const forecastPanelData = buildForecastPanelData(leads, forecastData);
  renderChannelPerformance(channelSummary, channelPerformance);
  renderRepScorecard(repScorecardRows);
  renderOpportunityAging(leads, opportunityAging);
  renderInsights(insights);
  logAnomalyConfidenceValidation(leads);
  logLostReasonTrendValidation(leads);

  logOverviewForecastValidation(leads, forecastData);
  logWoWTrendValidation(leads);
  renderKpiTiles(kpis);
  logMedianDealCycleValidation(kpis);
  renderSalesVelocityTile(salesVelocity);
  logSalesVelocityValidation(salesVelocity);
  renderFunnelChart(funnelCounts);
  renderForecastMomentumPanel(forecastPanelData);
  bindDefinitionTooltips();
  logDefinitionTooltipValidation(leads, forecastData);
  logLeadVelocityRateValidation(leads);
  logPipelineCoverageValidation(leads, forecastData);
  window.addEventListener("resize", () => renderForecastMomentumPanel(forecastPanelData));

  setupStoryTab({
    leads,
    forecastData,
    spendData,
    kpis,
    funnelCounts,
    forecastPanelData,
    channelSummary,
    channelPerformance,
    repScorecardRows,
    opportunityAging,
    insights,
  });
  logStoryTabValidation(storyState.data);

  renderTrendsTabIfNeeded();
  renderInsightsTabIfNeeded();
}

document.addEventListener("DOMContentLoaded", () => {
  initDashboard().catch((error) => {
    console.error(error);
    const overview = document.getElementById("overview");
    if (overview) {
      const errorEl = document.createElement("p");
      errorEl.className = "placeholder-message";
      errorEl.textContent = "Unable to load dashboard data.";
      overview.appendChild(errorEl);
    }
  });
});
