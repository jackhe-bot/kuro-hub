import { createContext, use } from "react";

export const commonMessages = {
  close: "Close",
  dismiss: "Dismiss",
  clear: "Clear",
  selectAll: "Select all",
  removeValue: (label: string) => {
    return `Remove ${label}`;
  },
  results: (count: string) => {
    return count === "1" ? "1 result" : `${count} results`;
  },
  noResults: "No results",
  loading: "Loading",
  loadFailed: "Couldn’t load results",
  removed: (label: string) => {
    return `${label} removed`;
  },
};

export type CommonMessages = typeof commonMessages;

export interface ComponentMessages {
  common: CommonMessages;
}

export type Messages = { [Scope in keyof ComponentMessages]: ComponentMessages[Scope] };

export type MessageOverrides = {
  [Scope in keyof ComponentMessages]?: Partial<ComponentMessages[Scope]>;
};

export type MessageValue =
  | string
  | ((...values: never[]) => string)
  | readonly MessageValue[]
  | { readonly [key: string]: MessageValue };

export type ScopeOverrides = Readonly<Record<string, MessageValue | undefined>>;

export const MessagesContext = createContext<Readonly<Record<string, ScopeOverrides | undefined>>>(
  {},
);

export function useMessages<Scope extends keyof ComponentMessages>(
  scope: Scope,
  defaults: ComponentMessages[Scope],
): ComponentMessages[Scope] {
  const overrides = use(MessagesContext)[scope];
  return overrides === undefined ? defaults : { ...defaults, ...overrides };
}
