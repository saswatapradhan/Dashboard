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

async function loadData() {
  const response = await fetch("data/leads.json");
  if (!response.ok) {
    throw new Error(`Failed to load leads data (${response.status})`);
  }
  return response.json();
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

function computeSegmentationGrid(leads) {
  const grid = {};

  SEGMENT_SOURCES.forEach((source) => {
    grid[source] = {};
    SEGMENT_REGIONS.forEach((region) => {
      const subset = leads.filter(
        (lead) => lead.lead_source === source && lead.region === region
      );
      const n = subset.filter((lead) => lead.sql_date != null).length;
      const converted = subset.filter((lead) => lead.opportunity_date != null).length;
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

function renderSegmentationTable(grid) {
  const table = document.getElementById("segmentation-table");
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

  const openPipelineValue = leads
    .filter(
      (lead) =>
        lead.deal_value != null &&
        lead.current_stage !== "Closed Won" &&
        lead.current_stage !== "Closed Lost"
    )
    .reduce((sum, lead) => sum + Number(lead.deal_value), 0);

  return { totalLeads, winRate, avgDealCycle, openPipelineValue };
}

function formatCurrency(value) {
  return new Intl.NumberFormat("en-US", {
    style: "currency",
    currency: "USD",
    maximumFractionDigits: 0,
  }).format(value);
}

function renderKpiTiles(kpis) {
  document.getElementById("kpi-total-leads").textContent = kpis.totalLeads.toLocaleString("en-US");
  document.getElementById("kpi-win-rate").textContent = `${kpis.winRate.toFixed(1)}%`;
  document.getElementById("kpi-avg-cycle").textContent = kpis.avgDealCycle.toFixed(1);
  document.getElementById("kpi-pipeline").textContent = formatCurrency(kpis.openPipelineValue);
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

function renderFunnelChart(funnelCounts) {
  const canvas = document.getElementById("funnelChart");
  const labels = funnelCounts.map((item) => item.stage);
  const values = funnelCounts.map((item) => item.count);

  new Chart(canvas, {
    type: "bar",
    data: {
      labels,
      datasets: [
        {
          label: "Leads reached",
          data: values,
          backgroundColor: ["#001c64", "#003087", "#0070ba", "#009cde", "#4db8e8", "#1f9d6a"],
          borderRadius: 6,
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
            label: (context) => `${context.parsed.x.toLocaleString("en-US")} leads`,
          },
        },
      },
      scales: {
        x: {
          beginAtZero: true,
          ticks: {
            callback: (value) => Number(value).toLocaleString("en-US"),
          },
          title: { display: true, text: "Leads" },
        },
        y: {
          ticks: { font: { weight: "600" } },
        },
      },
    },
  });
}

async function initDashboard() {
  let periodRates = null;
  let trendsChartRendered = false;

  setupTabSwitching((tabId) => {
    if (tabId !== "trends" || trendsChartRendered || !periodRates) return;
    renderTrendsChart(periodRates);
    trendsChartRendered = true;
  });

  const leads = await loadData();
  const funnelCounts = computeFunnelCounts(leads);
  const kpis = computeOverviewKpis(leads);
  periodRates = bucketByPeriod(leads);
  renderTrendsSampleCaption(periodRates);
  renderSegmentationTable(computeSegmentationGrid(leads));
  renderInsights(InsightEngine.generateInsights(leads));

  renderKpiTiles(kpis);
  renderFunnelChart(funnelCounts);

  if (document.getElementById("trends")?.classList.contains("active") && !trendsChartRendered) {
    renderTrendsChart(periodRates);
    trendsChartRendered = true;
  }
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
