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
const PERIOD_BUCKET_COUNT = 5;
const PERIOD_LENGTH_DAYS = 36;
const SEGMENT_SOURCES = ["Paid Search", "Referral", "Webinar", "Outbound", "Partner"];
const SEGMENT_REGIONS = ["NA", "EMEA", "APAC", "LATAM"];
const LOW_SAMPLE_THRESHOLD = 10;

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

function clampPeriodIndex(periodIndex) {
  if (periodIndex < 0) return 0;
  if (periodIndex > PERIOD_BUCKET_COUNT - 1) return PERIOD_BUCKET_COUNT - 1;
  return periodIndex;
}

function rateToPercent(converted, total) {
  if (total === 0) return null;
  return (converted / total) * 100;
}

function periodLabel(periodNumber, isOldest, isNewest) {
  if (isOldest) return `Period ${periodNumber} (oldest)`;
  if (isNewest) return `Period ${periodNumber} (most recent)`;
  return `Period ${periodNumber}`;
}

function bucketByPeriod(leads) {
  const buckets = Array.from({ length: PERIOD_BUCKET_COUNT }, () => ({
    allSql: 0,
    allOpp: 0,
    outboundApacSql: 0,
    outboundApacOpp: 0,
  }));

  leads.forEach((lead) => {
    if (!lead.sql_date) return;

    const daysAgo = Math.floor((TODAY - new Date(lead.sql_date)) / MS_PER_DAY);
    const periodIndex = clampPeriodIndex(Math.floor(daysAgo / PERIOD_LENGTH_DAYS));
    const bucket = buckets[periodIndex];
    const reachedOpportunity = lead.opportunity_date != null;
    const isOutboundApac = lead.lead_source === "Outbound" && lead.region === "APAC";

    bucket.allSql += 1;
    if (reachedOpportunity) bucket.allOpp += 1;

    if (isOutboundApac) {
      bucket.outboundApacSql += 1;
      if (reachedOpportunity) bucket.outboundApacOpp += 1;
    }
  });

  const periodLabels = [];
  const overallRates = [];
  const outboundApacRates = [];
  const outboundApacSampleSizes = [];

  for (let periodIndex = PERIOD_BUCKET_COUNT - 1; periodIndex >= 0; periodIndex -= 1) {
    const bucket = buckets[periodIndex];
    const periodNumber = periodIndex + 1;
    periodLabels.push(
      periodLabel(periodNumber, periodNumber === PERIOD_BUCKET_COUNT, periodNumber === 1)
    );
    overallRates.push(rateToPercent(bucket.allOpp, bucket.allSql));
    outboundApacRates.push(rateToPercent(bucket.outboundApacOpp, bucket.outboundApacSql));
    outboundApacSampleSizes.push(bucket.outboundApacSql);
  }

  return { periodLabels, overallRates, outboundApacRates, outboundApacSampleSizes };
}

function renderTrendsSampleCaption(periodRates) {
  const caption = document.getElementById("trends-sample-caption");
  if (!caption) return;

  const sizes = periodRates.outboundApacSampleSizes;
  const period2n = sizes[sizes.length - 2];
  const period1n = sizes[sizes.length - 1];
  caption.textContent = `Outbound + APAC sample sizes: Period 2 n=${period2n}, Period 1 n=${period1n} (leads reaching SQL)`;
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

function renderChannelPerformance(leads, spendData) {
  const table = document.getElementById("channel-performance-table");
  const note = document.getElementById("channel-performance-note");
  if (!table || !note || !window.CacRoiEngine) return;

  const summary = [...CacRoiEngine.computeChannelSummary(leads, spendData)].sort(
    (a, b) => (b.cohortROI || 0) - (a.cohortROI || 0)
  );
  const performance = CacRoiEngine.computeChannelPerformance(leads, spendData);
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

function renderRepScorecard(leads) {
  const table = document.getElementById("rep-scorecard-table");
  if (!table || !window.RepScorecardEngine) return;

  const rows = RepScorecardEngine.computeRepScorecard(leads);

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

function renderOpportunityAging(leads) {
  const table = document.getElementById("opportunity-aging-table");
  const staleNote = document.getElementById("opportunity-aging-stale-note");
  if (!table || !window.ForecastEngine) return null;

  const aging = ForecastEngine.computeOpportunityAging(leads);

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

function setupTabSwitching(onTabChange) {
  const tabButtons = document.querySelectorAll(".tab-button");
  const tabSections = document.querySelectorAll(".tab-section");

  tabButtons.forEach((button) => {
    button.addEventListener("click", () => {
      const targetId = button.dataset.tab;

      tabButtons.forEach((btn) => btn.classList.toggle("active", btn === button));
      tabSections.forEach((section) => {
        section.classList.toggle("active", section.id === targetId);
      });

      if (typeof onTabChange === "function") {
        onTabChange(targetId);
      }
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

function monthlyTrendTooltipHtml(row) {
  const conversion = row.conversionRate == null || !Number.isFinite(row.conversionRate)
    ? "n/a"
    : `${row.conversionRate.toFixed(1)}%`;
  return [
    `<strong>${row.periodLabel}</strong>`,
    `Lead volume: ${Number(row.leadVolume).toLocaleString("en-US")} (MoM ${formatTrendChangePct(row.leadVolumeMoMPct)})`,
    `Conversion rate: ${conversion} (MoM ${formatTrendChangePct(row.conversionRateMoMPct)})`,
  ].join("<br>");
}

function getMonthlyTrendTooltip() {
  return document.querySelector(".monthly-trend-card .funnel-tooltip");
}

function hideMonthlyTrendTooltip() {
  const tooltip = getMonthlyTrendTooltip();
  if (tooltip) tooltip.hidden = true;
}

function showMonthlyTrendTooltip(chart, tooltipModel, trendRows) {
  const tooltip = getMonthlyTrendTooltip();
  const wrap = chart.canvas.parentElement;
  if (!tooltip || !wrap) return;

  if (!tooltipModel.opacity) {
    tooltip.hidden = true;
    return;
  }

  const index = tooltipModel.dataPoints?.[0]?.dataIndex;
  const row = Number.isInteger(index) ? trendRows[index] : null;
  if (!row) {
    tooltip.hidden = true;
    return;
  }

  tooltip.innerHTML = monthlyTrendTooltipHtml(row);
  tooltip.hidden = false;

  const offsetX = tooltipModel.caretX + 12;
  const offsetY = tooltipModel.caretY + 12;
  const maxLeft = wrap.clientWidth - tooltip.offsetWidth - 8;
  const maxTop = wrap.clientHeight - tooltip.offsetHeight - 8;
  tooltip.style.left = `${Math.max(8, Math.min(offsetX, maxLeft))}px`;
  tooltip.style.top = `${Math.max(8, Math.min(offsetY, maxTop))}px`;
}

function renderMonthlyTrendChart(leads) {
  const canvas = document.getElementById("monthlyTrendChart");
  if (!canvas) return;

  const trend = ForecastEngine.computeMoMTrend(leads);

  new Chart(canvas, {
    type: "line",
    data: {
      labels: trend.map((row) => row.periodLabel),
      datasets: [
        {
          label: "Lead Volume",
          data: trend.map((row) => row.leadVolume),
          yAxisID: "y",
          borderColor: "#0070ba",
          backgroundColor: "rgba(0, 112, 186, 0.12)",
          pointBackgroundColor: "#0070ba",
          pointRadius: 3,
          borderWidth: 2.5,
          tension: 0.2,
          spanGaps: false,
        },
        {
          label: "Conversion Rate",
          data: trend.map((row) => row.conversionRate),
          yAxisID: "y1",
          borderColor: "#e85d04",
          backgroundColor: "rgba(232, 93, 4, 0.12)",
          pointBackgroundColor: "#e85d04",
          pointRadius: 3,
          borderWidth: 2.5,
          tension: 0.2,
          spanGaps: true,
        },
      ],
    },
    options: {
      responsive: true,
      maintainAspectRatio: false,
      interaction: { mode: "index", intersect: false },
      plugins: {
        legend: { display: true, position: "top" },
        tooltip: {
          enabled: false,
          external: (context) => showMonthlyTrendTooltip(context.chart, context.tooltip, trend),
        },
      },
      scales: {
        x: {
          title: { display: true, text: "Month" },
          ticks: { maxRotation: 45, minRotation: 0, autoSkip: true },
        },
        y: {
          type: "linear",
          position: "left",
          beginAtZero: true,
          title: { display: true, text: "Lead Volume" },
          ticks: {
            callback: (value) => Number(value).toLocaleString("en-US"),
          },
        },
        y1: {
          type: "linear",
          position: "right",
          min: 0,
          max: 100,
          grid: { drawOnChartArea: false },
          title: { display: true, text: "Conversion Rate %" },
          ticks: {
            callback: (value) => `${value}%`,
          },
        },
      },
    },
  });

  canvas.addEventListener("mouseleave", hideMonthlyTrendTooltip);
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

function renderTrendsChart(periodRates) {
  const canvas = document.getElementById("trendsChart");

  new Chart(canvas, {
    type: "line",
    data: {
      labels: periodRates.periodLabels,
      datasets: [
        {
          label: "Overall SQL→Opportunity rate",
          data: periodRates.overallRates,
          borderColor: "#0070ba",
          backgroundColor: "rgba(0, 112, 186, 0.12)",
          pointBackgroundColor: "#0070ba",
          pointRadius: 3,
          borderWidth: 2.5,
          tension: 0.2,
          spanGaps: false,
        },
        {
          label: "Outbound + APAC SQL→Opportunity rate",
          data: periodRates.outboundApacRates,
          borderColor: "#e85d04",
          backgroundColor: "rgba(232, 93, 4, 0.12)",
          pointBackgroundColor: "#e85d04",
          pointRadius: 3,
          borderWidth: 2.5,
          tension: 0.2,
          spanGaps: false,
        },
      ],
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
              if (value == null) return `${context.dataset.label}: no data`;
              return `${context.dataset.label}: ${value.toFixed(1)}%`;
            },
          },
        },
      },
      scales: {
        x: {
          title: { display: true, text: "Period (oldest → newest)" },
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
}

function insightKicker(insight) {
  if (insight.type === "anomaly") return "Warning";
  if (insight.type === "top_performer") return "Top performer";
  if (insight.type === "lost_reasons") return "Closed Lost reasons";
  return insight.severity;
}

const LOST_REASON_COLORS = {
  Budget: "#001c64",
  Competitor: "#0070ba",
  "No fit": "#009cde",
  "No response": "#1f9d6a",
  Timing: "#e85d04",
  Unknown: "#7a8499",
};
const LOST_REASON_SHARE_MOVE_PP = 10;

function lostReasonColor(reason, index) {
  return LOST_REASON_COLORS[reason] || FUNNEL_COLORS[index % FUNNEL_COLORS.length];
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

function renderInsights(insights) {
  const list = document.getElementById("insights-list");
  if (!list) return;

  if (!insights.length) {
    list.innerHTML = '<p class="placeholder-message">No insights available for the current data.</p>';
    return;
  }

  list.innerHTML = insights
    .map((insight) => {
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

      return `<article class="insight-card severity-${insight.severity}">
        <p class="insight-kicker">${insightKicker(insight)}</p>
        <p class="insight-message">${insight.message}</p>
        ${meta.length ? `<p class="insight-meta">${meta.join("")}</p>` : ""}
        ${reasons}
      </article>`;
    })
    .join("");
}

const FUNNEL_COLORS = ["#001c64", "#003087", "#0070ba", "#009cde", "#4db8e8", "#1f9d6a"];
const SVG_NS = "http://www.w3.org/2000/svg";

function formatFunnelCount(value) {
  return Number(value).toLocaleString("en-US");
}

function formatFunnelPct(value) {
  return `${value.toFixed(1)}%`;
}

function funnelStageLabel(stage, count, pctOfLead) {
  return `${stage} — ${formatFunnelCount(count)} (${formatFunnelPct(pctOfLead)} of Leads)`;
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

function renderForecastMomentumPanel(leads, forecastData) {
  const list = document.getElementById("forecast-stat-list");
  const card = document.getElementById("forecast-momentum-card");
  const funnelCard = document.querySelector(".overview-funnel-card");
  if (!list || !card) return;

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

function renderForecastAccuracy(leads, forecastData) {
  const table = document.getElementById("forecast-accuracy-table");
  if (!table) return [];

  const rows = [...ForecastEngine.computeForecastAccuracy(leads, forecastData)].sort((a, b) => {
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
      const pctOfLead = leadCount === 0 ? 0 : (item.count / leadCount) * 100;

      const group = createSvgEl("g", {
        class: "funnel-stage",
        tabindex: "0",
        role: "listitem",
      });

      const polygon = createSvgEl("polygon", {
        points: `${topLeft},${topY} ${topRight},${topY} ${bottomRight},${bottomY} ${bottomLeft},${bottomY}`,
        fill: FUNNEL_COLORS[index],
      });

      const labelText = funnelStageLabel(item.stage, item.count, pctOfLead);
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

async function initDashboard() {
  let periodRates = null;
  let trendsChartRendered = false;
  let monthlyTrendRendered = false;
  let forecastDetailRendered = false;
  let forecastAccuracyRendered = false;
  let lostReasonTrendRendered = false;
  let dashboardLeads = null;
  let dashboardForecast = null;

  function renderTrendsTabIfNeeded() {
    if (!document.getElementById("trends")?.classList.contains("active")) return;

    if (!trendsChartRendered && periodRates) {
      renderTrendsChart(periodRates);
      trendsChartRendered = true;
    }

    if (!monthlyTrendRendered && dashboardLeads) {
      renderMonthlyTrendChart(dashboardLeads);
      monthlyTrendRendered = true;
    }

    if (!forecastDetailRendered && dashboardLeads && dashboardForecast) {
      setupForecastDetail(dashboardLeads, dashboardForecast);
      forecastDetailRendered = true;
    }

    if (!forecastAccuracyRendered && dashboardLeads && dashboardForecast) {
      renderForecastAccuracy(dashboardLeads, dashboardForecast);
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
  });

  const [leads, forecastData, spendData] = await Promise.all([loadData(), loadForecastData(), loadSpendData()]);
  dashboardLeads = leads;
  dashboardForecast = forecastData;
  const funnelCounts = computeFunnelCounts(leads);
  const kpis = computeOverviewKpis(leads);
  const salesVelocity = computeSalesVelocity(funnelCounts, kpis, leads);
  periodRates = bucketByPeriod(leads);
  renderTrendsSampleCaption(periodRates);
  const sqlOpportunityGrid = computeSegmentationGrid(leads, "sqlToOpportunity");
  const mqlSqlGrid = computeSegmentationGrid(leads, "mqlToSql");
  renderSegmentationTable(sqlOpportunityGrid);
  renderSegmentationTable(mqlSqlGrid, "mql-sql-segmentation-table");
  logSegmentationHeatmapValidation(sqlOpportunityGrid, mqlSqlGrid);
  renderChannelPerformance(leads, spendData);
  renderRepScorecard(leads);
  renderOpportunityAging(leads);
  renderInsights(InsightEngine.generateInsights(leads));
  logLostReasonTrendValidation(leads);
  logForecastAccuracyValidation(leads, forecastData);

  logOverviewForecastValidation(leads, forecastData);
  logWoWTrendValidation(leads);
  renderKpiTiles(kpis);
  logMedianDealCycleValidation(kpis);
  renderSalesVelocityTile(salesVelocity);
  logSalesVelocityValidation(salesVelocity);
  renderFunnelChart(funnelCounts);
  renderForecastMomentumPanel(leads, forecastData);
  logLeadVelocityRateValidation(leads);
  logPipelineCoverageValidation(leads, forecastData);
  window.addEventListener("resize", () => renderForecastMomentumPanel(leads, forecastData));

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
