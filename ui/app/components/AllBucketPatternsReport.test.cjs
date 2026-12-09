const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const Module = require("node:module");
const ts = require("typescript");
const React = require("react");
const { renderToStaticMarkup } = require("react-dom/server");
const { JSDOM } = require("jsdom");

const filename = path.join(__dirname, "AllBucketPatternsReport.tsx");
const loaded = new Module(filename, module);
loaded.filename = filename;
loaded.require = id => id === "../deepDiveAnalysis" ? require("../deepDiveAnalysis.ts")
  : id === "../deepDiveEvidence" ? require("../deepDiveEvidence.ts") : require(id);
loaded._compile(ts.transpileModule(fs.readFileSync(filename, "utf8"), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.React, esModuleInterop: true },
}).outputText, filename);

test("all-bucket findings publish scoped history for investigation priorities", async () => {
  const dom = new JSDOM("<div id='root'></div>");
  global.window = dom.window;
  global.document = dom.window.document;
  global.navigator = dom.window.navigator;
  global.IS_REACT_ACT_ENVIRONMENT = true;
  const { createRoot } = require("react-dom/client");
  const root = createRoot(document.getElementById("root"));
  const published = [];
  try {
    await React.act(async () => root.render(React.createElement(loaded.exports.AllBucketPatternsReport, {
      series: [{ label: "Latency", values: [0, 0, 10, 0, 10, 0], scope: "Persona-wide" }],
      errors: [], startMs: 0, endMs: 360000, selectedFromMs: 0, selectedToMs: 360000,
      bucketMs: 60000, riskZ: 0.75, lookback: 1, onInvestigationHistory: history => published.push(history),
    })));
    assert.equal(published.length, 1);
    assert.deepEqual(published[0][0], { label: "Latency", episodes: 2, elevated: 2, valid: 6, total: 6, scope: "Persona-wide" });
  } finally {
    await React.act(async () => root.unmount());
    dom.window.close();
    delete global.window;
    delete global.document;
    delete global.navigator;
    delete global.IS_REACT_ACT_ENVIRONMENT;
  }
});

test("all-bucket report shows overlapping selected buckets, coverage and failed series", () => {
  const html = renderToStaticMarkup(React.createElement(loaded.exports.AllBucketPatternsReport, {
    series: [{ label: "Latency", values: [0, 10, 0, null], scope: "Persona-wide" }],
    errors: ["Errors: query failed"],
    startMs: 0, endMs: 240000, selectedFromMs: 30000, selectedToMs: 150000,
    bucketMs: 60000, riskZ: 1, lookback: 1,
  }));
  assert.match(html, /cover 3 history buckets/);
  assert.match(html, /Coverage: 3\/4 historical buckets/);
  assert.match(html, /Selected timeframe: 1\/3 elevated valid buckets/);
  assert.match(html, /Unavailable series: Errors: query failed/);
  assert.match(html, /Insufficient evidence for a validated leading signal/);
});

test("all-bucket report explicitly handles entirely failed histories", () => {
  const html = renderToStaticMarkup(React.createElement(loaded.exports.AllBucketPatternsReport, {
    series: [], errors: ["Latency: query failed"], startMs: 0, endMs: 240000,
    selectedFromMs: 30000, selectedToMs: 150000, bucketMs: 60000, riskZ: 1, lookback: 1,
  }));
  assert.match(html, /Unavailable series: Latency: query failed/);
  assert.match(html, /No usable non-traffic metric histories are available/);
  assert.match(html, /No simultaneously elevated pairs were found/);
});

test("expanded signal summary compares observed precursors with their baseline", () => {
  const html = renderToStaticMarkup(React.createElement(loaded.exports.AllBucketPatternsReport, {
    series: [
      { label: "Errors", values: [0, 10, 0, 10, 0, 10, 0, 10, 0, 0, 0, 0, 0, 0, 0, 0], scope: "Persona-wide" },
      { label: "Traffic", values: [10, 0, 0, 0, 0, 0, 0, 0, 10, 0, 10, 0, 10, 0, 10, 0], scope: "Persona-wide", isTraffic: true },
    ],
    errors: [], startMs: 0, endMs: 960000, selectedFromMs: 720000, selectedToMs: 960000,
    bucketMs: 60000, riskZ: 1, lookback: 1,
  }));
  const details = new JSDOM(html).window.document.querySelector("details");
  assert.match(details.textContent, /Executive summary/);
  assert.match(details.textContent, /Errors was elevated in 25\.0% of valid historical buckets across 4 episodes/);
  assert.match(details.textContent, /selected timeframe, 0\/4 valid overlapping buckets were elevated/);
  assert.match(details.textContent, /Traffic preceded 1\/4 comparable elevated buckets \(25\.0%\) versus 4\/11 non-elevated buckets \(36\.4%\)/);
  assert.match(details.textContent, /No leading signal met the later-period validation criteria/);
  assert.match(details.textContent, /do not establish cause or guarantee future predictions/);
});

test("signal summary distinguishes missing selected data and unusable history from normal buckets", () => {
  const html = renderToStaticMarkup(React.createElement(loaded.exports.AllBucketPatternsReport, {
    series: [
      { label: "Latency", values: [0, 10, 0, null], scope: "Persona-wide" },
      { label: "Unusable", values: [null, null, null, null], scope: "Persona-wide" },
    ],
    errors: [], startMs: 0, endMs: 240000, selectedFromMs: 180000, selectedToMs: 240000,
    bucketMs: 60000, riskZ: 1, lookback: 1,
  }));
  const details = [...new JSDOM(html).window.document.querySelectorAll("details")];
  assert.match(details[0].textContent, /No valid overlapping buckets are available for the selected timeframe/);
  assert.match(details[1].textContent, /not enough valid history to assess Unusable/);
  assert.match(details[1].textContent, /No preceding elevated signals were found/);
});

test("signal summary reports validated watchpoint precision and recall", () => {
  const primary = [], indicator = [];
  for (let window = 0; window < 360; window++) {
    const position = window % 8;
    primary.push(0, position < 3 || position === 4 ? 10 : 0);
    indicator.push(position < 4 ? 10 : 0, 0);
  }
  const html = renderToStaticMarkup(React.createElement(loaded.exports.AllBucketPatternsReport, {
    series: [
      { label: "Errors", values: primary, scope: "Persona-wide" },
      { label: "Traffic", values: indicator, scope: "Persona-wide", isTraffic: true },
    ],
    errors: [], startMs: 0, endMs: primary.length * 60000, selectedFromMs: 0, selectedToMs: 60000,
    bucketMs: 60000, riskZ: 0.75, lookback: 1,
  }));
  const details = new JSDOM(html).window.document.querySelector("details");
  assert.match(details.textContent, /In later-period validation, Traffic alerts preceded a spike in 45\/60 valid alert windows \(75\.0%\); 45\/60 spike windows had an alert \(75\.0%\)/);
});
