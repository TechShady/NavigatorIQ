const { test } = require("node:test");
const assert = require("node:assert/strict");
const { createRequire } = require("node:module");
const React = require("react");

test("Strato recognizes elements created by the application's React version", () => {
  const stratoRequire = createRequire(require.resolve("@dynatrace/strato-components/filters"));
  const { isElement } = stratoRequire("react-is");
  assert.equal(isElement(React.createElement("span")), true);
});
