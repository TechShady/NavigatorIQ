const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const Module = require("node:module");
const ts = require("typescript");
const React = require("react");
const { act } = React;
const { JSDOM } = require("jsdom");

test("assessment rows open the matching heat bucket and disable unavailable intervals", async () => {
  const dom = new JSDOM("<div id='root'></div>");
  global.window = dom.window;
  global.document = dom.window.document;
  global.navigator = dom.window.navigator;
  global.IS_REACT_ACT_ENVIRONMENT = true;
  const { createRoot } = require("react-dom/client");
  let deepDiveProps;
  let conversionProps;
  let dqlProps;
  const dependencies = {
    "./PopupWindow": {
      PopupWindow: ({ children }) => React.createElement("div", null, children),
      PopupCloseButton: props => React.createElement("button", props),
    },
    "@dynatrace-sdk/app-environment": { getEnvironmentUrl: () => "https://example.invalid" },
    "./HotnessAssist": { HotnessAssistButton: () => null },
    "./HotnessForecastPanel": {},
    "./HotnessCalendarPanel": {},
    "./ExploreModal": {
      ConversionExploreModal: props => { conversionProps = props; return React.createElement("div", null, `Conversion breakdown: ${props.metric.label}`); },
      DqlExploreModal: props => { dqlProps = props; return React.createElement("div", null, `DQL breakdown: ${props.metric.label}`); },
    },
    "../queries": require("../queries.ts"),
    "../deepDiveAnalysis": { selectDeepDiveCandidates: () => [] },
    "../problemAssessment": require("../problemAssessment.ts"),
    "../investigateNext": require("../investigateNext.ts"),
    "./WatchpointContext": { useWatchpoints: () => null },
    "./DeepDivePanel": { DeepDivePanel: props => { deepDiveProps = props; return React.createElement("div", null, "Selected Deep Dive"); } },
  };
  const filename = path.join(__dirname, "AssessmentPanel.tsx");
  const loaded = new Module(filename, module);
  loaded.filename = filename;
  loaded.require = id => Object.hasOwn(dependencies, id) ? dependencies[id] : require(id);
  loaded._compile(ts.transpileModule(fs.readFileSync(filename, "utf8"), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.React, esModuleInterop: true },
  }).outputText, filename);
  const root = createRoot(document.getElementById("root"));
  const scores = [1, 2, 3, 0];
  const assessment = {
    dataAvailable: true, redItems: [], yellowItems: [], greenItems: [], overallHealth: "green",
    healthScore: 90, narrative: "", heatScores: scores, bucketLabel: "5-min",
    bucketDetails: scores.map((zScore, bucketIndex) => ({ bucketIndex, zScore, level: "normal", metrics: [] })),
  };
  const props = { assessment, isLoading: false, deploymentBuckets: [false, true, false, false, true], davisProblemCounts: [0, 0, 2, 0, 1] };
  const button = text => [...document.querySelectorAll("button")].find(item => item.textContent.includes(text));
  try {
    await act(async () => root.render(React.createElement(loaded.exports.AssessmentPanel, props)));
    await act(async () => button("Deployment Assessment").click());
    await act(async () => button("Problem Assessment").click());
    const deployment = button("Deployment #1 · Bucket 2");
    const problem = button("Bucket 3 · 2 problems opened");
    assert.match(deployment.textContent, /Before Z=1\.00.*Bucket Z=2\.00.*After Z=3\.00.*Change \+2\.00 Z.*Higher heat.*Open bucket/);
    assert.match(problem.textContent, /Before Z=2\.00.*Bucket Z=3\.00.*After Z=0\.00.*Change -2\.00 Z.*Lower heat/);
    assert.notEqual(deployment.style.background, problem.style.background);
    assert.equal(button("Deployment #2 · Bucket 5").disabled, true);
    assert.equal(button("Bucket 5 · 1 problem opened").disabled, true);

    await act(async () => deployment.click());
    assert.match(document.body.textContent, /Bucket 2 · Why is this hot\?/);
    const graphBar = document.querySelector('[title^="Bucket 1: Z="]');
    await act(async () => graphBar.parentElement.dispatchEvent(new dom.window.MouseEvent("mousedown", { bubbles: true })));
    await act(async () => window.dispatchEvent(new dom.window.MouseEvent("mouseup", { bubbles: true })));
    assert.match(document.body.textContent, /Bucket 1 · Why is this hot\?/);
    const firstBar = document.querySelector('[title^="Bucket 1: Z="]').parentElement.parentElement;
    const secondBar = document.querySelector('[title^="Bucket 2: Z="]').parentElement.parentElement;
    await act(async () => firstBar.dispatchEvent(new dom.window.MouseEvent("mousedown", { bubbles: true })));
    await act(async () => firstBar.dispatchEvent(new dom.window.MouseEvent("mouseout", { bubbles: true, relatedTarget: secondBar })));
    await act(async () => window.dispatchEvent(new dom.window.MouseEvent("mouseup", { bubbles: true })));
    assert.match(document.body.textContent, /Bucket timestamps unavailable; zoom is not available\..*click an individual bucket to investigate.*select a shorter timeframe/);
    assert.equal(button("Zoom in"), undefined);
    await act(async () => problem.click());
    assert.match(document.body.textContent, /Bucket 3 · Why is this hot\?/);
    assert.doesNotMatch(document.body.textContent, /Bucket 2 · Why is this hot\?/);

    await act(async () => root.render(React.createElement(loaded.exports.AssessmentPanel, { ...props, davisProblemCounts: [0, 0, 2] })));
    assert.equal(button("Bucket 3 · 2 problems opened").disabled, true);
    assert.match(button("Bucket 3 · 2 problems opened").textContent, /Comparison unavailable.*Bucket unavailable/);

    const latency = { label: "Latency", metricKey: "dt.service.request.response_time", aggregation: "avg" };
    const rankedAssessment = {
      ...assessment,
      redItems: [{ severity: "red", title: "Latency critical", metricLabel: "Latency", detail: "Latency is high", recommendation: "Review requests" }],
      bucketDetails: scores.map((zScore, bucketIndex) => ({ bucketIndex, zScore, level: "normal", metrics: [{ label: "Latency", value: zScore, displayValue: String(zScore), zScore }] })),
    };
    await act(async () => root.render(React.createElement(loaded.exports.AssessmentPanel, { ...props, assessment: rankedAssessment, heatMetrics: [latency] })));
    assert.match(document.body.textContent, /Investigate next.*Latency critical.*2\/4 displayed buckets.*Review requests/s);
    const timeframe = document.getElementById(button("Timeframe Assessment").getAttribute("aria-controls"));
    assert.ok(timeframe.contains(button("Open bucket 3")));
    assert.equal(timeframe.hidden, true);
    await act(async () => button("Timeframe Assessment").click());
    assert.equal(timeframe.hidden, false);
    await act(async () => button("Open bucket 3").click());
    assert.match(document.body.textContent, /Bucket 3 · Why is this hot/);
    await act(async () => button("Open Deep Dive").click());
    assert.equal(deepDiveProps.candidates[0].metric, latency);
    assert.equal(deepDiveProps.candidates[0].bucketIndex, 2);
    await act(async () => button("Timeframe Assessment").click());
    assert.equal(timeframe.hidden, true);

    const conversion = { label: "Conversion Rate", metricKey: "", aggregation: "avg", displaySuffix: "%", warningThreshold: 50, criticalThreshold: 30 };
    const conversionAssessment = {
      ...assessment,
      bucketDetails: scores.map((zScore, bucketIndex) => ({
        bucketIndex, zScore, level: "normal",
        metrics: [{ label: "Conversion Rate", value: 92.31, displayValue: "92.31%", zScore: 2.8, inverted: true,
          bucketRange: { from: JSON.stringify(new Date(Date.parse("2026-12-11T00:00:00Z") + bucketIndex * 300000).toISOString()), to: JSON.stringify(new Date(Date.parse("2026-12-11T00:00:00Z") + (bucketIndex + 1) * 300000).toISOString()) } }],
      })),
    };
    await act(async () => root.render(React.createElement(loaded.exports.AssessmentPanel, { ...props, assessment: conversionAssessment, heatMetrics: [conversion], bucketMs: 300000 })));
    const value = [...document.querySelectorAll("span")].find(item => item.textContent === "92.31%");
    assert.equal(value.style.color, "rgb(16, 185, 129)");
    assert.equal(document.querySelector('[aria-label="Conversion Rate percentage: 92.31%"]').firstElementChild.style.width, "92.31%");
    assert.match(document.body.textContent, /lower than avg.*within threshold/);
    assert.doesNotMatch(document.body.textContent, /Primary driver: Conversion Rate/);
    for (const [amount, color] of [[40, "rgb(255, 240, 77)"], [25, "rgb(255, 7, 58)"]]) {
      const changed = {
        ...conversionAssessment,
        bucketDetails: conversionAssessment.bucketDetails.map(detail => ({
          ...detail, metrics: detail.metrics.map(metric => ({ ...metric, value: amount, displayValue: `${amount}%` })),
        })),
      };
      await act(async () => root.render(React.createElement(loaded.exports.AssessmentPanel, { ...props, assessment: changed, heatMetrics: [conversion], bucketMs: 300000 })));
      const element = [...document.querySelectorAll("span")].find(item => item.textContent === `${amount}%`);
      assert.equal(element.style.color, color);
    }
    const supported = {
      ...conversion, type: "dql",
      dqlQuery: `fetch bizevents, from:\${from}, to:\${to}
| filter event.type == "cart" or event.type == "purchase"
| makeTimeseries carts=countDistinctExact(if(event.type == "cart", sessionId)), purchases=countDistinctExact(if(event.type == "purchase", sessionId)), interval:\${interval}
| fieldsAdd value=iCollectArray(if(carts[] > 0, toDouble(coalesce(purchases[], 0)) / toDouble(carts[]) * 100.0, else: 0.0))`,
    };
    const unsuffixedConversion = { ...supported, displaySuffix: undefined };
    const fullPercentageAssessment = {
      ...conversionAssessment,
      bucketDetails: conversionAssessment.bucketDetails.map(detail => ({
        ...detail, metrics: detail.metrics.map(metric => ({ ...metric, value: 100, displayValue: "100", inverted: false })),
      })),
    };
    await act(async () => root.render(React.createElement(loaded.exports.AssessmentPanel, { ...props, assessment: fullPercentageAssessment, heatMetrics: [unsuffixedConversion], bucketMs: 300000 })));
    assert.equal(document.querySelector('[aria-label="Conversion Rate percentage: 100"]').firstElementChild.style.width, "100%");
    await act(async () => root.render(React.createElement(loaded.exports.AssessmentPanel, { ...props, assessment: conversionAssessment, heatMetrics: [supported], bucketMs: 300000 })));
    await act(async () => document.querySelector('[aria-label="Follow the Red for Conversion Rate"]').click());
    assert.match(document.body.textContent, /Conversion breakdown: Conversion Rate/);
    supported.dimensionConfig = { dimensions: "geo.country.name, browser.name", label: "by Location" };
    await act(async () => root.render(React.createElement(loaded.exports.AssessmentPanel, { ...props, assessment: conversionAssessment, heatMetrics: [supported], bucketMs: 300000 })));
    await act(async () => document.querySelector('[aria-label="Follow the Red for Conversion Rate"]').click());
    assert.equal(conversionProps.metric.dimensionConfig.dimensions, "geo.country.name, browser.name");
    const rum = {
      ...conversion, type: "dql", appScope: "Astroshop",
      dqlQuery: `fetch user.events, from:\${from}, to:\${to}
| filter frontend.name == "Astroshop"
| filter dt.rum.user_type == "real_user"
| makeTimeseries sessions=countDistinctExact(dt.rum.session.id), converted=countDistinctExact(if(matchesPhrase(view.name, "/cart/checkout/") or matchesPhrase(page.name, "/cart/checkout/"), dt.rum.session.id)), interval:\${interval}
| fieldsAdd value=iCollectArray(if(sessions[] > 0, toDouble(coalesce(converted[], 0)) * 100.0 / toDouble(sessions[]), else: 0.0))`,
    };
    await act(async () => root.render(React.createElement(loaded.exports.AssessmentPanel, {
      ...props, assessment: conversionAssessment, heatMetrics: [rum], bucketMs: 300000,
      from: '"2026-12-11T00:00:00Z"', to: '"2026-12-11T00:20:00Z"',
    })));
    await act(async () => document.querySelector('[aria-label="Follow the Red for Conversion Rate"]').click());
    assert.equal(conversionProps.metric.appScope, "Astroshop");
    assert.equal(conversionProps.bucketFrom, '"2026-12-11T00:10:00.000Z"');
    assert.equal(conversionProps.bucketTo, '"2026-12-11T00:15:00.000Z"');

    const realNow = Date.now;
    try {
      let now = Date.parse("2026-12-11T12:00:00Z");
      Date.now = () => now;
      const relativeProps = { ...props, assessment: conversionAssessment, heatMetrics: [rum], bucketMs: 300000, from: "now()-2h", to: "now()" };
      await act(async () => root.render(React.createElement(loaded.exports.AssessmentPanel, relativeProps)));
      const originalRange = [conversionProps.bucketFrom, conversionProps.bucketTo];
      assert.deepEqual(originalRange, ['"2026-12-11T00:10:00.000Z"', '"2026-12-11T00:15:00.000Z"']);
      now += 30000;
      const refreshedAssessment = { ...conversionAssessment, bucketDetails: conversionAssessment.bucketDetails.map(detail => ({ ...detail })) };
      await act(async () => root.render(React.createElement(loaded.exports.AssessmentPanel, { ...relativeProps, assessment: refreshedAssessment })));
      assert.deepEqual([conversionProps.bucketFrom, conversionProps.bucketTo], originalRange);
      await act(async () => button("Deployment #1 · Bucket 2").click());
      await act(async () => document.querySelector('[aria-label="Follow the Red for Conversion Rate"]').click());
      assert.deepEqual([conversionProps.bucketFrom, conversionProps.bucketTo], ['"2026-12-11T00:05:00.000Z"', '"2026-12-11T00:10:00.000Z"']);
    } finally {
      Date.now = realNow;
    }
    const missingRange = {
      ...conversionAssessment,
      bucketDetails: conversionAssessment.bucketDetails.map(detail => ({
        ...detail, metrics: detail.metrics.map(metric => ({ ...metric, bucketRange: undefined })),
      })),
    };
    await act(async () => root.render(React.createElement(loaded.exports.AssessmentPanel, { ...props, assessment: missingRange, heatMetrics: [rum], bucketMs: 300000 })));
    assert.match(document.body.textContent, /Bucket timestamps unavailable; Follow the Red uses the full timeframe/);
    await act(async () => document.querySelector('[aria-label="Follow the Red for Conversion Rate"]').click());
    assert.equal(conversionProps.bucketFrom, undefined);
    assert.equal(conversionProps.bucketTo, undefined);
    const { resolvePersonaHeatMetrics } = require("../constants.ts");
    for (const [persona, label] of [["dba", "Query Volume"], ["network", "Retransmissions"]]) {
      const metric = resolvePersonaHeatMetrics(persona).find(item => item.label === label);
      const details = {
        ...assessment,
        bucketDetails: scores.map((zScore, bucketIndex) => ({
          bucketIndex, zScore, level: "normal",
          metrics: [{ label, metricKey: metric.metricKey, isTraffic: metric.isTraffic, value: 10, displayValue: "10", zScore: 1 }],
        })),
      };
      await act(async () => root.render(React.createElement(loaded.exports.AssessmentPanel, { ...props, assessment: details, heatMetrics: [metric], bucketMs: 300000 })));
      await act(async () => button("Deployment #1 · Bucket 2").click());
      await act(async () => document.querySelector(`[aria-label="Follow the Red for ${label}"]`).click());
      assert.equal(dqlProps.metric.label, label);
      assert.match(dqlProps.query, /displayName/);
    }
  } finally {
    await act(async () => root.unmount());
    dom.window.close();
    delete global.window;
    delete global.document;
    delete global.navigator;
    delete global.IS_REACT_ACT_ENVIRONMENT;
  }
});
