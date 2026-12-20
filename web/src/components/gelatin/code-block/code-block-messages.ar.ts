import type { CodeBlockMessages } from "./code-block-messages";

export const arabicMessages = {
  codeBlock: {
    copy: "نسخ الشيفرة",
    wrap: "التفاف الأسطر",
    region: (language: string) => {
      return `شيفرة ${language}`;
    },
    showAll: (count: string) => {
      return `عرض كل الأسطر (${count})`;
    },
    showFewer: "عرض أسطر أقل",
    packageManager: "مدير الحزم",
    writing: "جارٍ الكتابة",
    lines: (count: string) => {
      return count === "1" ? "سطر" : "أسطر";
    },
    wrote: (count: string) => {
      return count === "1" ? "كُتب سطر واحد" : `كُتبت ${count} أسطر`;
    },
    stopped: "توقّف. قد تكون الشيفرة غير مكتملة.",
    cutOff: "انتهى الرد قبل أن تكتمل هذه الكتلة.",
  } satisfies CodeBlockMessages,
};
