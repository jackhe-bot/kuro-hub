import type { SidebarMessages } from "./sidebar-messages";

export const arabicMessages = {
  sidebar: {
    toggle: "إظهار الشريط الجانبي أو إخفاؤه",
    title: "الشريط الجانبي",
    description: "التنقل في التطبيق.",
    collapse: "طي الشريط الجانبي",
    search: "بحث",
    account: (name: string): string => {
      return `الحساب: ${name}`;
    },
    profile: "الملف الشخصي",
    preferences: "التفضيلات",
    shortcuts: "اختصارات لوحة المفاتيح",
    help: "المساعدة والدعم",
    signOut: "تسجيل الخروج",
    appearance: "المظهر",
    themeLight: "فاتح",
    themeDark: "داكن",
    themeSystem: "النظام",
  } satisfies SidebarMessages,
};
