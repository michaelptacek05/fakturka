import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

const configLines = readFileSync(new URL("../../.github/dependabot.yml", import.meta.url), "utf8")
  .split("\n")
  .map((line) => line.trimEnd())
  .filter((line) => line && !line.trimStart().startsWith("#"));

function npmUpdateSection(name) {
  const start = configLines.indexOf(`    ${name}:`);
  assert.notEqual(start, -1, `Chybí sekce ${name}`);
  const end = configLines.findIndex((line, index) => index > start && !line.startsWith("      "));
  return configLines.slice(start + 1, end === -1 ? undefined : end).map((line) => line.slice(6));
}

test("Dependabot upřednostní skupiny Next/React a Prisma před společnými minor a patch aktualizacemi", () => {
  const pkg = JSON.parse(readFileSync(new URL("../../package.json", import.meta.url), "utf8"));
  const directDependencies = { ...pkg.dependencies, ...pkg.devDependencies };
  const nextReact = ["next", "eslint-config-next", "react", "react-dom"];
  const prisma = ["prisma", "@prisma/client", "@prisma/adapter-pg"];

  for (const name of [...nextReact, ...prisma]) {
    assert.ok(Object.hasOwn(directDependencies, name), `${name} musí být přímá závislost`);
  }

  assert.deepEqual(npmUpdateSection("groups"), [
    "next-react:",
    "  applies-to: version-updates",
    "  patterns:",
    ...nextReact.map((name) => `    - ${name}`),
    "prisma:",
    "  applies-to: version-updates",
    "  patterns:",
    "    - prisma",
    ...prisma.slice(1).map((name) => `    - ${JSON.stringify(name)}`),
    "npm-minor-patch:",
    "  applies-to: version-updates",
    '  patterns: ["*"]',
    "  update-types: [minor, patch]",
  ]);
});

test("Dependabot zachová týdenní běh, limit pěti PR a výjimky pro TypeScript a Node", () => {
  assert.deepEqual(npmUpdateSection("schedule"), ["interval: weekly"]);
  assert.ok(configLines.includes("    open-pull-requests-limit: 5"));
  assert.deepEqual(npmUpdateSection("ignore"), [
    "- dependency-name: typescript",
    '  versions: ["7.x"]',
    '- dependency-name: "@types/node"',
    '  update-types: ["version-update:semver-major"]',
  ]);
});
