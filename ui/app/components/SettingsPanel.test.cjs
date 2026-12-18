const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const Module = require("node:module");
const ts = require("typescript");
const React = require("react");
const { act } = React;
const { JSDOM } = require("jsdom");

test("cloning preserves persona behavior and keeps personal settings private", async () => {
  const dom = new JSDOM("<div id='root'></div>");
  global.window = dom.window;
  global.document = dom.window.document;
  global.navigator = dom.window.navigator;
  global.IS_REACT_ACT_ENVIRONMENT = true;
  const { createRoot } = require("react-dom/client");
  const constants = require("../constants.ts");
  const dependencies = {
    "@dynatrace-sdk/react-hooks": { useDql: () => ({ isSuccess: true, isError: false, isLoading: false, data: { records: [{ "frontend.name": "Example app" }] } }) },
    "./PopupWindow": {
      PopupWindow: ({ children }) => React.createElement("div", null, children),
      PopupCloseButton: props => React.createElement("button", props),
    },
    "../constants": constants,
    "../ftrLinks": require("../ftrLinks.ts"),
    "../personaTransfer": require("../personaTransfer.ts"),
    "../intelligence": { DEFAULT_HEALTH_SCORE_THRESHOLDS: { yellowMin: 61, greenMin: 81 } },
    "./WatchpointViews": { ManageWatchpoints: () => null },
  };
  const filename = path.join(__dirname, "SettingsPanel.tsx");
  const loaded = new Module(filename, module);
  loaded.filename = filename;
  loaded.require = id => Object.hasOwn(dependencies, id) ? dependencies[id] : require(id);
  loaded._compile(ts.transpileModule(fs.readFileSync(filename, "utf8"), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.React, esModuleInterop: true },
  }).outputText, filename);
  let root = createRoot(document.getElementById("root"));
  const personalMetric = { label: "Private conversion", metricKey: "", aggregation: "avg", type: "dql", dqlQuery: "fetch bizevents" };
  const mobileConversion = { label: "Conversion Rate", metricKey: "", aggregation: "avg", type: "dql", dqlQuery: "fetch user.events, from:${from}, to:${to}\n| filter dt.rum.user_type == \"real_user\"\n| filter isNotNull(dt.rum.session.id)\n| makeTimeseries sessions=countDistinctExact(dt.rum.session.id), converted=countDistinctExact(if(matchesPhrase(view.name, \"/checkout/\") or matchesPhrase(page.name, \"/checkout/\"), dt.rum.session.id)), interval:${interval}\n| fieldsAdd value=iCollectArray(if(sessions[] > 0, toDouble(coalesce(converted[], 0)) * 100.0 / toDouble(sessions[]), else:0.0))" };
  let saved;
  try {
    await act(async () => root.render(React.createElement(loaded.exports.SettingsPanel, {
      settings: {
        personas: {
          developer: { heatMetrics: [personalMetric] },
          digital: { heatMetrics: [personalMetric], appName: "Example app" },
          mobile: { heatMetrics: [mobileConversion], appName: "Example app" },
          dba: { heatMetrics: [constants.DEFAULT_HEAT_METRICS.dba[0], { ...constants.DEFAULT_HEAT_METRICS.dba[1], drilldownHistoryQuery: "custom history" }] },
          custom_astroshop: { heatMetrics: [personalMetric] },
        },
        global: {},
        customPersonas: [{ id: "custom_astroshop", label: "Digital Experience - Astroshop", icon: "x", description: "Astroshop app", tabSummary: "Astroshop", basePersonaId: "digital" }],
        sharedPersonaSettings: { custom_astroshop: { heatMetrics: [personalMetric] } },
      },
      onSave: value => { saved = value; }, onClose: () => {},
    })));
    const buttons = text => [...document.querySelectorAll("button")].filter(button => button.textContent.includes(text));
    const aovInput = document.querySelector('[aria-label="Average order value"]');
    const currencyInput = document.querySelector('[aria-label="Average order value currency code"]');
    assert.ok(aovInput && currencyInput);
    const setInputValue = (input, value) => {
      Object.getOwnPropertyDescriptor(dom.window.HTMLInputElement.prototype, "value").set.call(input, value);
      input.dispatchEvent(new dom.window.Event("input", { bubbles: true }));
      input.dispatchEvent(new dom.window.Event("change", { bubbles: true }));
    };
    await act(async () => {
      setInputValue(aovInput, "125.50");
      setInputValue(currencyInput, "usd");
    });
    assert.equal(aovInput.value, "125.50");
    assert.equal(currencyInput.value, "USD");
    assert.equal(document.querySelector('[aria-label="Application filter field"]'), null);
    await act(async () => buttons("DBA")[0].click());
    const rowQueries = document.querySelectorAll('textarea[placeholder="Return one row per group with displayName and value fields"]');
    assert.ok(rowQueries.length >= 2);
    const setTextareaValue = (textarea, value) => {
      Object.getOwnPropertyDescriptor(dom.window.HTMLTextAreaElement.prototype, "value").set.call(textarea, value);
      textarea.dispatchEvent(new dom.window.Event("input", { bubbles: true }));
      textarea.dispatchEvent(new dom.window.Event("change", { bubbles: true }));
    };
    await act(async () => setTextareaValue(rowQueries[0], "custom row query"));
    await act(async () => setTextareaValue(document.querySelectorAll('textarea[placeholder="Return one row per group with displayName and value fields"]')[1], "another row query"));
    await act(async () => buttons("Save Changes")[0].click());
    assert.equal(saved.personas.dba.heatMetrics[0].drilldownHistoryQuery, undefined);
    assert.equal(saved.personas.dba.heatMetrics[0].drilldownDimensionQuery, undefined);
    assert.equal(saved.personas.dba.heatMetrics[1].drilldownHistoryQuery, "custom history");
    await act(async () => buttons("Digital Experience")[0].click());
    assert.ok(document.querySelector('[aria-label="Application filter field"]'));
    assert.equal(buttons("Clone Persona").length, 0);
    await act(async () => buttons("Personas")[0].click());
    assert.match(document.body.textContent, /Digital Experience - Astroshop/);
    assert.equal(buttons("Remove").length, 0);
    const digitalRow = [...document.querySelectorAll("div")].find(element => element.textContent.includes("Digital Experience (built-in)") && [...element.children].some(child => child.tagName === "BUTTON" && child.textContent === "Clone"));
    await act(async () => [...digitalRow.querySelectorAll("button")].find(button => button.textContent === "Clone").click());
    assert.ok(document.querySelector('[aria-label="Rename Digital Experience (copy)"]'));
    await act(async () => buttons("Save Changes")[0].click());
    assert.ok(saved.customPersonas.some(persona => persona.id === "custom_astroshop"));
    const cloned = saved.customPersonas.find(persona => persona.label === "Digital Experience (copy)");
    assert.equal(cloned.basePersonaId, "digital");
    assert.ok(saved.personas[cloned.id].heatMetrics.some(metric => metric.label === "Private conversion"));
    const configuredMetric = Object.values(saved.personas).flatMap(persona => persona.heatMetrics ?? []).find(metric => metric.averageOrderValue !== undefined);
    assert.ok(configuredMetric);
    assert.equal(configuredMetric.averageOrderValue, 125.5);
    assert.equal(configuredMetric.averageOrderValueCurrency, "USD");
    assert.ok(!saved.sharedPersonaSettings[cloned.id].heatMetrics.some(metric => metric.label === "Private conversion"));
    assert.equal(saved.personas[cloned.id].appName, "Example app");
    assert.equal(saved.sharedPersonaSettings[cloned.id].appName, undefined);
    const mobileRow = [...document.querySelectorAll("div")].find(element => element.textContent.includes("Mobile Experience (built-in)") && [...element.children].some(child => child.tagName === "BUTTON" && child.textContent === "Clone"));
    await act(async () => [...mobileRow.querySelectorAll("button")].find(button => button.textContent === "Clone").click());
    assert.ok(document.querySelector('[aria-label="Rename Mobile Experience (copy)"]'));
    await act(async () => buttons("Metrics")[0].click());
    assert.match(document.querySelector("#mobile-app-filter").textContent, /Example app/);
    assert.equal(document.querySelector('[aria-label="Application filter field"]'), null);
    const mobileAovInput = document.querySelector('[aria-label="Average order value"]');
    const mobileCurrencyInput = document.querySelector('[aria-label="Average order value currency code"]');
    assert.ok(mobileAovInput && mobileCurrencyInput);
    await act(async () => {
      setInputValue(mobileAovInput, "99.99");
      setInputValue(mobileCurrencyInput, "CAD");
    });
    await act(async () => buttons("Save Changes")[0].click());
    const mobileClone = saved.customPersonas.find(persona => persona.label === "Mobile Experience (copy)");
    assert.equal(mobileClone.basePersonaId, "mobile");
    assert.equal(saved.personas[mobileClone.id].appName, "Example app");
    const savedConversion = saved.personas[mobileClone.id].heatMetrics.find(metric => metric.label === "Conversion Rate");
    assert.equal(savedConversion.averageOrderValue, 99.99);
    assert.equal(savedConversion.averageOrderValueCurrency, "CAD");
    await act(async () => buttons("Personas")[0].click());
    window.confirm = () => false;
    await act(async () => document.querySelector('[aria-label="Delete Digital Experience - Astroshop"]').click());
    assert.ok(document.querySelector('[aria-label="Delete Digital Experience - Astroshop"]'));
    window.confirm = () => true;
    await act(async () => document.querySelector('[aria-label="Delete Digital Experience - Astroshop"]').click());
    await act(async () => document.querySelector('[aria-label="Delete Digital Experience"]').click());
    assert.ok(document.querySelector('[aria-label="Restore Digital Experience"]'));
    assert.equal(document.querySelector('[aria-label="Delete Digital Experience"]'), null);
    await act(async () => buttons("Save Changes")[0].click());
    assert.ok(!saved.customPersonas.some(persona => persona.id === "custom_astroshop"));
    assert.equal(saved.personas.custom_astroshop, undefined);
    assert.equal(saved.sharedPersonaSettings.custom_astroshop, undefined);
    assert.deepEqual(saved.deletedBuiltInPersonas, ["digital"]);
    assert.ok(saved.personas.digital);
    await act(async () => document.querySelector('[aria-label="Restore Digital Experience"]').click());
    await act(async () => buttons("Save Changes")[0].click());
    assert.deepEqual(saved.deletedBuiltInPersonas, []);
    await act(async () => root.unmount());
    root = createRoot(document.getElementById("root"));
    await act(async () => root.render(React.createElement(loaded.exports.SettingsPanel, {
      settings: { personas: {}, global: {}, deletedBuiltInPersonas: constants.PERSONAS.slice(1).map(persona => persona.id) },
      onSave: () => {}, onClose: () => {},
    })));
    await act(async () => buttons("Personas")[0].click());
    assert.equal(document.querySelector(`[aria-label="Delete ${constants.PERSONAS[0].label}"]`).disabled, true);
  } finally {
    await act(async () => root.unmount());
    dom.window.close();
    delete global.window;
    delete global.document;
    delete global.navigator;
    delete global.IS_REACT_ACT_ENVIRONMENT;
  }
});
