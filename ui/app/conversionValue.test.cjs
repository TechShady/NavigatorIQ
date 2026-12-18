const { test } = require("node:test");
const assert = require("node:assert/strict");
const { estimateCohortLostRevenue, estimateObservedConversionValue, formatConversionValueEstimate, formatObservedConversionValue } = require("./conversionValue.ts");

test("observed conversion value uses configured per-metric AOV and currency", () => {
  const metric = { averageOrderValue: 25.5, averageOrderValueCurrency: "usd" };
  const estimate = estimateObservedConversionValue(8, metric);
  assert.deepEqual(estimate, { amount: 204, currency: "USD" });
  assert.match(formatObservedConversionValue(estimate), /204\.00 USD/);
});

test("observed conversion value remains unavailable until AOV and a currency code are configured", () => {
  for (const metric of [
    {},
    { averageOrderValue: 25, averageOrderValueCurrency: "" },
    { averageOrderValue: 0, averageOrderValueCurrency: "USD" },
    { averageOrderValue: 25, averageOrderValueCurrency: "US" },
  ]) assert.equal(estimateObservedConversionValue(4, metric), undefined);
  assert.equal(estimateObservedConversionValue(-1, { averageOrderValue: 25, averageOrderValueCurrency: "USD" }), undefined);
});

test("cohort lost revenue is based only on measured conversion-rate difference", () => {
  const metric = { averageOrderValue: 125, averageOrderValueCurrency: "usd" };
  const estimate = estimateCohortLostRevenue(100, 40, 100, 50, metric);
  assert.ok(Math.abs(estimate.lostConversions - 10) < 1e-10);
  assert.ok(Math.abs(estimate.value.amount - 1250) < 1e-8);
  assert.equal(estimate.value.currency, "USD");
  assert.match(formatConversionValueEstimate(estimate.value), /1,?250\.00 USD/);
  assert.equal(estimateCohortLostRevenue(100, 50, 100, 50, metric), undefined);
  assert.equal(estimateCohortLostRevenue(0, 0, 100, 50, metric), undefined);
  assert.equal(estimateCohortLostRevenue(100, 40, 0, 0, metric), undefined);
  assert.equal(estimateCohortLostRevenue(100, 40, 100, 50, {}), undefined);
});
