import { expect, it } from "vitest";
import { isSupportedNode } from "./runtime";

it.each([
  ["v22.23.4", false],
  ["v26.14.9", false],
  ["v26.15.0", true],
  ["v26.16.1", true],
  ["v27.0.0", false],
] as const)("checks Lambda Node %s", (version, supported) => {
  expect(isSupportedNode(version)).toBe(supported);
});

it("matches both boundaries of backend engines.node, including patch bumps", () => {
  const { engines } = require("../../package.json");
  const range = /^>=(\d+)\.(\d+)\.(\d+) <(\d+)$/.exec(engines.node);
  if (!range) throw new Error("Update Lambda checks for the new engines.node format");
  const [major, minor, patch, upper] = range.slice(1).map(Number);
  const below = patch > 0
    ? `v${major}.${minor}.${patch - 1}`
    : minor > 0 ? `v${major}.${minor - 1}.999` : `v${major - 1}.999.999`;
  expect(isSupportedNode(below)).toBe(false);
  expect(isSupportedNode(`v${major}.${minor}.${patch}`)).toBe(true);
  expect(isSupportedNode(`v${upper - 1}.999.999`)).toBe(true);
  expect(isSupportedNode(`v${upper}.0.0`)).toBe(false);
});
