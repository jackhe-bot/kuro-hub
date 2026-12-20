import { SpoilerContent } from "@/components/gelatin/spoiler/spoiler-content";
import type { ReactNode } from "react";

type CodeBlockFoldContentProps = { enabled: boolean; children: ReactNode };

export function CodeBlockFoldContent({ enabled, children }: CodeBlockFoldContentProps) {
  return enabled ? <SpoilerContent>{children}</SpoilerContent> : children;
}
