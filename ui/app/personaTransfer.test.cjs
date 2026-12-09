const { test } = require("node:test");
const assert = require("node:assert/strict");
const { parsePersonaExport } = require("./personaTransfer.ts");

const valid = {
  format: "navigatoriq-persona",
  version: 1,
  persona: { id: "developer", label: "Developer", icon: "D", description: "Apps", tabSummary: "Services", basePersonaId: "developer" },
  settings: {
    appLinks: [{ label: "Services", appPath: "/services", docsUrl: "", enabled: true }],
    thresholds: { errorRateRedPct: 5 },
    heatMetrics: [{ label: "Errors", metricKey: "dt.service.request.failure_count", aggregation: "sum", dimensionConfig: { dimensions: "dt.entity.service" } }],
  },
};

test("persona export retains the built-in behavior and configuration", () => {
  assert.deepEqual(parsePersonaExport(JSON.stringify(valid), ["developer"]), valid);
});

test("metric chart dimension fields and labels survive persona import", () => {
  const metric = { ...valid.settings.heatMetrics[0], drilldownDimensionFirstField: "region", drilldownDimensionSecondField: "status",
    drilldownDimensionFirstLabel: "Region", drilldownDimensionSecondLabel: "Status" };
  const data = { ...valid, settings: { ...valid.settings, heatMetrics: [metric] } };
  assert.deepEqual(parsePersonaExport(JSON.stringify(data), ["developer"]).settings.heatMetrics[0], metric);
  data.settings.heatMetrics[0].drilldownDimensionFirstField = 42;
  assert.throws(() => parsePersonaExport(JSON.stringify(data), ["developer"]), /invalid/);
});

test("persona imports reject unsupported formats, unknown base personas and invalid settings", () => {
  for (const invalid of [
    { ...valid, version: 2 },
    { ...valid, persona: { ...valid.persona, basePersonaId: "unknown" } },
    { ...valid, settings: { ...valid.settings, appLinks: null } },
    { ...valid, settings: { ...valid.settings, heatMetrics: [{ ...valid.settings.heatMetrics[0], aggregation: ["sum"] }] } },
    { ...valid, settings: { ...valid.settings, heatMetrics: [{ ...valid.settings.heatMetrics[0], dimensionConfig: { dimensions: 1 } }] } },
  ]) assert.throws(() => parsePersonaExport(JSON.stringify(invalid), ["developer"]));
  assert.throws(() => parsePersonaExport("{", ["developer"]));
});
