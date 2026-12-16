#!/usr/bin/env node
import fs from "node:fs";
import path from "node:path";

const version = process.argv[2]?.replace(/^v/, "").trim();
if (!version) {
  console.error("Usage: node scripts/extract-release-notes.mjs <version>");
  process.exit(2);
}

const changelogPath = path.resolve(process.cwd(), "CHANGELOG.md");
if (!fs.existsSync(changelogPath)) {
  console.error("CHANGELOG.md not found");
  process.exit(1);
}

const content = fs.readFileSync(changelogPath, "utf8").replace(/\r\n/g, "\n");
const escaped = version.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const headingRegex = new RegExp(`^##\\s+v?${escaped}(?:\\s.*)?$`, "m");
const match = headingRegex.exec(content);

if (!match) {
  console.error(`Version ${version} not found in CHANGELOG.md`);
  process.exit(1);
}

const startIndex = match.index + match[0].length;
const rest = content.slice(startIndex);
const nextHeading = /^##\s+/m.exec(rest);
const section = (nextHeading ? rest.slice(0, nextHeading.index) : rest).trim();

if (!section) {
  console.error(`Empty changelog section for version ${version}`);
  process.exit(1);
}

process.stdout.write(`${section}\n`);
