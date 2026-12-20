export const PACKAGE_MANAGERS = ["npm", "pnpm", "yarn", "bun"] as const;

export type PackageManager = (typeof PACKAGE_MANAGERS)[number];

const FLAGS_WITH_VALUE = new Set([
  "--registry",
  "--tag",
  "--prefix",
  "--cache",
  "--userconfig",
  "--workspace",
  "-w",
  "--omit",
  "--include",
]);

const RUNNERS = { pnpm: ["pnpm", "dlx"], yarn: ["yarn", "dlx"], bun: ["bunx"] } as const;

function packageArguments(args: ReadonlyArray<string>) {
  return args.filter((arg, index) => {
    return !arg.startsWith("-") && !FLAGS_WITH_VALUE.has(args[index - 1] ?? "");
  });
}

function withoutYes(list: ReadonlyArray<string>) {
  return list.filter((arg) => {
    return arg !== "-y" && arg !== "--yes";
  });
}

function convertWords(
  tool: string | undefined,
  args: ReadonlyArray<string>,
  manager: Exclude<PackageManager, "npm">,
): ReadonlyArray<string> | undefined {
  if (tool === "npx") {
    return [...RUNNERS[manager], ...withoutYes(args)];
  }
  const [verb, ...rest] = args;
  if (tool !== "npm" || verb === undefined) {
    return undefined;
  }
  if (verb === "exec" || verb === "x") {
    return [
      ...RUNNERS[manager],
      ...withoutYes(
        rest.filter((arg) => {
          return arg !== "--";
        }),
      ),
    ];
  }
  const flags = rest.flatMap((arg) => {
    if (arg === "--save" || arg === "-S") {
      return [];
    }
    return [arg === "--save-dev" ? "-D" : arg];
  });
  const hasPackage = packageArguments(flags).length > 0;
  if (manager === "yarn" && (flags.includes("-g") || flags.includes("--global"))) {
    return undefined;
  }
  if (verb === "install" || verb === "i" || verb === "add") {
    return hasPackage ? [manager, "add", ...flags] : [manager, "install", ...flags];
  }
  if (verb === "ci") {
    return [manager, "install", manager === "yarn" ? "--immutable" : "--frozen-lockfile"];
  }
  if (verb === "uninstall" || verb === "remove" || verb === "rm" || verb === "un") {
    return [manager, "remove", ...flags];
  }
  if ((verb === "init" || verb === "create") && hasPackage) {
    return [manager, "create", ...flags];
  }
  if (verb === "run") {
    return manager === "bun" ? ["bun", "run", ...flags] : [manager, ...flags];
  }
  return [manager, verb, ...flags];
}

function convertPart(part: string, manager: Exclude<PackageManager, "npm">) {
  const [, before = "", body = "", after = ""] = /^(\s*)(.*?)(\s*)$/su.exec(part) ?? [];
  const [tool, ...args] = body.split(/\s+/u);
  const converted = convertWords(tool, args, manager);
  return converted === undefined ? part : `${before}${converted.join(" ")}${after}`;
}

export function toPackageManagerCommand(command: string, manager: PackageManager): string {
  if (manager === "npm") {
    return command;
  }
  return command
    .split("\n")
    .map((line) => {
      return line
        .split(/(\s*&&\s*)/u)
        .map((part) => {
          return part.trim() === "&&" ? part : convertPart(part, manager);
        })
        .join("");
    })
    .join("\n");
}
