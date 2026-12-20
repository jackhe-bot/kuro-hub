import { useHydrated } from "@/components/gelatin/hooks/use-hydrated";
import {
  createHighlighter,
  type HighlightDecoration,
  type Highlighter,
  type HighlightRenderNode,
  type LanguageDefinition,
  renderTokens,
} from "@tanstack/highlight/core";
import { createAtom } from "@xstate/store";
import { useAtom } from "@xstate/store-react";

const LOADERS = {
  ts: async () => {
    return (await import("@tanstack/highlight/languages/ts")).ts;
  },
  tsx: async () => {
    return (await import("@tanstack/highlight/languages/tsx")).tsx;
  },
  js: async () => {
    return (await import("@tanstack/highlight/languages/js")).js;
  },
  jsx: async () => {
    return (await import("@tanstack/highlight/languages/jsx")).jsx;
  },
  json: async () => {
    return (await import("@tanstack/highlight/languages/json")).json;
  },
  css: async () => {
    return (await import("@tanstack/highlight/languages/css")).css;
  },
  scss: async () => {
    return (await import("@tanstack/highlight/languages/scss")).scss;
  },
  html: async () => {
    return (await import("@tanstack/highlight/languages/html")).html;
  },
  vue: async () => {
    return (await import("@tanstack/highlight/languages/vue")).vue;
  },
  svelte: async () => {
    return (await import("@tanstack/highlight/languages/svelte")).svelte;
  },
  shell: async () => {
    return (await import("@tanstack/highlight/languages/shell")).shell;
  },
  diff: async () => {
    return (await import("@tanstack/highlight/languages/diff")).diff;
  },
  markdown: async () => {
    return (await import("@tanstack/highlight/languages/markdown")).markdown;
  },
  yaml: async () => {
    return (await import("@tanstack/highlight/languages/yaml")).yaml;
  },
  toml: async () => {
    return (await import("@tanstack/highlight/languages/toml")).toml;
  },
  env: async () => {
    return (await import("@tanstack/highlight/languages/env")).env;
  },
  ini: async () => {
    return (await import("@tanstack/highlight/languages/ini")).ini;
  },
  sql: async () => {
    return (await import("@tanstack/highlight/languages/sql")).sql;
  },
  graphql: async () => {
    return (await import("@tanstack/highlight/languages/graphql")).graphql;
  },
  http: async () => {
    return (await import("@tanstack/highlight/languages/http")).http;
  },
  python: async () => {
    return (await import("@tanstack/highlight/languages/python")).python;
  },
  ruby: async () => {
    return (await import("@tanstack/highlight/languages/ruby")).ruby;
  },
  php: async () => {
    return (await import("@tanstack/highlight/languages/php")).php;
  },
  go: async () => {
    return (await import("@tanstack/highlight/languages/go")).go;
  },
  rust: async () => {
    return (await import("@tanstack/highlight/languages/rust")).rust;
  },
  java: async () => {
    return (await import("@tanstack/highlight/languages/java")).java;
  },
  kotlin: async () => {
    return (await import("@tanstack/highlight/languages/kotlin")).kotlin;
  },
  swift: async () => {
    return (await import("@tanstack/highlight/languages/swift")).swift;
  },
  c: async () => {
    return (await import("@tanstack/highlight/languages/c")).c;
  },
  cpp: async () => {
    return (await import("@tanstack/highlight/languages/cpp")).cpp;
  },
  csharp: async () => {
    return (await import("@tanstack/highlight/languages/csharp")).csharp;
  },
  dockerfile: async () => {
    return (await import("@tanstack/highlight/languages/dockerfile")).dockerfile;
  },
} satisfies Record<string, () => Promise<LanguageDefinition>>;

export type CodeLanguage = keyof typeof LOADERS;

const ALIASES: Readonly<Record<string, CodeLanguage>> = {
  typescript: "ts",
  mts: "ts",
  cts: "ts",
  javascript: "js",
  mjs: "js",
  cjs: "js",
  jsonc: "json",
  json5: "json",
  jsonl: "json",
  htm: "html",
  xml: "html",
  svg: "html",
  bash: "shell",
  sh: "shell",
  zsh: "shell",
  console: "shell",
  terminal: "shell",
  patch: "diff",
  md: "markdown",
  mdx: "markdown",
  yml: "yaml",
  dotenv: "env",
  cfg: "ini",
  gql: "graphql",
  py: "python",
  rb: "ruby",
  golang: "go",
  rs: "rust",
  kt: "kotlin",
  kts: "kotlin",
  h: "c",
  "c++": "cpp",
  cc: "cpp",
  hpp: "cpp",
  "c#": "csharp",
  cs: "csharp",
  docker: "dockerfile",
};

const EMBEDS: Partial<Record<CodeLanguage, ReadonlyArray<CodeLanguage>>> = {
  html: ["css", "js"],
  vue: ["html", "css", "js", "ts"],
  svelte: ["html", "css", "js", "ts"],
};

const LABELS: Readonly<Record<CodeLanguage | "plaintext", string>> = {
  ts: "TS",
  tsx: "TSX",
  js: "JS",
  jsx: "JSX",
  json: "JSON",
  css: "CSS",
  scss: "SCSS",
  html: "HTML",
  vue: "Vue",
  svelte: "Svelte",
  shell: "Shell",
  diff: "Diff",
  markdown: "Markdown",
  yaml: "YAML",
  toml: "TOML",
  env: ".env",
  ini: "INI",
  sql: "SQL",
  graphql: "GraphQL",
  http: "HTTP",
  python: "Python",
  ruby: "Ruby",
  php: "PHP",
  go: "Go",
  rust: "Rust",
  java: "Java",
  kotlin: "Kotlin",
  swift: "Swift",
  c: "C",
  cpp: "C++",
  csharp: "C#",
  dockerfile: "Dockerfile",
  plaintext: "Plain text",
};

function isLanguage(name: string): name is CodeLanguage {
  return Object.hasOwn(LOADERS, name);
}

export function normalizeLanguage(lang: string | undefined): CodeLanguage | "plaintext" {
  const name = (lang ?? "").trim().toLowerCase();
  if (isLanguage(name)) {
    return name;
  }
  return Object.hasOwn(ALIASES, name) ? (ALIASES[name] ?? "plaintext") : "plaintext";
}

export function languageLabel(lang: string | undefined): string {
  return LABELS[normalizeLanguage(lang)];
}

const loaded = new Map<CodeLanguage, LanguageDefinition>();
const pending = new Map<CodeLanguage, Promise<boolean>>();
const registry = createAtom<Readonly<{ highlighter: Highlighter; version: number }>>({
  highlighter: createHighlighter({ languages: [] }),
  version: 0,
});

function rebuild() {
  registry.set((current) => {
    return {
      highlighter: createHighlighter({ languages: [...loaded.values()] }),
      version: current.version + 1,
    };
  });
}

const failed = new Map<CodeLanguage, Error>();

export function languageError(lang: string | undefined): Error | undefined {
  const name = normalizeLanguage(lang);
  return name === "plaintext" ? undefined : failed.get(name);
}

export function loadLanguage(lang: string | undefined): Promise<boolean> {
  const name = normalizeLanguage(lang);
  if (name === "plaintext" || loaded.has(name)) {
    return Promise.resolve(true);
  }
  const running = pending.get(name);
  if (running !== undefined) {
    return running;
  }
  const load = Promise.all([
    LOADERS[name](),
    ...(EMBEDS[name] ?? []).map((embed) => {
      return loadLanguage(embed);
    }),
  ]).then(
    ([definition]) => {
      loaded.set(name, definition);
      failed.delete(name);
      pending.delete(name);
      rebuild();
      return true;
    },
    (cause: unknown) => {
      pending.delete(name);
      failed.set(name, new Error(`Could not load the "${name}" highlighting language.`, { cause }));
      rebuild();
      return false;
    },
  );
  pending.set(name, load);
  return load;
}

export function isLanguageLoaded(lang: string | undefined): boolean {
  const name = normalizeLanguage(lang);
  return name === "plaintext" || loaded.has(name);
}

function readyLanguage(lang: string | undefined) {
  const name = normalizeLanguage(lang);
  return name !== "plaintext" && loaded.has(name) ? name : "plaintext";
}

export function highlightNodes(
  code: string,
  lang: string | undefined,
  options: { lines?: boolean; decorations?: ReadonlyArray<HighlightDecoration> } = {},
): Array<HighlightRenderNode> {
  const { tokens } = registry.get().highlighter.tokenize(code, { lang: readyLanguage(lang) });
  return renderTokens(tokens, {
    lineNumbers: options.lines ?? false,
    ...(options.decorations === undefined ? {} : { decorations: options.decorations }),
  });
}

export function highlightTokens(code: string, lang: string | undefined) {
  return registry.get().highlighter.tokenize(code, { lang: readyLanguage(lang) }).tokens;
}

export function useHighlightLanguage(lang: string | undefined): number {
  const hydrated = useHydrated();
  const version = useAtom(registry, (current) => {
    return current.version;
  });
  if (hydrated && languageError(lang) === undefined && !isLanguageLoaded(lang)) {
    void loadLanguage(lang);
  }
  return hydrated ? version : 0;
}
