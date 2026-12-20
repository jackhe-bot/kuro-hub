#!/usr/bin/env node
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const viewsDir = path.resolve(__dirname, "../src/views");

const FORBIDDEN_PATTERNS = [
  { name: "no-backdrop-blur", re: /\bbackdrop-blur(?:-[a-z0-9]+)?\b/g, msg: "禁止使用毛玻璃 backdrop-blur" },
  { name: "no-wallpaper-ref", re: /bg-xiaohei-(?:day|night)|ios-glass/g, msg: "禁止残留全页壁纸或 ios-glass 类名" },
  { name: "no-important", re: /!important/g, msg: "禁止使用 !important" },
  { name: "no-hardcoded-bg-white", re: /\bbg-white\b(?!\/)/g, msg: "请使用 bg-card / bg-background 语义色代替 bg-white" },
  { name: "no-raw-table", re: /<table[\s>]/g, msg: "请使用 @/components/ui 中的 Gelatin <Table> 组件" },
  { name: "no-raw-select", re: /<select[\s>]/g, msg: "请使用 @/components/ui 中的 Gelatin <Select> 组件" },
];

let violations = 0;
if (fs.existsSync(viewsDir)) {
  const files = fs.readdirSync(viewsDir).filter((f) => f.endsWith(".tsx")).sort();
  for (const file of files) {
    const full = path.join(viewsDir, file);
    const lines = fs.readFileSync(full, "utf8").split(/\r?\n/);
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];
      if (line.includes("data-raw-control") || line.includes("gelatin-allow")) continue;
      for (const rule of FORBIDDEN_PATTERNS) {
        rule.re.lastIndex = 0;
        if (rule.re.test(line)) {
          console.error(`[${rule.name}] src/views/${file}:${i + 1} — ${rule.msg}`);
          violations++;
        }
      }
    }
  }
  console.log(`Checked ${files.length} view file(s): ${violations} constraint violation(s).`);
}
process.exit(violations > 0 ? 1 : 0);
