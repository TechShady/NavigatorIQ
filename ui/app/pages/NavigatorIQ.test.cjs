const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const Module = require("node:module");
const ts = require("typescript");
const React = require("react");
const { act } = React;
const { JSDOM } = require("jsdom");

test("application selection is personal, persistent, and uses each persona's app type", async () => {
  const dom = new JSDOM("<div id='root'></div>");
  global.window = dom.window;
  global.document = dom.window.document;
  global.navigator = dom.window.navigator;
  global.IS_REACT_ACT_ENVIRONMENT = true;
  const { createRoot } = require("react-dom/client");
  const constants = require("../constants.ts");
  const clone = id => ({ id, label: id, icon: "x", description: "", tabSummary: "", basePersonaId: "digital" });
  let shared = { personas: {}, global: {}, customPersonas: [clone("clone-a"), clone("clone-b")] };
  let user = { personas: {}, global: {} };
  let rejectSave = false;
  let delaySave = false;
  let finishSave;
  let sharedWrites = 0;
  let sharedSaved;
  let appQuery = "";
  let mobileAppQuery = "";
  let assessmentProps;
  let watchpointsApp;
  let historyMetrics;
  let failHistory = false;
  let settingsLoading = false;
  let segmentSelection = [];
  let querySegments;
  let pickerProps;
  let timeframeProps;
  let appResult = { isLoading: false, isSuccess: true, isError: false, data: { records: [{ "frontend.name": "One" }, { "frontend.name": "Two" }] } };
  const mobileAppResult = { isLoading: false, isSuccess: true, isError: false, data: { records: [{ "frontend.name": "Mobile One" }, { "frontend.name": "Mobile Two" }] } };
  const hooks = {
    useAppState: () => ({ isLoading: settingsLoading, data: { value: JSON.stringify(shared) } }),
    useUserAppState: ({ key }) => ({ data: { value: key === "iq-user-settings-v1" ? JSON.stringify(user) : "{}" } }),
    useSetAppState: () => ({ execute: async ({ body }) => { sharedWrites++; sharedSaved = JSON.parse(body.value); } }),
    useSetUserAppState: () => ({
      isLoading: false,
      execute: async ({ key, body }) => {
        if (key !== "iq-user-settings-v1") return;
        if (rejectSave) throw new Error("storage failed");
        if (delaySave) await new Promise(resolve => { finishSave = resolve; });
        user = JSON.parse(body.value);
      },
    }),
    useDql: ({ query }) => {
      if (query.includes("summarize events=count(), by:{frontend.name}")) {
        appQuery = query;
        return appResult;
      }
      if (query.includes("summarize sessions=count(), by:{frontend.name}")) {
        mobileAppQuery = query;
        return mobileAppResult;
      }
      return {
        isLoading: false, isSuccess: true, isError: false,
        data: { records: [] },
      };
    },
  };
  const Provider = ({ children }) => React.createElement(React.Fragment, null, children);
  hooks.DqlQueryParamsProvider = ({ children, filterSegments }) => { querySegments = filterSegments; return React.createElement(React.Fragment, null, children); };
  const empty = () => null;
  const settingsFilename = path.join(__dirname, "..", "components", "SettingsPanel.tsx");
  const settingsModule = new Module(settingsFilename, module);
  settingsModule.filename = settingsFilename;
  const settingsDependencies = {
    "@dynatrace-sdk/react-hooks": hooks,
    "./PopupWindow": { PopupWindow: Provider, PopupCloseButton: props => React.createElement("button", props) },
    "../constants": constants,
    "../ftrLinks": require("../ftrLinks.ts"),
    "../personaTransfer": require("../personaTransfer.ts"),
    "../intelligence": { DEFAULT_HEALTH_SCORE_THRESHOLDS: { yellowMin: 61, greenMin: 81 } },
    "./WatchpointViews": { ManageWatchpoints: empty },
  };
  settingsModule.require = id => Object.hasOwn(settingsDependencies, id) ? settingsDependencies[id] : require(id);
  settingsModule._compile(ts.transpileModule(fs.readFileSync(settingsFilename, "utf8"), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.React, esModuleInterop: true },
  }).outputText, settingsFilename);
  const timeframeFilename = path.join(__dirname, "..", "timeframe.ts");
  const timeframeModule = new Module(timeframeFilename, module);
  timeframeModule.filename = timeframeFilename;
  timeframeModule.paths = module.paths;
  timeframeModule._compile(ts.transpileModule(fs.readFileSync(timeframeFilename, "utf8"), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText, timeframeFilename);
  const dependencies = {
    "@dynatrace-sdk/react-hooks": hooks,
    "@dynatrace-sdk/client-query": { queryExecutionClient: {} },
    "@dynatrace/strato-components/filters": { SegmentsProvider: Provider, SegmentSelector: () => React.createElement("span", null, "Segments"), TimeframeSelector: props => { timeframeProps = props; return React.createElement("span", null, "Timeframe selector"); }, useSegments: () => ({ segments: segmentSelection }) },
    "../components/SegmentQueryContext": { SegmentQueryProvider: Provider, useDetailQuery: () => async () => [] },
    "../constants": constants,
    "../timeframe": timeframeModule.exports,
    "../queries": require("../queries.ts"),
    "../intelligence": {
      computeHeat: timelines => timelines[0] ?? [],
      computeAssessment: () => ({ dataAvailable: false, redItems: [], yellowItems: [], greenItems: [], heatScores: [], bucketDetails: [], overallHealth: "green" }),
    },
    "./NavigatorIQ.css": {},
    "../components/PersonaPickerModal": { PersonaPickerModal: props => {
      pickerProps = props;
      return React.createElement("div", null, ["developer", "digital", "mobile", "clone-a", "clone-b"].map(id => React.createElement("button", { key: id, onClick: () => props.onApply(id) }, `Choose ${id}`)));
    } },
    "../components/PersonaHealthProbe": { PersonaHealthProbe: empty },
    "../components/PersonaHealthIndicator": { PersonaHealthIndicator: empty },
    "../components/SettingsPanel": settingsModule.exports,
    "../components/WatchpointContext": { WatchpointProvider: Provider },
    "../components/WatchpointViews": { WatchpointsOverview: ({ appName }) => { watchpointsApp = appName; return null; } },
    "../components/AssessmentPanel": { AssessmentPanel: props => { assessmentProps = props; return null; } },
    "../components/ForecastModal": { ForecastModal: empty },
    "../components/HelpModal": { HelpModal: empty },
    "../components/AutomateModal": { AutomateModal: empty },
    "../components/DeepDiveData": { fetchDeepDiveSeriesRange: async metrics => {
      historyMetrics = metrics;
      return failHistory ? { series: [], errors: ["query failed"] } : { series: metrics.map(metric => ({ label: metric.label, values: [1, 2, 3] })), errors: [] };
    } },
    "../components/EasterEgg": { EasterEgg: empty },
    "../components/DynatraceIntelligence": { DTIntelligenceContext: React.createContext({}), DTIntelligenceButton: empty, useDTIntelligence: () => ({ panel: null }), buildDTPromptNavigatorIQ: () => ({}) },
  };
  const filename = path.join(__dirname, "NavigatorIQ.tsx");
  const loaded = new Module(filename, module);
  loaded.filename = filename;
  loaded.require = id => Object.hasOwn(dependencies, id) ? dependencies[id] : require(id);
  loaded._compile(ts.transpileModule(fs.readFileSync(filename, "utf8"), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.React, esModuleInterop: true },
  }).outputText, filename);
  let root = createRoot(document.getElementById("root"));
  const click = async text => act(async () => [...document.querySelectorAll("button")].find(button => button.textContent.trim() === text).click());
  const openSettings = async () => click("⚙ Settings");
  const openFilter = async id => {
    const trigger = document.getElementById(id);
    if (trigger.getAttribute("aria-expanded") !== "true") await act(async () => trigger.click());
  };
  const selectOption = async (id, label) => {
    await openFilter(id);
    await act(async () => [...document.querySelectorAll('[role="option"]')].find(item => item.textContent === label).click());
  };
  const select = value => selectOption("digital-app-filter", value || "All applications");
  const selectMobile = value => selectOption("mobile-app-filter", value || "All mobile applications");
  const search = async (id, value) => {
    await openFilter(id);
    await act(async () => {
      const element = document.querySelector('[role="combobox"]');
      Object.getOwnPropertyDescriptor(dom.window.HTMLInputElement.prototype, "value").set.call(element, value);
      element.dispatchEvent(new dom.window.Event("input", { bubbles: true }));
    });
  };
  const options = () => [...document.querySelectorAll('[role="option"]')].map(option => option.textContent);
  try {
    await act(async () => root.render(React.createElement(loaded.exports.NavigatorIQ)));
    assert.equal(document.getElementById("digital-app-filter"), null);
    await openSettings();
    assert.equal(document.getElementById("digital-app-filter"), null);
    await click("⚙️ General");
    await act(async () => document.querySelector('[aria-label="Show Impact"]').click());
    await act(async () => document.querySelector('[aria-label="Move Forecast up"]').click());
    const drag = new dom.window.Event("dragstart", { bubbles: true });
    Object.defineProperty(drag, "dataTransfer", { value: { effectAllowed: "" } });
    await act(async () => document.querySelector('[aria-label="Show Impact"]').closest('[draggable="true"]').dispatchEvent(drag));
    await act(async () => document.querySelector('[aria-label="Show Forecast"]').closest('[draggable="true"]').dispatchEvent(new dom.window.Event("drop", { bubbles: true, cancelable: true })));
    await click("Save Changes");
    assert.deepEqual(user.global.ftrPills.hidden, ["impact"]);
    assert.deepEqual(user.global.ftrPills.order.slice(0, 3), ["impact", "forecast", "open"]);
    assert.equal(sharedWrites, 0);
    await act(async () => root.unmount());
    root = createRoot(document.getElementById("root"));
    await act(async () => root.render(React.createElement(loaded.exports.NavigatorIQ)));
    assert.deepEqual(assessmentProps.ftrPills, user.global.ftrPills);
    await openSettings();
    await click("⚙️ General");
    assert.equal(document.querySelector('[aria-label="Show Impact"]').getAttribute("aria-checked"), "false");
    await click("📊 Metrics");
    await click("📊Digital Experience");
    assert.match(document.getElementById("digital-app-filter").textContent, /All applications/);
    assert.match(appQuery, /\| summarize events=count\(\), by:\{frontend\.name\}/);
    assert.equal(document.querySelector('[role="combobox"]'), null);
    await openFilter("digital-app-filter");
    assert.deepEqual(options(), ["All applications", "One", "Two"]);
    await search("digital-app-filter", "tWo");
    assert.deepEqual(options(), ["All applications", "Two"]);
    await select("Two");
    assert.match(document.getElementById("digital-app-filter").textContent, /Two/);
    await search("digital-app-filter", "missing");
    assert.match(document.getElementById("digital-app-filter").textContent, /Two/);
    assert.match(document.body.textContent, /No applications match your search/);
    assert.deepEqual(options(), ["All applications"]);
    await act(async () => document.querySelector('[role="combobox"]').dispatchEvent(new dom.window.KeyboardEvent("keydown", { key: "Enter", bubbles: true })));
    assert.match(document.getElementById("digital-app-filter").textContent, /Two/);
    await act(async () => document.querySelector('[role="combobox"]').dispatchEvent(new dom.window.KeyboardEvent("keydown", { key: "Escape", bubbles: true })));
    assert.equal(document.querySelector('[role="combobox"]'), null);
    assert.equal(document.activeElement, document.getElementById("digital-app-filter"));
    await select("One");
    assert.equal(user.personas.digital, undefined);
    rejectSave = true;
    await click("Save Changes");
    assert.equal(user.personas.digital, undefined);
    assert.match(document.body.textContent, /Could not save settings: storage failed/);
    rejectSave = false;
    delaySave = true;
    await click("Save Changes");
    assert.equal(document.getElementById("digital-app-filter").closest('[aria-busy="true"]').inert, true);
    await act(async () => finishSave());
    delaySave = false;
    assert.equal(user.personas.digital.appName, "One");
    assert.equal(sharedWrites, 0);
    assert.equal(document.getElementById("digital-app-filter"), null);
    await openSettings();
    await click("xclone-a");
    assert.match(document.getElementById("digital-app-filter").textContent, /All applications/);
    await select("Two");
    await search("digital-app-filter", "two");
    await click("xclone-b");
    assert.match(document.getElementById("digital-app-filter").textContent, /All applications/);
    assert.equal(document.querySelector('[role="combobox"]'), null);
    await click("xclone-a");
    assert.match(document.getElementById("digital-app-filter").textContent, /Two/);
    await click("Save Changes");
    assert.equal(user.personas["clone-a"].appName, "Two");
    assert.equal(sharedWrites, 0);
    await act(async () => root.unmount());
    root = createRoot(document.getElementById("root"));
    await act(async () => root.render(React.createElement(loaded.exports.NavigatorIQ)));
    await openSettings();
    await click("📊Digital Experience");
    assert.match(document.getElementById("digital-app-filter").textContent, /One/);
    await select("Two");
    await click("Discard");
    await openSettings();
    await click("📊Digital Experience");
    assert.match(document.getElementById("digital-app-filter").textContent, /One/);
    await click("xclone-a");
    assert.match(document.getElementById("digital-app-filter").textContent, /Two/);
    appResult = { isLoading: false, isSuccess: true, isError: false, data: { records: [] } };
    await act(async () => root.render(React.createElement(loaded.exports.NavigatorIQ)));
    assert.match(document.getElementById("digital-app-filter").textContent, /Two/);
    assert.match(document.body.textContent, /Two \(not in recent results\)/);
    assert.match(document.body.textContent, /No applications found in the last 7 days/);
    await openFilter("digital-app-filter");
    assert.deepEqual(options(), ["All applications", "Two (not in recent results)"]);
    await act(async () => document.body.dispatchEvent(new dom.window.MouseEvent("mousedown", { bubbles: true })));
    assert.equal(document.querySelector('[role="combobox"]'), null);
    appResult = { isLoading: false, isSuccess: false, isError: true, error: new Error("query failed") };
    await act(async () => root.render(React.createElement(loaded.exports.NavigatorIQ)));
    assert.match(document.body.textContent, /Could not load applications: query failed/);
    appResult = { isLoading: true, isSuccess: false, isError: false };
    await act(async () => root.render(React.createElement(loaded.exports.NavigatorIQ)));
    assert.match(document.body.textContent, /Loading applications/);
    const mobilePersonaButton = [...document.querySelectorAll("button")].find(button => button.textContent.includes("Mobile Experience"));
    assert.ok(mobilePersonaButton);
    await act(async () => mobilePersonaButton.click());
    assert.match(document.getElementById("mobile-app-filter").textContent, /All mobile applications/);
    assert.match(mobileAppQuery, /\| filter dt\.rum\.application\.type == "mobile"\n\| expand frontend\.name/);
    await search("mobile-app-filter", "two");
    assert.deepEqual(options(), ["All mobile applications", "Mobile Two"]);
    await act(async () => document.querySelector('[role="combobox"]').dispatchEvent(new dom.window.KeyboardEvent("keydown", { key: "Enter", bubbles: true })));
    assert.match(document.getElementById("mobile-app-filter").textContent, /Mobile Two/);
    await search("mobile-app-filter", "one");
    assert.match(document.getElementById("mobile-app-filter").textContent, /Mobile Two/);
    assert.deepEqual(options(), ["All mobile applications", "Mobile One"]);
    await selectMobile("Mobile One");
    await selectMobile("");
    assert.match(document.getElementById("mobile-app-filter").textContent, /All mobile applications/);
    await act(async () => document.getElementById("mobile-app-filter").dispatchEvent(new dom.window.KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true })));
    assert.equal(document.activeElement, document.querySelector('[role="combobox"]'));
    await act(async () => document.querySelector('[role="combobox"]').dispatchEvent(new dom.window.KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true })));
    await act(async () => document.querySelector('[role="combobox"]').dispatchEvent(new dom.window.KeyboardEvent("keydown", { key: "Enter", bubbles: true })));
    assert.match(document.getElementById("mobile-app-filter").textContent, /Mobile One/);
    await click("Save Changes");
    assert.equal(user.personas.mobile.appName, "Mobile One");
    assert.equal(sharedWrites, 0);
    await click("Choose mobile");
    assert.equal(watchpointsApp, "Mobile One");
    assert.ok(assessmentProps.heatMetrics.every(metric => metric.appScope === "Mobile One" && metric.appScopeType === "mobile"));
    await click("Choose digital");
    assert.equal(watchpointsApp, "One");
    assert.match(document.body.textContent, /Problem and deployment overlays are environment-wide/);
    assert.ok([...document.querySelectorAll("button")].some(button => button.textContent.trim() === "Automate"));
    assert.equal(typeof assessmentProps.onForecast, "function");
    assert.equal(typeof assessmentProps.getHotnessHistory, "function");
    await assessmentProps.getHotnessHistory(7);
    assert.ok(historyMetrics.length > 0);
    assert.ok(historyMetrics.every(metric => metric.appScope === "One"));
    failHistory = true;
    await assert.rejects(assessmentProps.getHotnessHistory(7), /query failed/);
    await click("Choose clone-a");
    assert.equal(watchpointsApp, "Two");
    await openSettings();
    await click("👤 Personas");
    window.confirm = () => true;
    await act(async () => document.querySelector('[aria-label="Delete clone-a"]').click());
    await click("Save Changes");
    assert.ok(!sharedSaved.customPersonas.some(persona => persona.id === "clone-a"));
    assert.equal(assessmentProps.persona, "developer");
    assert.equal(watchpointsApp, "");
    await openSettings();
    await click("👤 Personas");
    await act(async () => document.querySelector('[aria-label="Delete Developer"]').click());
    await click("Save Changes");
    assert.deepEqual(sharedSaved.deletedBuiltInPersonas, ["developer"]);
    assert.equal(assessmentProps.persona, "sre");
    shared = { personas: {}, global: {}, ...sharedSaved };
    await act(async () => root.unmount());
    root = createRoot(document.getElementById("root"));
    await act(async () => root.render(React.createElement(loaded.exports.NavigatorIQ)));
    assert.equal(assessmentProps.persona, "sre");
    await openSettings();
    await click("👤 Personas");
    assert.equal(document.querySelector('[aria-label="Delete Developer"]'), null);
    assert.ok(document.querySelector('[aria-label="Restore Developer"]'));
    await act(async () => root.unmount());
    shared = { personas: {}, global: {}, customPersonas: [clone("clone-b")], deletedBuiltInPersonas: constants.PERSONAS.map(persona => persona.id) };
    user.global.defaultPersona = "developer";
    settingsLoading = true;
    root = createRoot(document.getElementById("root"));
    await act(async () => root.render(React.createElement(loaded.exports.NavigatorIQ)));
    assert.equal(pickerProps.settingsReady, false);
    settingsLoading = false;
    await act(async () => root.render(React.createElement(loaded.exports.NavigatorIQ)));
    assert.equal(pickerProps.settingsReady, true);
    assert.deepEqual(pickerProps.personas.map(persona => persona.id), ["clone-b"]);
    assert.equal(assessmentProps.persona, "digital");
    assert.equal(assessmentProps.personaLabel, "clone-b");
    const now = Date.now();
    const choice = days => ({
      from: { type: "iso8601", value: new Date(now - days * 86400000).toISOString(), absoluteDate: new Date(now - days * 86400000).toISOString() },
      to: { type: "iso8601", value: new Date(now).toISOString(), absoluteDate: new Date(now).toISOString() },
    });
    await act(async () => timeframeProps.onChange(choice(7)));
    assert.equal(document.querySelector('[role="dialog"]'), null);
    const approvedFrom = assessmentProps.from;
    const approvedQuery = appQuery;
    await act(async () => timeframeProps.onChange(choice(8)));
    assert.match(document.querySelector('[role="dialog"]').textContent, /consumption and costs/);
    assert.equal(assessmentProps.from, approvedFrom);
    assert.equal(appQuery, approvedQuery);
    await click("Cancel");
    assert.equal(assessmentProps.from, approvedFrom);
    await act(async () => timeframeProps.onChange(choice(8)));
    await click("Run queries");
    assert.equal(assessmentProps.from, JSON.stringify(choice(8).from.value));
    segmentSelection = [{ id: "selected", variables: [{ name: "environment", values: ["prod"] }] }];
    await act(async () => root.render(React.createElement(loaded.exports.NavigatorIQ)));
    assert.deepEqual(querySegments, segmentSelection);
    assert.equal(assessmentProps.personaLabel, "clone-b");
    assert.equal(timeframeProps.value.from, choice(8).from.value);
    assert.equal([...document.querySelectorAll("button")].find(button => button.textContent.trim() === "Automate").disabled, true);
    assert.match(document.body.textContent, /Watchpoint rules use the current selection/);
    segmentSelection = [];
    await act(async () => root.render(React.createElement(loaded.exports.NavigatorIQ)));
    assert.equal(querySegments, undefined);
    assert.equal([...document.querySelectorAll("button")].find(button => button.textContent.trim() === "Automate").disabled, false);
  } finally {
    await act(async () => root.unmount());
    dom.window.close();
    delete global.window;
    delete global.document;
    delete global.navigator;
    delete global.IS_REACT_ACT_ENVIRONMENT;
  }
});
