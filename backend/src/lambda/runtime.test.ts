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
