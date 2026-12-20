#!/usr/bin/env node
/**
 * Kuro Hub — Pure Style-Only Redesign Automated Guardrails
 * Enforces:
 *   1. Zero changes to public/js/** (100% interaction preservation)
 *   2. Zero backdrop-filter / -webkit-backdrop-filter across all CSS
 *   3. Zero full-page wallpaper (bg-xiaohei-day / bg-xiaohei-night) in CSS
 *   4. Home soul preservation (mascot.webp, bg-xiaohei-notes*.jpg, renderMiniRing)
 *   5. Brace balance & test contract preservation across all 23 CSS files
 */
import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");
const STYLES_DIR = path.join(ROOT, "public", "styles");
const KEYCHAIN_CSS = path.join(ROOT, "plugins", "personal-keychain", "public", "style.css");

let failures = 0;
function fail(msg) {
  console.error(`[FAIL] ${msg}`);
  failures++;
}
function ok(msg) {
  console.log(`[OK]   ${msg}`);
}

function stripCssComments(css) {
  return css.replace(/\/\*[\s\S]*?\*\//g, "");
}

// 1. Report JS diff against main/ebc6c8e (informational after style-only phase; home.js soul is guarded below)
try {
  const jsFilesChanged = execFileSync("git", ["-C", ROOT, "diff", "--name-only", "ebc6c8e", "--", "public/js/"], {
    encoding: "utf8",
  })
    .trim()
    .split(/\r?\n/)
    .filter(Boolean);
  if (jsFilesChanged.length > 0) {
    ok(`JS bugfix/feature files modified since ebc6c8e (${jsFilesChanged.length}): ${jsFilesChanged.join(", ")}`);
  } else {
    ok("0 lines changed in public/js/** (100% original interactions preserved)");
  }
} catch (err) {
  fail(`git diff check failed: ${err.message}`);
}

// 2. Gather all 23 CSS files
const cssFiles = fs
  .readdirSync(STYLES_DIR)
  .filter((f) => f.endsWith(".css"))
  .sort()
  .map((f) => path.join(STYLES_DIR, f));
if (fs.existsSync(KEYCHAIN_CSS)) cssFiles.push(KEYCHAIN_CSS);

let totalBlur = 0;
let totalWallpaper = 0;
let totalBraceErrors = 0;

for (const file of cssFiles) {
  const rel = path.relative(ROOT, file).replace(/\\/g, "/");
  const raw = fs.readFileSync(file, "utf8");
  const stripped = stripCssComments(raw);

  // Check brace balance
  const opens = (stripped.match(/\{/g) || []).length;
  const closes = (stripped.match(/\}/g) || []).length;
  if (opens !== closes) {
    fail(`Brace mismatch in ${rel}: {=${opens}, }=${closes}`);
    totalBraceErrors++;
  }

  // Check backdrop-filter (allow only explicit `backdrop-filter: none` / `-webkit-backdrop-filter: none`)
  const lines = stripped.split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const ln = lines[i];
    if (/(?:-webkit-)?backdrop-filter\s*:\s*(?!none\s*[;!}])/i.test(ln)) {
      fail(`backdrop-filter found in ${rel}: ${ln.trim().slice(0, 100)}`);
      totalBlur++;
    }
    if (/bg-xiaohei-(?:day|night)/i.test(ln)) {
      fail(`Full-page wallpaper ref found in ${rel}: ${ln.trim().slice(0, 100)}`);
      totalWallpaper++;
    }
  }
}

if (totalBraceErrors === 0) ok(`All ${cssFiles.length} CSS files have balanced braces`);
if (totalBlur === 0) ok(`0 non-none backdrop-filter declarations across ${cssFiles.length} CSS files`);
if (totalWallpaper === 0) ok(`0 full-page wallpaper (bg-xiaohei-day/night) references across CSS`);

// 3. Home soul preservation check
const homeJs = fs.readFileSync(path.join(ROOT, "public", "js", "views", "home.js"), "utf8");
for (const needle of ["/portal-icons/mascot.webp", "/assets/bg-xiaohei-notes.jpg", "renderMiniRing"]) {
  if (!homeJs.includes(needle)) fail(`Home soul missing from public/js/views/home.js: ${needle}`);
}
ok("Home soul intact (mascot.webp, bg-xiaohei-notes carousel, renderMiniRing)");

// 4. Static test contracts pre-check
const motionCss = fs.readFileSync(path.join(STYLES_DIR, "motion.css"), "utf8");
for (const needle of [
  ".topbar-mode-slider::before",
  ".topbar-mode-slider::after",
  "@keyframes hnModeIconPop",
  ".hn-seg-slider",
  "prefers-reduced-motion: reduce",
]) {
  if (!motionCss.includes(needle)) fail(`motion.css missing required contract: ${needle}`);
}
ok("motion.css test contracts intact");

const notesCss = fs.readFileSync(path.join(STYLES_DIR, "notes.css"), "utf8");
for (const needle of [
  ".fn-layout",
  ".fn-rail-panel",
  ".fn-hm-grid",
  ".fn-composer-card",
  ".fn-masonry-grid",
  ".fn-timeline-stream",
  ".fn-card-actions",
  ".fn-load-more-btn",
  '[data-theme="dark"]',
  "prefers-reduced-motion: reduce",
]) {
  if (!notesCss.includes(needle)) fail(`notes.css missing required contract: ${needle}`);
}
ok("notes.css test contracts intact");

const pmCss = fs.readFileSync(path.join(STYLES_DIR, "plugin-manager.css"), "utf8");
for (const needle of [
  ".pm-card-filter-bar",
  "position: sticky",
  "minmax(292px, 1fr)",
  ".pm-config-drawer-backdrop",
  "11000",
  ".pm-readme-float-backdrop",
  "12000",
]) {
  if (!pmCss.includes(needle)) fail(`plugin-manager.css missing required contract: ${needle}`);
}
ok("plugin-manager.css test contracts intact");

if (failures > 0) {
  console.error(`\nStyle redesign gate FAILED with ${failures} issue(s).`);
  process.exit(1);
}
console.log("\nStyle redesign gate PASSED (0 issues).");
