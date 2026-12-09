const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const Module = require("node:module");
const ts = require("typescript");
const React = require("react");
const { act } = React;
const { JSDOM } = require("jsdom");

function compile(name, dependencies) {
  const filename = path.join(__dirname, name);
  const loaded = new Module(filename, module);
  loaded.filename = filename;
  loaded.require = id => Object.hasOwn(dependencies, id) ? dependencies[id] : require(id);
  loaded._compile(ts.transpileModule(fs.readFileSync(filename, "utf8"), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.React, esModuleInterop: true },
  }).outputText, filename);
  return loaded.exports;
}

test("saving, selecting and deleting watchpoints persists and failed writes retain them", async () => {
  const dom = new JSDOM("<div id='root'></div>");
  global.window = dom.window;
  global.document = dom.window.document;
  global.navigator = dom.window.navigator;
  global.IS_REACT_ACT_ENVIRONMENT = true;
  const { createRoot } = require("react-dom/client");
  const evidence = require("../deepDiveEvidence.ts");
  const watchpoints = compile("../watchpoints.ts", { "./deepDiveEvidence": evidence });
  let stored;
  let fail = false;
  const sdk = {
    useUserAppState: () => ({
      ...(stored === undefined ? { isSuccess: false, isError: true, errorDetails: { code: 404 } }
        : { isSuccess: true, isError: false, data: { value: stored } }),
      refetch: async () => {
        if (stored === undefined) { const error = new Error("Not found"); error.body = { error: { code: 404 } }; throw error; }
        return { value: stored };
      },
    }),
    useSetUserAppState: () => ({ execute: async ({ body }) => { if (fail) throw new Error("Permission denied"); stored = body.value; } }),
  };
  const context = compile("WatchpointContext.tsx", {
    "@dynatrace-sdk/react-hooks": sdk, "./DeepDiveData": { fetchDeepDiveSeriesRange: () => { throw new Error("No completed windows expected"); } },
    "../watchpoints": watchpoints,
  });

  const views = compile("WatchpointViews.tsx", { "./WatchpointContext": context });
  const save = compile("SaveWatchpointButton.tsx", { "./WatchpointContext": context, "../watchpoints": watchpoints });
  const primary = [], indicator = [];
  for (let window = 0; window < 360; window++) {
    const position = window % 8;
    primary.push(0, position < 3 || position === 4 ? 10 : 0);
    indicator.push(position < 4 ? 10 : 0, 0);
  }
  const series = [{ label: "INP", values: primary, scope: "Persona-wide" }, { label: "TTFB", values: indicator, scope: "Persona-wide" }];
  const metrics = [{ label: "INP", metricKey: "inp", aggregation: "avg" }, { label: "TTFB", metricKey: "ttfb", aggregation: "avg" }];
  const watchpoint = evidence.validateWatchpoint(series, 0, 0.75, 1);
  const tree = () => React.createElement(context.WatchpointProvider, { persona: "digital", refreshSeed: 0 },
    React.createElement(save.SaveWatchpointButton, { metrics, series, primaryIndex: 0, watchpoint, threshold: 0.75, lookback: 1, bucketMs: 60000, validationEndMs: Date.now() }),
    React.createElement(views.WatchpointsOverview),
    React.createElement(views.ManageWatchpoints));
  const root = createRoot(document.getElementById("root"));
  const button = text => [...document.querySelectorAll("button")].find(element => element.textContent.includes(text));
  try {
    await act(async () => root.render(tree()));
    assert.match(document.body.textContent, /No saved watchpoints/);
    await act(async () => button("Save watchpoint").click());
    await act(async () => button("Save watchpoint").click());
    assert.equal(JSON.parse(stored).length, 2);
    assert.match(document.body.textContent, /Insufficient new data/);
    let checkboxes = document.querySelectorAll('input[type="checkbox"]');
    await act(async () => checkboxes[0].click());
    fail = true;
    await act(async () => button("Delete selected").click());
    assert.match(document.body.textContent, /Watchpoints were not deleted: Permission denied/);
    assert.equal(JSON.parse(stored).length, 2);
    fail = false;
    const external = { ...JSON.parse(stored)[1], id: "created-in-another-tab" };
    stored = JSON.stringify([...JSON.parse(stored), external]);
    await act(async () => button("Delete selected").click());
    assert.equal(JSON.parse(stored).length, 2);
    assert.ok(JSON.parse(stored).some(item => item.id === "created-in-another-tab"));
    assert.equal(document.querySelectorAll('input[type="checkbox"]').length, 2);
    await act(async () => root.render(React.createElement(context.WatchpointProvider, { persona: "digital", refreshSeed: 0, key: "reopen" }, React.createElement(views.ManageWatchpoints))));
    checkboxes = document.querySelectorAll('input[type="checkbox"]');
    assert.equal(checkboxes.length, 2);
    assert.match(document.body.textContent, /TTFB → INP/);
  } finally {
    await act(async () => root.unmount());
    dom.window.close();
    delete global.window;
    delete global.document;
    delete global.navigator;
    delete global.IS_REACT_ACT_ENVIRONMENT;
  }
});

test("saved watchpoint evaluates its scoped post-save histories when the app opens", async () => {
  const dom = new JSDOM("<div id='root'></div>");
  global.window = dom.window;
  global.document = dom.window.document;
  global.navigator = dom.window.navigator;
  global.IS_REACT_ACT_ENVIRONMENT = true;
  const { createRoot } = require("react-dom/client");
  const evidence = require("../deepDiveEvidence.ts");
  const watchpoints = compile("../watchpoints.ts", { "./deepDiveEvidence": evidence });
  const primary = [], indicator = [];
  for (let window = 0; window < 360; window++) {
    const position = window % 8;
    primary.push(0, position < 3 || position === 4 ? 10 : 0);
    indicator.push(position < 4 ? 10 : 0, 0);
  }
  const series = [{ label: "INP", values: primary, scope: "Entity: Checkout" }, { label: "TTFB", values: indicator, scope: "Persona-wide" }];
  const metrics = [{ label: "INP", metricKey: "inp", aggregation: "avg" }, { label: "TTFB", metricKey: "ttfb", aggregation: "avg" }];
  const end = Math.floor(Date.now() / 60000) * 60000;
  const start = end - 720 * 60000;
  const realNow = Date.now;
  Date.now = () => end + 1000;
  const target = { label: "Checkout", entityId: "SERVICE-1", entityField: "dt.entity.service" };
  const saved = watchpoints.createSavedWatchpoint("digital", metrics, series, 0, evidence.validateWatchpoint(series, 0, 0.75, 1),
    target, 0.75, 1, 60000, start - 60000, start);
  const calls = [];
  const sdk = {
    useUserAppState: () => ({ isSuccess: true, isError: false, data: { value: JSON.stringify([saved]) } }),
    useSetUserAppState: () => ({ execute: async () => {} }),
  };
  const context = compile("WatchpointContext.tsx", {
    "@dynatrace-sdk/react-hooks": sdk, "../watchpoints": watchpoints,
    "./DeepDiveData": { fetchDeepDiveSeriesRange: async (actualMetrics, actualTarget, from, to, interval) => {
      calls.push({ actualMetrics, actualTarget, from, to, interval });
      return { series, errors: [], startMs: from };
    } },
  });
  const views = compile("WatchpointViews.tsx", { "./WatchpointContext": context });
  const root = createRoot(document.getElementById("root"));
  try {
    await act(async () => root.render(React.createElement(context.WatchpointProvider, { persona: "digital", refreshSeed: 0 }, React.createElement(views.WatchpointsOverview))));
    assert.equal(calls.length, 1);
    assert.deepEqual(calls[0].actualTarget, target);
    assert.equal(calls[0].from, saved.evaluationStartMs);
    assert.ok(calls[0].from >= saved.savedAtMs && calls[0].from >= saved.validationEndMs);
    assert.equal(calls[0].interval, 60000);
    assert.match(document.body.textContent, /Holding.*75\.0% precision.*75\.0% recall.*1\.50×/s);
  } finally {
    await act(async () => root.unmount());
    Date.now = realNow;
    dom.window.close();
    delete global.window;
    delete global.document;
    delete global.navigator;
    delete global.IS_REACT_ACT_ENVIRONMENT;
  }
});
