import type { TabsMessages } from "./tabs-messages";

export const arabicMessages = {
  tabs: {
    instructions: "لنقل هذا التبويب، اضغط Alt ومفتاح سهم، أو اسحبه.",
    grabbed: (label: string, position: string, total: string): string => {
      return `التُقط ${label}، التبويب ${position} من ${total}.`;
    },
    moved: (label: string, position: string, total: string): string => {
      return `نُقل ${label} إلى التبويب ${position} من ${total}.`;
    },
    dropped: (label: string, position: string, total: string): string => {
      return `أُفلت ${label} عند التبويب ${position} من ${total}.`;
    },
    canceled: (label: string): string => {
      return `عاد ${label} إلى مكانه.`;
    },
    blocked: (label: string, locked: string): string => {
      return `لا يمكن نقل ${label} بعد ${locked}، فهو ثابت في مكانه.`;
    },
    reorder: (label: string): string => {
      return `نقل ${label}`;
    },
  } satisfies TabsMessages,
};
