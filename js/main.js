const FUNNEL_STAGES = [
  { key: "Lead", reached: () => true },
  { key: "MQL", reached: (lead) => Boolean(lead.mql_date) },
  { key: "SQL", reached: (lead) => Boolean(lead.sql_date) },
  { key: "Opportunity", reached: (lead) => Boolean(lead.opportunity_date) },
  { key: "Proposal", reached: (lead) => Boolean(lead.proposal_date) },
  { key: "Closed Won", reached: (lead) => lead.current_stage === "Closed Won" },
];

const MS_PER_DAY = 1000 * 60 * 60 * 24;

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

function setupTabSwitching() {
  const tabButtons = document.querySelectorAll(".tab-button");
  const tabSections = document.querySelectorAll(".tab-section");

  tabButtons.forEach((button) => {
    button.addEventListener("click", () => {
      const targetId = button.dataset.tab;

      tabButtons.forEach((btn) => btn.classList.toggle("active", btn === button));
      tabSections.forEach((section) => {
        section.classList.toggle("active", section.id === targetId);
      });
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
  setupTabSwitching();

  const leads = await loadData();
  const funnelCounts = computeFunnelCounts(leads);
  const kpis = computeOverviewKpis(leads);

  renderKpiTiles(kpis);
  renderFunnelChart(funnelCounts);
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
