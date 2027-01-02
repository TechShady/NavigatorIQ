import { PopupWindow, PopupCloseButton } from "./PopupWindow";
import React, { useState } from "react";
import { createPortal } from "react-dom";

interface HelpSection {
  id: string;
  icon: string;
  title: string;
  content: React.ReactNode;
}

const SECTION_STYLE: React.CSSProperties = {
  marginBottom: 28,
};

const H3: React.CSSProperties = {
  fontSize: 13,
  fontWeight: 700,
  color: "#7ab4ff",
  marginBottom: 8,
  marginTop: 0,
};

const P: React.CSSProperties = {
  fontSize: 12.5,
  color: "rgba(255,255,255,0.75)",
  lineHeight: 1.7,
  margin: "0 0 8px",
};

const UL: React.CSSProperties = {
  margin: "0 0 8px",
  paddingLeft: 18,
  fontSize: 12.5,
  color: "rgba(255,255,255,0.75)",
  lineHeight: 1.7,
};

const CODE: React.CSSProperties = {
  background: "rgba(69,137,255,0.12)",
  border: "1px solid rgba(69,137,255,0.2)",
  borderRadius: 3,
  padding: "1px 5px",
  fontSize: 11.5,
  fontFamily: "monospace",
  color: "#a8d1ff",
};

const BADGE = (color: string): React.CSSProperties => ({
  display: "inline-block",
  padding: "2px 8px",
  borderRadius: 4,
  fontSize: 11,
  fontWeight: 700,
  background: `${color}18`,
  border: `1px solid ${color}40`,
  color,
  marginRight: 4,
});

const SECTIONS: HelpSection[] = [
  {
    id: "overview",
    icon: "🧭",
    title: "What is NavigatorIQ Launcher?",
    content: (
      <div style={SECTION_STYLE}>
        <p style={P}>
          NavigatorIQ Launcher is a persona-driven operational intelligence dashboard for Dynatrace. It gives each persona (Developer, DBA, Network Admin, Mobile Experience, etc.) a focused heat-based view of the metrics that matter most to them, with contextual links to investigate in Dynatrace.
        </p>
        <p style={P}>
          The core idea: <strong style={{ color: "#fff" }}>follow the red.</strong> The heat strip and assessment drive you to what's anomalous right now. The <strong style={{ color: "#7ab4ff" }}>NavigatorIQ Launcher Intelligence</strong> narrative then tells you what it found in plain language, word by word, like a response from an AI assistant.
        </p>
        <p style={P}>
          Everything is persona-scoped. Switch personas in the header and the entire view — metrics, heat strip, and assessment — updates instantly. If only one persona remains, launch uses it automatically without showing the persona picker.
        </p>
        <p style={P}>
          <strong style={{ color: "#fff" }}>Activity &amp; Spikes</strong> is expanded by default for investigating unusual intervals. Expand <strong style={{ color: "#fff" }}>Timeframe Assessment</strong> for the narrative and metric status; its critical and warning counts remain visible when collapsed. The sections can be opened or closed independently.
        </p>
        <p style={P}>Drag a popup title bar or marked header to reposition it; buttons and form controls remain clickable. Use the maximize control beside a popup's close button to fill the app viewport, then restore it to return to its previous size and position. Content remains scrollable.</p>
      </div>
    ),
  },
  {
    id: "personas",
    icon: "👤",
    title: "Personas",
    content: (
      <div style={SECTION_STYLE}>
        <p style={P}>
          Each persona has its own heat metrics and assessment thresholds. Switch personas using the chip in the header. The Persona Picker also appears on first load so you can set your default.
        </p>
        <ul style={UL}>
          <li><strong style={{ color: "#fff" }}>Developer</strong> — services, error rate, response time, request volume</li>
          <li><strong style={{ color: "#fff" }}>SRE</strong> — service errors, traffic, latency, CPU and memory saturation</li>
          <li><strong style={{ color: "#fff" }}>Platform Engineer</strong> — host CPU, memory, disk I/O, network, process metrics</li>
          <li><strong style={{ color: "#fff" }}>DBA</strong> — database query volume, avg/P99 latency, slow queries, DB errors</li>
          <li><strong style={{ color: "#fff" }}>Network Admin</strong> — bytes sent/received, packets, retransmissions</li>
          <li><strong style={{ color: "#fff" }}>DevOps / CI/CD</strong> — services, infra, log errors, deployments</li>
          <li><strong style={{ color: "#fff" }}>Digital Experience</strong> — web vitals, action duration, errors, error rate and requests</li>
          <li><strong style={{ color: "#fff" }}>Mobile Experience</strong> — sessions, errors, error rate, crashes, crash rate, and cold start duration</li>
          <li><strong style={{ color: "#fff" }}>K8s</strong> — container CPU/memory, OOMKills, pod scheduling</li>
        </ul>
        <p style={P}>Mobile Experience includes six built-in metrics: <strong style={{ color: "#fff" }}>Sessions</strong>, <strong style={{ color: "#fff" }}>Errors</strong>, <strong style={{ color: "#fff" }}>Crashes</strong>, and <strong style={{ color: "#fff" }}>Crash Rate</strong> use mobile <code style={CODE}>user.sessions</code>; <strong style={{ color: "#fff" }}>Errors per Active Session-Minute</strong> uses frontend metric store data; <strong style={{ color: "#fff" }}>Cold Start</strong> uses the <code style={CODE}>dt.frontend.mobile.app_start.duration</code> metric filtered to cold starts (P75 duration in ms). All six include per-app drill-downs and default row links to Mobile Navigation, which must be installed and accessible. Existing personal overrides remain; use Reset to defaults to restore built-in metrics and links. Set thresholds for your environment.</p>
        <p style={P}>Create, clone, rename, delete, import, or export personas in <strong style={{ color: "#fff" }}>Settings → All Users → Personas</strong>. Changes are shared when saved. Built-in personas can be restored; at least one persona must remain.</p>
        <p style={P}>Digital Experience and Mobile Experience, including their clones, have personal per-persona app filters in Settings → Metrics. Open the dropdown to search up to 1,000 applications seen in the last 7 days. Mobile lists apps with mobile sessions and excludes web apps. All applications is the default. Clone a persona in Settings → Personas, rename and save it, then select it under Metrics and save its app filter.</p>
        <p style={P}>Digital and Mobile <strong>Errors per Active Session-Minute</strong> divide non-crash frontend errors by the sum of estimated active sessions across one-minute samples. This is an exposure-normalized intensity, not a percentage or total volume; low-traffic rates can be volatile. Null buckets and buckets without active sessions display zero, not proof of health. Mobile Crash Rate remains session-based.</p>
        <p style={P}>If the error intensity query returns no records, the assessment reports missing metric data rather than assuming zero. Check metric availability, the timeframe, and application or segment filters. Long ranges use daily one-minute query chunks and may be more expensive.</p>
        <p style={P}>Custom Digital DQL using user.events defaults to the frontend.name application field. Other Digital custom metrics need an application filter field in Settings → Metrics; the optional value override maps the selected application to a different source value, such as a business-event provider. Custom Mobile DQL is restricted to user.events or user.sessions, automatically filters the selected frontend.name, and always enforces dt.rum.application.type == "mobile"; session queries expand frontend.name before filtering. The built-in Mobile Error Rate uses the frontend error-count and active-session metrics instead. Unsupported or unmapped metrics are unavailable rather than shown unfiltered. Conversion metrics in either persona can use Average order value and currency for measured cohort revenue estimates. Forecasts and automated reports use the selected application. Problem and deployment overlays are environment-wide.</p>
        <p style={P}>Follow the Red supports recognized user.events checkout conversion queries automatically, including row-level analysis actions and generated hourly history and country/OS dimensions. Impact compares the selected conversion cohort with the other dimension values. On supported Digital Experience error rows grouped by app or page, it can also compare real-user sessions with an error on that app/page against sessions without one in the same app and timeframe. Configure an optional average order value and currency on a conversion metric to estimate lost revenue only when measured conversion rates show a deficit against the comparison cohort; this is an observed association, not proof of cause or guaranteed recoverable revenue. Conversion dimensions count sessions using events in each group; this is not a sequential funnel, and non-converting sessions are not evidence of abandonment. For supported user-action duration metrics, Impact can compare sessions above and below configured thresholds. For entity rows, Smartscape impact includes incoming and outgoing calls across entity types, runtime placement, and selected workload relationships; other device/storage-only links are excluded. It analyzes up to 3 hops by default, with an option to explore up to 8, and stops at a 500-relationship budget. The diagram ranks entities using relationship type, hop distance, trace coverage, and measured failures; it displays up to 18 entities and 36 links, and reports what was omitted. Lower-priority topology is not a causal impact score. Hop analysis shows traced request coverage and measured service request-failure rates when available; trace sampling and telemetry coverage can affect them.</p>
        <p style={P}>Compatible distinct-session conversion metrics offer Follow the Red. Enter one or more fields present on both event types to group their independent numerator and denominator counts; the result is not a sequential funnel. Other custom metrics require their own drill-down DQL. Impact retries oversized service-call joins in smaller callee groups; if a single service still exceeds the limit, narrow the timeframe.</p>
      </div>
    ),
  },
  {
    id: "timeframes",
    icon: "🕐",
    title: "Timeframes",
    content: (
      <div style={SECTION_STYLE}>
        <p style={P}>Use the timeframe selector in the header to choose a preset or custom range, or step to an adjacent range. Relative ranges are resolved again on refresh. Selecting more than seven days requires confirmation before queries run because longer ranges can increase consumption costs.</p>
        <p style={P}>Heat buckets adjust to the selected or zoomed range, using supported intervals from one minute to 30 days. Dynatrace may align returned buckets beyond the selected endpoints; zoom requires returned bucket timestamps. The assessment compares the selected period with the immediately preceding equal-length period. Data retention and platform query limits still apply.</p>
        <p style={P}>Use the <strong style={{ color: "#fff" }}>segment selector</strong> beside the timeframes to scope persona queries, Follow the Red, Impact, history, simulation, and watchpoint evaluations. Segment variables are included. Data types not included in the segment may return no results; segment access requires permission. Changing the selection closes open investigations and clears zoom. Saved health history is hidden and not recorded, and workflow creation is disabled while a segment is selected. Saved watchpoint rules use the current selection, not the selection at save time. Links to other apps and downloaded skills do not carry the selection; exported reports do not identify it.</p>
      </div>
    ),
  },
  {
    id: "heatstrip",
    icon: "📊",
    title: "Activity Heat Strip",
    content: (
      <div style={SECTION_STYLE}>
        <p style={P}>
          The heat strip aggregates all your heat metrics into a single Z-score per time bucket. Z-score = how many standard deviations above the mean this bucket is. This makes spikes visible even when absolute values differ wildly across metrics.
        </p>
        <div style={{ display: "flex", flexWrap: "wrap", gap: 6, marginBottom: 10 }}>
          {[
            { color: "#4589FF", label: "Normal", desc: "Z < 0.75" },
            { color: "#FFF04D", label: "Elevated", desc: "Z ≥ 0.75" },
            { color: "#FF3D9A", label: "Warm", desc: "Z ≥ 1.5" },
            { color: "#FF073A", label: "Spike", desc: "Z ≥ 2.5" },
          ].map((c) => (
            <div key={c.label} style={{ display: "flex", alignItems: "center", gap: 6, background: `${c.color}10`, border: `1px solid ${c.color}30`, borderRadius: 6, padding: "5px 10px" }}>
              <div style={{ width: 10, height: 10, borderRadius: 2, background: c.color }} />
              <span style={{ fontSize: 12, color: c.color, fontWeight: 700 }}>{c.label}</span>
              <span style={{ fontSize: 11, color: "rgba(255,255,255,0.45)" }}>{c.desc}</span>
            </div>
          ))}
        </div>
        <ul style={UL}>
          <li><span style={{ color: "#10B981" }}>● Green dot</span> in the marker zone above a bar — a deployment event occurred in that interval</li>
          <li><span style={{ color: "#FF073A", fontWeight: 700 }}>Red number</span> in the marker zone — how many Davis Problems <em>opened</em> in that interval. In dense views (Today / 7d), shows as a size-scaled red dot instead of a number to avoid overlap</li>
          <li><strong style={{ color: "#fff" }}>Problem Assessment</strong> — compares heat immediately before and after each problem-opening bucket. Summary counts are buckets, not problems; missing neighboring heat or differing timeline lengths make the comparison unavailable. The comparison assumes the timelines align; equal lengths alone do not guarantee this. Higher heat does not necessarily mean worse health, and the comparison does not establish cause.</li>
          <li><strong style={{ color: "#fff" }}>Deployment Assessment</strong> — compares heat before and after detected deployment buckets. These are associations, not proof that a deployment caused a change or improved health.</li>
          <li><strong style={{ color: "#fff" }}>Click a bar</strong> — opens Bucket Diagnosis for that specific window</li>
          <li><strong style={{ color: "#fff" }}>Click and drag across multiple bars</strong> — selects a range; click <strong style={{ color: "#fff" }}>Zoom in</strong> in the selection popup to reload the app for that window. Use <strong style={{ color: "#fff" }}>✕ Exit zoom</strong> to return to the selected timeframe.</li>
          <li><strong style={{ color: "#fff" }}>🔥 Hotness Assist</strong> — deep-dive analysis panel for the full timeline</li>
          <li><strong style={{ color: "#fff" }}>📅 Calendar</strong> — day × hour heatmap showing when your environment runs hot across an extended window</li>
          <li><strong style={{ color: "#fff" }}>📈 Forecast</strong> — projects metric trends using multiple forecasting models</li>
        </ul>
      </div>
    ),
  },
  {
    id: "narrative",
    icon: "✦",
    title: "NavigatorIQ Launcher Intelligence",
    content: (
      <div style={SECTION_STYLE}>
        <p style={P}>
          Expand <strong style={{ color: "#fff" }}>Timeframe Assessment</strong> below the heat strip for the <strong style={{ color: "#7ab4ff" }}>NavigatorIQ Launcher Intelligence</strong> narrative, a plain-language summary of the current assessment.
        </p>
        <ul style={UL}>
          <li>Opens with a context sentence: how many critical issues were found and over what timeframe</li>
          <li>Each critical item gets its own sentence with the metric value, trend direction, and an inline recommendation</li>
          <li>Yellow (warning) items are grouped together as "Also watching: …"</li>
          <li>If request volume changed by 15% or more, a traffic note is added</li>
          <li>When everything is healthy, the narrative confirms the metric values that validated green status</li>
        </ul>
        <p style={P}>The narrative refreshes whenever you switch timeframes, change personas, or hit the ⟳ refresh button.</p>
      </div>
    ),
  },
  {
    id: "bucket-diag",
    icon: "🔍",
    title: "Bucket Diagnosis",
    content: (
      <div style={SECTION_STYLE}>
        <p style={P}>
          Click any bar in the heat strip to open <strong style={{ color: "#fff" }}>Bucket Diagnosis</strong> — a popup that shows every metric value for that specific time window side by side. The popup is draggable and scrollable.
        </p>
        <ul style={UL}>
          <li>          Each metric row shows the Z-score and raw value. Metrics where higher is better use their configured thresholds for color; healthy values do not contribute heat.</li>
          <li>Click <strong style={{ color: "#fff" }}>Follow the Red ↗</strong> on an eligible metric row to open its drill-down panel</li>
          <li>The <strong style={{ color: "#fff" }}>Why is this hot?</strong> popup identifies a primary driver and, when present, concurrent elevated signals</li>
        </ul>
      </div>
    ),
  },
  {
    id: "explore",
    icon: "↗",
    title: "Follow the Red",
    content: (
      <div style={SECTION_STYLE}>
        <p style={P}>
          Click <strong style={{ color: "#fff" }}>Follow the Red</strong> on an eligible Bucket Diagnosis row to see contributors for that metric. When the heat query returns usable timestamps, the range defaults to <strong style={{ color: "#fff" }}>Bucket</strong> (the selected metric's returned bucket boundaries); choose <strong style={{ color: "#fff" }}>Timeframe</strong> to use the whole selected or zoomed window instead. If timestamps are unavailable, Follow the Red uses the full timeframe and shows a notice. The chosen range scopes the breakdown.
        </p>
        <p style={P}>Built-in Digital and Mobile error-intensity app rows show distinct sessions observed in real-user events in the selected range. These counts are contextual, not the estimated active-session-minute denominator; sessions without an ID or observed events are excluded. Missing telemetry can undercount sessions.</p>
        <p style={P}>Use the <strong style={{ color: "#fff" }}>Skills</strong> pill on a row to preview, copy or download a reusable Agent Skill for GitHub Copilot or Claude Code. Save the downloaded <code style={CODE}>SKILL.md</code> in the named folder under <code style={CODE}>.github/skills</code> or <code style={CODE}>.claude/skills</code>, respectively. The <strong style={{ color: "#fff" }}>Knowledgebase App</strong> link opens this tenant's skills page for manual upload; access to that app is required. The skill includes the selected row and timeframe, requires dtctl and authorized tenant access, and does not run queries itself. Review its contents before sharing.</p>
        <ul style={UL}>
          <li>Supported metrics show entity or configured dimension rows; custom DQL can supply its own breakdown.</li>
          <li>Built-in DBA rows group observed spans by database system and namespace; matching names can combine instances, and missing namespaces appear as Unknown database. Row histories use that same label; identical labels can combine groups. The Dimension and Diagnose segments show observed span counts by operation and service, not query-time averages or percentiles. N+1 uses a repeated-span proxy, not proof of an N+1 pattern. DBA Impact discovers verified services on matching spans and shows the selected calling service's topology, not a database-wide or causal blast radius; spans without service IDs are excluded and only the top 25 callers are offered. Network rows group by Smartscape host and break down by process and host; samples without a host are omitted and missing process IDs appear as Unknown process. Built-in rows pass a validated raw host ID to Impact; labels and custom-query IDs are not trusted as identities. Missing relationships or history can prevent topology, forecasting or simulation. Custom row queries and their configured details are preserved.</li>
          <li>Supported host, service, process, and Kubernetes namespace dimensions use Smartscape identities and names, including saved classic dimension presets. Classic custom-device rows show IDs and cannot use Smartscape topology. Custom DQL is not rewritten; update deprecated entityName() calls in your own queries.</li>
          <li>Available row pills include Forecast, Diagnose, Deep Dive, Baseline, Heatmap, Dimension, Impact, Anomaly, Simulate and Skills. In Settings → General, show, hide and reorder them for your own view across personas; save changes to apply. Available pills depend on the row. When enabled in General settings, Diagnose adds an animated Dynatrace Intelligence response based on the active persona, selected entity, timeframe, metric, and local diagnostic findings. Treat likely causes as hypotheses and validate them against traces, logs, and Problems. Impact includes visual affected-vs-baseline conversion rates, error-associated session comparisons, revenue estimates when AOV is configured, and a prioritized Smartscape blast-radius diagram when a row maps unambiguously to a verified entity. Incoming and outgoing calls across entity types appear together, with arrows showing relationship direction; traversal may include mixed-direction paths. Its first pass covers 3 hops, can expand to 8, and has a 500-relationship analysis budget; the diagram shows up to 18 entities and 36 links with omitted counts. Expand Hop analysis for per-hop summaries, an interactive flow, ranked call paths, time trends, and evidence/coverage caveats. P95 latency is trace-derived and shown only when bucket samples are sufficient. Other device/storage-only relationships are excluded. An app-name filter alone is not entity identity. Topology and trace associations are not proof of causation.</li>
          <li>Diagnose, Baseline, Anomaly, Heatmap, Dimension, Impact and row-level Deep Dive default to 30 days ending at the selected range's end. Set 1–365 analysis days and apply to requery. Diagnose also shows selected-range dimensions when supported; Impact's displayed priority remains based on the selected row. Session history can exclude the latest two hours for ingestion. Forecast keeps its existing controls. Longer windows may scan more data or exceed retention.</li>
          <li>Simulate compares 30, 60 or 90 days of aligned, row-scoped hourly history (30 by default), ending at the latest complete hour independently of the selected timeframe or bucket. An old row therefore simulates the recent environment, not that historical moment. The baseline is the paired-hour average over the chosen history. Metric and traffic histories load concurrently, with a spinner while they run. Frontend and built-in DBA histories use one-day chunks; these can reduce per-query scans but may take longer and cannot guarantee avoiding scan limits. Longer histories can scan more data or exceed retention. A load-based prediction requires at least 24 paired hours and 50% coverage; the message shows the required count. If coverage is low, check retention and telemetry or select a row with more complete data; 60- and 90-day histories can also be shortened. Enter a traffic change directly for scenarios above the slider range. The numbered X axis is hourly traffic and Y is the selected metric, not time. Blue dots are historical hourly pairs, the outlined blue dot is their average, and yellow is the simulated scenario. Axes expand to include the scenario; historical values do not change. PCC, separate metric and traffic coverage, held-out validation, an approximate prediction range and extrapolation warnings explain the evidence. Physically invalid predictions, such as negative duration, are not shown. Recent seven-day and earlier PCCs show correlation changes when each has enough coverage and variation; similar PCCs do not rule out other changes. Service requests, host NIC received bytes, frontend events, mobile session starts and distinct observed DBA trace IDs are supported signals. Host, frontend and DBA signals are proxies; host traffic can include unrelated work, and DBA excludes spans missing trace IDs and can combine databases with the same label. Mobile excludes the latest two hours. Other rows need a custom traffic DQL history query with {"${row}"}, {"${from}"}, {"${to}"} and {"${interval}"}, plus row-scoped metric history. Error rates may use a clearly labeled constant-rate assumption. Estimates are associations, not proof of causation.</li>
          <li>When a scenario metric is unavailable, its card explains the failed check. A load-based model also needs variable history, an absolute PCC of at least 0.30 and lower error than a constant baseline on the last 20% of paired history. Full coverage alone does not ensure a usable relationship. Try a period with more varied traffic or a different row-scoped traffic signal, but neither guarantees a prediction; no scenario dot is drawn without an estimate.</li>
          <li>When a simulation history query specifically reports a scan limit, the app retries that window in smaller hourly-aligned parts. Retries can increase query time and scanned data. If a single hour still exceeds the limit, or the result is otherwise incomplete, simulation reports the error rather than using partial data.</li>
          <li>Use <strong style={{ color: "#fff" }}>Open in Dynatrace</strong> where available to continue investigating. Digital Experience can show geographic and browser dimensions; Mobile Experience supports country and OS breakdowns.</li>
          <li>Built-in Mobile Experience Impact reports sessions with errors and crashes and field coverage. Sessions are counted by start time, can be delayed after ending, and can include other frontends' errors. Mobile app rows and Digital error-intensity app rows require matching events in the analysis window to identify exactly one frontend, plus Smartscape relationships, for blast radius. Events without frontend IDs are flagged and cannot be attributed to that topology; conflicting or absent identities leave topology unavailable. If an identity query exceeds scan limits, narrow the analysis window.</li>
          <li>When enabled in General settings, mobile and custom DQL Diagnose also provide Dynatrace Intelligence guidance when hourly history is available. The AI receives the selected persona, row, timeframe and history summary; segment, trace, deployment and problem evidence is not included. Validate its hypotheses.</li>
          <li>Diagnose PDF includes the current Dynatrace Intelligence section. Wait for analysis to finish before exporting to include its guidance; an in-progress or unavailable analysis is shown as such.</li>
          <li>Use <strong style={{ color: "#fff" }}>PDF</strong> in Simulate or Impact to open a printable report of the current results and charts. For Impact, expand hop analysis first to include it. Allow pop-ups and save as PDF in the print dialog.</li>
        </ul>
      </div>
    ),
  },
  {
    id: "deep-dive",
    icon: "🔎",
    title: "Deep Dive",
    content: (
      <div style={SECTION_STYLE}>
        <p style={P}>Open Deep Dive from Activity Heat or a Follow the Red row. Activity Heat selects up to four distinct elevated episodes, ranked by their peak severity; Follow the Red uses the selected metric, entity, and bucket.</p>
        <p style={P}>The analysis requests a history window scaled to the selected timeframe (1–30 days), ending at the selected timeframe end and using the current bucket interval. Smaller intervals require more processing. Some personas use session or span queries rather than pre-aggregated metrics.</p>
        <p style={P}>On Activity Heat, select <strong style={{ color: "#fff" }}>All-Bucket Patterns</strong> below the spike tabs to analyze persona-wide history, even when no spike qualifies. The report ranks recurring non-traffic signals and pairs across all history buckets, compares preceding signals including traffic with non-spike buckets, and shows coverage, selected-timeframe context, failed series, and later-period validation when supported.</p>
        <p style={P}>Once the analysis is ready, use <strong style={{ color: "#fff" }}>PDF</strong> to open a printable report for the selected spike or All-Bucket Patterns. Allow pop-ups and use the print dialog to save it as a PDF.</p>
        <p style={P}><a href="assets/DeepDiveOverview.docx" download="NavigatorIQ_Deep_Dive_Overview.docx" style={{ color: "#7ab4ff" }}>Download the detailed Deep Dive overview (Word)</a></p>
        <ul style={UL}>
          <li>Risk is a directional Z-score against each series' historical mean and standard deviation. Change the threshold and leading-indicator lookback in General Settings.</li>
          <li>Recurrence includes elevated bucket counts, distinct episodes, duration, and peak severity. Pairs compare coincident elevated buckets; leading indicators look back over the configured number of buckets and show a non-spike baseline.</li>
          <li>The timeline groups buckets only for display and shows per-group coverage. Comparison bars show spike and non-spike rates or pair co-occurrence with their eligible bucket counts; the charts are included in PDF reports.</li>
          <li>Evidence quality, episode exploration, a time-held-out watchpoint evaluation and an executive summary explain the findings and their limitations. Watchpoints are not automatically created alerts or guarantees.</li>
          <li>Save a qualifying held-out watchpoint from Deep Dive or All-Bucket Patterns. The main assessment evaluates new data when the app opens or refreshes, using the saved metric definitions and fixed training baselines. Only the latest 30 days of post-save data are evaluated; incomplete data and query failures are shown explicitly. No scheduled monitoring or alerts are created.</li>
          <li>Manage personal watchpoints for all personas under Settings → Watchpoints. Select those to remove and choose Delete selected; deletion is immediate. The holding/weakening status is a heuristic based on new-data lift and precision, not proof of prediction or cause.</li>
          <li>Investigate next ranks existing critical and warning findings by severity, supported All-Bucket Patterns episode counts when available, displayed elevated-bucket count, and peak score. Historical ranking requires at least 20 valid buckets and 75% coverage. It runs no additional scans or infers impact.</li>
          <li>Expand an episode to inspect matching retained problem intervals and supported count-based exposure. Problem matching uses the latest retained affected-entity IDs, including problems that started before the episode; no match is not proof of a missed detection.</li>
          <li>Topology lists direct relationships observed in the selected bucket only. It does not imply the same relationships existed during every historical episode. Unsupported identities, query failures, and retention limits remain explicit.</li>
          <li>Measured exposure reuses entity-scoped additive count metrics and requests service request/failure counts where supported. Missing counts remain unknown; latency, CPU, and rates are not converted into affected users or money.</li>
          <li>Missing data is excluded and coverage is displayed. Entity-specific and persona-wide signals are explicitly labeled; unsupported entity histories fall back to persona-wide analysis.</li>
          <li>Correlations and pair lift are investigative leads, not proof of cause or guarantees of prediction. Consider sample sizes, missing data and multiple comparisons. User or business impact requires separate measured data.</li>
        </ul>
      </div>
    ),
  },
  {
    id: "hotness-assist",
    icon: "🔥",
    title: "Hotness Assist",
    content: (
      <div style={SECTION_STYLE}>
        <p style={P}>
          Click <strong style={{ color: "#fff" }}>🔥 Hotness Assist</strong> to open a full-timeline analysis panel. The panel is draggable.
        </p>
        <ul style={UL}>
          <li><strong style={{ color: "#fff" }}>KPI Tiles</strong> — hot bucket count, critical spike count, worst and best Z-scores</li>
          <li><strong style={{ color: "#fff" }}>Analysis Summary</strong> — animated summary and possible leading indicators to investigate</li>
          <li><strong style={{ color: "#fff" }}>Hotness Timeline</strong> — sparkline with W1/W2 (worst) and B1/B2 (best) bucket markers labeled directly on the chart</li>
          <li><strong style={{ color: "#fff" }}>Pattern Analysis</strong> — Stable, Transient, Sustained, or Chronic; plus Spike Behavior stats (episode count, longest run, avg recovery)</li>
          <li><strong style={{ color: "#fff" }}>Cross-Metric Correlation</strong> — which metric pairs co-spiked. <em>Co-hot</em> = buckets both elevated; <em>Rate</em> = % of Metric A's hot buckets where B was also hot. Co-occurrence is a lead, not proof of causation.</li>
          <li><strong style={{ color: "#fff" }}>What's Different — W1 vs B1</strong> — side-by-side breakdown of worst vs best bucket, plus Gap Table showing how much each metric improved</li>
          <li><strong style={{ color: "#fff" }}>Common Bad Signals — W1 vs W2</strong> — metrics elevated in <em>both</em> worst windows; persistent signals are your strongest leads</li>
          <li><strong style={{ color: "#fff" }}>Common Good Signals — B1 vs B2</strong> — metrics healthy in <em>both</em> best windows; your true baseline and SLO reference</li>
          <li><strong style={{ color: "#fff" }}>Insights & Recommendations</strong> — observations and prioritized actions derived from metric patterns</li>
          <li><strong style={{ color: "#fff" }}>Advanced Signals</strong> — SLO breach estimate, cascade sequences, traffic efficiency anomalies (shown when detected)</li>
          <li><strong style={{ color: "#fff" }}>Next Steps</strong> — Investigate buttons for every metric exceeding its threshold</li>
          <li><strong style={{ color: "#fff" }}>Active Davis Problems</strong> — open Problems during the timeframe, listed at bottom as contextual reference</li>
        </ul>
        <p style={P}>Assist excludes missing or invalid buckets, all-zero buckets, and the final potentially incomplete bucket from its analysis. Individual zero values remain valid when another metric has data. If no eligible buckets remain, Assist reports no data rather than a healthy baseline.</p>
      </div>
    ),
  },
  {
    id: "watchpoints",
    icon: "🎯",
    title: "Saved Watchpoints",
    content: (
      <div style={SECTION_STYLE}>
        <p style={P}>Save a qualifying held-out watchpoint from Deep Dive or All-Bucket Patterns to compare an indicator with a later primary-metric spike. The training baseline is fixed when saved; the app evaluates new, non-overlapping data when opened or refreshed, covering at most the latest 30 days.</p>
        <ul style={UL}>
          <li>Watchpoints are personal, associated with a persona, and are not Dynatrace alerts or scheduled monitors.</li>
          <li>The status needs sufficient eligible windows, indicator windows, spikes, and matches. Missing data and already-elevated primary windows are excluded; insufficient history or query errors are reported.</li>
          <li>“Holding” and “Weakening” summarize new-data lift and precision against the historical holdout. They are descriptive heuristics, not proof of prediction or cause.</li>
          <li>Manage watchpoints for all personas under <strong style={{ color: "#fff" }}>Settings → Watchpoints</strong>. Select entries and choose Delete selected; deletion is immediate.</li>
          <li>Saving application-filtered watchpoints is not supported.</li>
        </ul>
      </div>
    ),
  },
  {
    id: "calendar",
    icon: "📅",
    title: "Hotness Calendar",
    content: (
      <div style={SECTION_STYLE}>
        <p style={P}>
          Click the <strong style={{ color: "#fff" }}>📅</strong> button beside Hotness Assist to open the <strong style={{ color: "#fff" }}>Hotness Calendar</strong> — a day-of-week × hour-of-day heatmap that shows when your environment typically runs hot.
        </p>
        <p style={P}>
          Each cell represents a day and hour, colored by its average Z-score in the loaded history. The calendar requests seven days of history; patterns are leads to investigate, not proof that a spike is expected or harmless.
        </p>
        <ul style={UL}>
          <li>Hover any cell in either window size to see its day, hour, average Z-score, and level; empty cells show no data.</li>
          <li>Maximize the window to spread the grid across the available width.</li>
          <li>Use Analyze cards to highlight hours or days, click a legend level to filter the grid, or export a printable PDF.</li>
        </ul>
        <p style={P}>The calendar panel is draggable.</p>
      </div>
    ),
  },
  {
    id: "kpi-heatmap",
    icon: "🗓️",
    title: "KPI Heatmap (per metric)",
    content: (
      <div style={SECTION_STYLE}>
        <p style={P}>
          Open <strong style={{ color: "#fff" }}>Heatmap</strong> on an eligible Follow the Red row for a day × hour calendar scoped to that metric and entity or group, rather than the combined hotness score.
        </p>
        <p style={P}>
          This lets you see exactly which hours and days a specific metric (e.g. Error Rate, or CPU Usage) runs worst — independently of whether other metrics are elevated at the same time. Useful for targeted SLO analysis or capacity planning.
        </p>
        <ul style={UL}>
          <li>Values are shown in the metric's native unit (ms, %, count) on hover</li>
          <li>Color scale uses relative Z-scoring within the metric's own history</li>
          <li>Click Analyze cards to highlight the corresponding hours or days, and use the legend to filter heat levels</li>
        </ul>
      </div>
    ),
  },
  {
    id: "forecast",
    icon: "📈",
    title: "Forecast",
    content: (
      <div style={SECTION_STYLE}>
        <p style={P}>
          Click <strong style={{ color: "#fff" }}>📈 Forecast</strong> above the heat strip to project combined hotness, or use the Forecast pill on an eligible Follow the Red row for a metric or group.
        </p>
        <p style={P}>Six forecasting models are available — select the one that fits the metric's behavior:</p>
        <ul style={UL}>
          <li><strong style={{ color: "#fff" }}>Linear</strong> — straight-line extrapolation. Best for steadily trending metrics.</li>
          <li><strong style={{ color: "#fff" }}>Holt-Winters</strong> — double exponential smoothing. Tracks level and trend, adapts to acceleration/deceleration.</li>
          <li><strong style={{ color: "#fff" }}>Triple Exp</strong> — triple exponential smoothing with seasonality. Good for metrics with a repeating daily/weekly pattern.</li>
          <li><strong style={{ color: "#fff" }}>Prophet</strong> — piecewise trend with changepoint detection. Handles sudden shifts in baseline well.</li>
          <li><strong style={{ color: "#fff" }}>ARIMA</strong> — auto-regressive integrated moving average. Good general-purpose model for stationary time series.</li>
          <li><strong style={{ color: "#fff" }}>SARIMA</strong> — seasonal ARIMA. Best when the metric has strong, consistent seasonality.</li>
        </ul>
        <p style={P}>Hotness Forecast also offers <strong style={{ color: "#fff" }}>Seasonal</strong> (the default), based on historical hourly averages. Choose 7, 14, 30, 60 or 90 days to analyze and a 7, 14 or 30 day forecast, then click Apply. Forecasts are estimates, not guarantees.</p>
        <p style={P}>Per-row metric forecasts exclude the first and most recent query-boundary buckets from model fitting because they may be partial. Missing interior buckets are linearly interpolated to preserve time spacing. The optional Bucket offset excludes additional recent buckets; the chart and confidence band use the same adjusted history.</p>
        <p style={P}>The Hotness Forecast <strong style={{ color: "#fff" }}>PDF</strong> button opens a printable report with the chart and applied model settings. Apply pending period changes first; export requires sufficient data and is unavailable while loading or on error.</p>
      </div>
    ),
  },
  {
    id: "settings-personal",
    icon: "⚙️",
    title: "Settings — Personal (per user)",
    content: (
      <div style={SECTION_STYLE}>
        <p style={P}>Personal settings are saved per-user in Dynatrace user state. Each person in the tenant has their own independent configuration. Open Settings from the ⚙️ button in the header.</p>

        <p style={{ ...H3, marginTop: 12 }}>🎯 Assessment Thresholds</p>
        <p style={P}>
          Numeric thresholds that determine Red/Yellow/Green status for assessment items — error rate, response time, CPU usage, etc. Defaults are sensible starting points; adjust to match your environment's SLOs.
        </p>

        <p style={{ ...H3, marginTop: 12 }}>🔥 Hotness Metrics</p>
        <p style={P}>Configure what data drives the heat strip for each persona. Three metric types:</p>
        <ul style={UL}>
          <li>
            <span style={BADGE("#4589FF")}>Single</span>
            A single DT metric key (e.g. <code style={CODE}>dt.host.cpu.usage</code>). Choose aggregation (avg/sum) and display unit.
          </li>
          <li>
            <span style={BADGE("#7C3AED")}>A÷B</span>
            Two metric keys divided to produce a ratio (e.g. failure count ÷ total requests = error rate %). Result shown as a percentage.
          </li>
          <li>
            <span style={BADGE("#FF8C42")}>DQL</span>
            Any custom DQL query. Must return a <code style={CODE}>value</code> column per time bucket. Supports placeholders: <code style={CODE}>{"${from}"}</code>, <code style={CODE}>{"${to}"}</code>, <code style={CODE}>{"${interval}"}</code>.
          </li>
        </ul>
        <p style={P}>
          For each metric: set <strong style={{ color: "#fff" }}>Warning</strong> and <strong style={{ color: "#fff" }}>Critical</strong> thresholds. The colored square toggles the metric between Traffic (blue) and Performance (orange). Traffic metrics provide context but can still contribute to heat.
        </p>
        <p style={P}>Under <strong style={{ color: "#fff" }}>Follow the Red — Dimension Split</strong>, configure dimensions and an optional label. For custom DQL rows, <strong style={{ color: "#fff" }}>Explore App Path</strong> supplies an Open in Dynatrace pill with the active timeframe; it does not preselect the row's dimension. An optional <strong style={{ color: "#fff" }}>FTR Link Template</strong> overrides that link: use an app-relative path with <code style={CODE}>{"${row}"}</code> for the URL-encoded displayed row name. Templates use the current tenant and do not append a timeframe.</p>
        <p style={P}>DQL metrics can also define drill-down, per-row history, and per-row dimension queries. Return the requested fields shown in Settings; the User Guide describes the result shapes and placeholders. For conversion metrics, optional <strong style={{ color: "#fff" }}>Average order value</strong> and currency support a measured cohort revenue estimate; they do not prove causation or recoverable revenue. Higher-is-better metrics should use thresholds that trigger when values fall below the configured levels.</p>
        <p style={P}>On Digital Experience and Mobile Experience (and their clones), an app filter scopes supported queries. Digital users can set the application filter field and, when needed, a value override. Custom Mobile queries are restricted to mobile RUM events/sessions and match the selected frontend.name; the built-in Error Rate metric scopes by mobile application entity ID and frontend.name. Built-in metrics that use the Dynatrace metric store (such as Cold Start, which queries <code style={CODE}>timeseries dt.frontend.mobile.app_start.duration</code>) are also scoped by the selected app when one is chosen; queries from other sources cannot be safely scoped and are marked unavailable.</p>
        <p style={P}>The personal <strong style={{ color: "#fff" }}>Watchpoints</strong> tab manages saved Deep Dive watchpoints. They are evaluated on app open or refresh using new data only; saving one does not create an alert or scheduled monitor.</p>

        <p style={{ ...H3, marginTop: 12 }}>⚙️ General</p>
        <p style={P}>Set your default persona and auto-refresh interval. Set to 0 for manual refresh only; set to 300000 (5 min) for hands-free incident watch.</p>
      </div>
    ),
  },
  {
    id: "settings-shared",
    icon: "👥",
    title: "Settings — All Users (shared)",
    content: (
      <div style={SECTION_STYLE}>
        <p style={P}>Shared settings are visible to everyone in the tenant. Found in the <strong style={{ color: "#fff" }}>All Users</strong> section of the Settings panel.</p>

        <p style={{ ...H3, marginTop: 12 }}>👤 Custom Personas</p>
        <p style={P}>
          Add custom personas visible to all users. Rename, clone, or delete personas; removed built-ins can be restored, and at least one persona must remain. Deleting a custom persona removes its shared definition and your personal settings, but not other users' personal data. Users with a deleted selection or default fall back to an available persona. Export an individual persona as JSON, including your metric configuration, thresholds, and links. Import creates a new shared persona without replacing existing personas; imported configuration is its shared starting point, and subsequent metric changes remain per-user. Click Save Changes to publish changes.
        </p>
      </div>
    ),
  },
  {
    id: "investigation-links",
    icon: "🔗",
    title: "Investigation Links",
    content: (
      <div style={SECTION_STYLE}>
        <p style={P}>
          Investigation links appear alongside the metric or assessment item that prompted them.
        </p>
        <ul style={UL}>
          <li>Select a heat bucket, then use <strong style={{ color: "#fff" }}>Follow the Red</strong> to investigate an eligible metric.</li>
          <li>Use the adjacent app arrow to open a metric's configured Explore app.</li>
          <li>Expand an assessment item for its available app links and recommendations.</li>
        </ul>
      </div>
    ),
  },
  {
    id: "dql-tips",
    icon: "💡",
    title: "DQL Metric Tips",
    content: (
      <div style={SECTION_STYLE}>
        <p style={P}>Custom DQL metrics are the most powerful feature. Some patterns that work well:</p>

        <p style={{ ...H3, marginTop: 12 }}>Database call volume (any DB, any framework)</p>
        <div style={{ background: "rgba(0,0,0,0.3)", border: "1px solid rgba(255,255,255,0.08)", borderRadius: 6, padding: "10px 12px", marginBottom: 10, fontFamily: "monospace", fontSize: 11.5, color: "#a8d1ff", lineHeight: 1.6 }}>
          {"fetch spans, from:${from}, to:${to}"}<br />
          {"| filter isNotNull(db.system)"}<br />
          {"| makeTimeseries value=count(), interval:${interval}"}
        </div>

        <p style={{ ...H3, marginTop: 12 }}>Log error count over time</p>
        <div style={{ background: "rgba(0,0,0,0.3)", border: "1px solid rgba(255,255,255,0.08)", borderRadius: 6, padding: "10px 12px", marginBottom: 10, fontFamily: "monospace", fontSize: 11.5, color: "#a8d1ff", lineHeight: 1.6 }}>
          {'fetch logs, from:${from}, to:${to}'}<br />
          {'| filter status == "ERROR" or status == "FATAL"'}<br />
          {"| makeTimeseries value=count(), interval:${interval}"}
        </div>

        <p style={{ ...H3, marginTop: 12 }}>Session-based RUM conversion rate</p>
        <div style={{ background: "rgba(0,0,0,0.3)", border: "1px solid rgba(255,255,255,0.08)", borderRadius: 6, padding: "10px 12px", marginBottom: 10, fontFamily: "monospace", fontSize: 11.5, color: "#a8d1ff", lineHeight: 1.6 }}>
          {"fetch user.events, from:${from}, to:${to}"}<br />
          {'| filter frontend.name == "Astroshop"'}<br />
          {'| filter dt.rum.user_type == "real_user"'}<br />
          {"| filter characteristics.has_navigation or characteristics.has_view_summary or characteristics.has_page_summary"}<br />
          {"| filter isNotNull(dt.rum.session.id)"}<br />
          {"| makeTimeseries sessions=countDistinctExact(dt.rum.session.id),"}<br />
          {"    converted=countDistinctExact(if(matchesPhrase(view.name, \"/cart/checkout/\") or"}<br />
          {"      matchesPhrase(page.name, \"/cart/checkout/\"), dt.rum.session.id)),"}<br />
          {"    interval:${interval}"}<br />
          {"| fieldsAdd value=iCollectArray(if(sessions[] > 0,"}<br />
          {"    toDouble(coalesce(converted[], 0)) * 100.0 / toDouble(sessions[]), else:0.0))"}
        </div>
        <p style={P}>Replace <code style={CODE}>Astroshop</code> and the checkout path with values from your application. This counts distinct sessions and returns a percentage from 0 to 100; it is not a sequential funnel. When configured as a custom metric, the app must receive this result as a numeric <code style={CODE}>value</code> timeseries. If app results differ from Notebook, check the selected timeframe, application filter, and any conflicting application-value override.</p>

        <p style={{ ...H3, marginTop: 12 }}>Active Davis Problems count</p>
        <div style={{ background: "rgba(0,0,0,0.3)", border: "1px solid rgba(255,255,255,0.08)", borderRadius: 6, padding: "10px 12px", marginBottom: 10, fontFamily: "monospace", fontSize: 11.5, color: "#a8d1ff", lineHeight: 1.6 }}>
          {"fetch dt.davis.problems, from:${from}, to:${to}"}<br />
          {'| filter event.status == "ACTIVE"'}<br />
          {"| summarize value=count()"}
        </div>

        <p style={P}>
          <strong style={{ color: "#fff" }}>Key DQL field names for NavigatorIQ:</strong> Use <code style={CODE}>fetch dt.davis.problems</code> (not <code style={CODE}>fetch events</code>) for Davis problems. Status is <code style={CODE}>event.status == "ACTIVE"</code>. Problem name is <code style={CODE}>event.name</code>. Log errors use <code style={CODE}>status == "ERROR"</code> (not <code style={CODE}>log.level</code>).
        </p>
        <p style={P}>
          Use <code style={CODE}>{"${from}"}</code>, <code style={CODE}>{"${to}"}</code>, and <code style={CODE}>{"${interval}"}</code> in supported query fields so NavigatorIQ can substitute the active window and interval.
        </p>
      </div>
    ),
  },
  {
    id: "tips",
    icon: "⚡",
    title: "Pro Tips",
    content: (
      <div style={SECTION_STYLE}>
        <ul style={UL}>
          <li>Use a short timeframe to pinpoint when an incident started; bucket size adjusts automatically.</li>
          <li><strong style={{ color: "#fff" }}>Red numbers / dots</strong> above bars mark Davis Problems that <em>opened</em> in that interval — use them as investigation leads, not proof of causality</li>
          <li><strong style={{ color: "#fff" }}>Green dots</strong> mark deployment events — a red bar right after a green dot is worth investigating immediately</li>
          <li>Click a bar to see its metric values, or drag across several bars and click <strong style={{ color: "#fff" }}>Zoom in</strong> to investigate the selected range</li>
          <li>The <strong style={{ color: "#fff" }}>Cross-Metric Correlation</strong> table in Hotness Assist tells you which metrics move together — a Rate near 100% means one metric almost always spikes with the other</li>
          <li>Open the <strong style={{ color: "#fff" }}>Hotness Calendar</strong> to compare a spike with recent day-and-hour patterns</li>
          <li>Drag Hotness Assist and Forecast panels to reposition them, or maximize popups for more space</li>
          <li>The <strong style={{ color: "#fff" }}>⟳ refresh button</strong> re-runs all queries without changing the timeframe</li>
          <li>Auto-refresh (Settings → General → 300000 ms) is ideal for incident watch rooms — the heat strip stays live without manual intervention</li>
          <li>Per-user settings mean teammates can have completely different metric configs and thresholds without affecting each other</li>
          <li>Custom personas from Settings → All Users appear for everyone in the tenant — useful for specialized teams or cross-functional squads</li>
          <li>The <strong style={{ color: "#fff" }}>NavigatorIQ Launcher Intelligence</strong> narrative is the fastest way to brief someone mid-incident — it reads like a summary from an analyst, not a raw metric dump</li>
          <li>The <strong style={{ color: "#fff" }}>Automate</strong> button (grid icon) generates a Dynatrace Workflow JSON for a weekly email report — enter an email, download the JSON, upload it to Workflows, and get a Monday 8 AM briefing automatically</li>
          <li><strong style={{ color: "#fff" }}>Drag-to-zoom</strong> can reload a selected range at a finer bucket size (down to 1 minute for short windows) after you click Zoom in.</li>
        </ul>
      </div>
    ),
  },
];

export function HelpModal({ onClose }: { onClose: () => void }) {
  const [activeSection, setActiveSection] = useState("overview");
  const section = SECTIONS.find((s) => s.id === activeSection) ?? SECTIONS[0];

  return createPortal(
    <div style={{ position: "fixed", inset: 0, zIndex: 99998, background: "rgba(0,0,0,0.75)", backdropFilter: "blur(6px)", display: "flex", alignItems: "center", justifyContent: "center", padding: 24 }}>
      <PopupWindow style={{ background: "#0f1422", border: "1px solid rgba(69,137,255,0.25)", borderRadius: 14, width: "100%", maxWidth: 900, maxHeight: "90vh", display: "flex", flexDirection: "column", boxShadow: "0 24px 80px rgba(0,0,0,0.85)", overflow: "hidden" }}>
        {/* Header */}
        <div data-popup-drag-handle style={{ padding: "18px 28px", borderBottom: "1px solid rgba(255,255,255,0.08)", display: "flex", alignItems: "center", justifyContent: "space-between", flexShrink: 0 }}>
          <div>
            <h2 style={{ margin: 0, fontSize: 18, fontWeight: 700, color: "#fff" }}>🧭 NavigatorIQ Launcher — Help Guide</h2>
            <p style={{ margin: "4px 0 0", fontSize: 12, color: "rgba(255,255,255,0.4)" }}>Everything you need to get the most out of NavigatorIQ Launcher</p>
          </div>
          <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
            <a
              href="https://github.com/TechShady/NavigatorIQ/raw/master/USER_GUIDE.docx"
              target="_blank"
              rel="noreferrer"
              title="Download User Guide as Word document"
              style={{ background: "rgba(69,137,255,0.12)", border: "1px solid rgba(69,137,255,0.3)", borderRadius: 8, color: "#7ab4ff", fontSize: 13, padding: "8px 14px", cursor: "pointer", textDecoration: "none", fontWeight: 600 }}
            >
              📄 User Guide
            </a>
            <PopupCloseButton onClick={onClose} style={{ background: "rgba(128,128,128,0.15)", border: "1px solid rgba(128,128,128,0.25)", borderRadius: 8, color: "rgba(255,255,255,0.7)", fontSize: 13, padding: "8px 16px", cursor: "pointer" }}>
              Close
            </PopupCloseButton>
          </div>
        </div>

        {/* Body */}
        <div className="iq-help-layout" style={{ flex: 1, overflow: "hidden", display: "flex" }}>
          {/* Nav */}
          <div className="iq-help-nav" style={{ width: 210, borderRight: "1px solid rgba(255,255,255,0.06)", padding: "12px 8px", display: "flex", flexDirection: "column", gap: 2, flexShrink: 0, overflowY: "auto" }}>
            {SECTIONS.map((s) => (
              <button
                key={s.id}
                onClick={() => setActiveSection(s.id)}
                style={{
                  display: "flex", alignItems: "center", gap: 8,
                  padding: "7px 10px", borderRadius: 6, border: "none",
                  background: activeSection === s.id ? "rgba(69,137,255,0.15)" : "transparent",
                  color: activeSection === s.id ? "#fff" : "rgba(255,255,255,0.55)",
                  fontSize: 12, fontWeight: activeSection === s.id ? 600 : 400,
                  cursor: "pointer", textAlign: "left", width: "100%",
                  outline: activeSection === s.id ? "1px solid rgba(69,137,255,0.3)" : "none",
                }}
              >
                <span style={{ fontSize: 14 }}>{s.icon}</span>
                <span style={{ lineHeight: 1.3 }}>{s.title}</span>
              </button>
            ))}
          </div>

          {/* Content */}
          <div style={{ flex: 1, overflowY: "auto", padding: "24px 28px" }}>
            <div style={{ display: "flex", alignItems: "center", gap: 10, marginBottom: 18, paddingBottom: 14, borderBottom: "1px solid rgba(255,255,255,0.07)" }}>
              <span style={{ fontSize: 22 }}>{section.icon}</span>
              <h3 style={{ margin: 0, fontSize: 16, fontWeight: 700, color: "#fff" }}>{section.title}</h3>
            </div>
            {section.content}
          </div>
        </div>
      </PopupWindow>
    </div>,
    document.body
  );
}
