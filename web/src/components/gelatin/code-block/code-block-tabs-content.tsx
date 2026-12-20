import { TabsContent } from "@/components/gelatin/tabs/tabs-content";
import type { ComponentProps } from "react";

type CodeBlockTabsContentProps = ComponentProps<typeof TabsContent>;

export function CodeBlockTabsContent(props: CodeBlockTabsContentProps) {
  return <TabsContent {...props} />;
}
