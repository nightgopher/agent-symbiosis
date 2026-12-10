import type { ThemeConfig } from "antd";

/** 浅色企业风(参照 mevometer-dashboard):白卡片 + 灰底 + 品牌蓝 */
export const theme: ThemeConfig = {
  token: {
    colorPrimary: "#2b5acf",
    colorInfo: "#2b5acf",
    colorSuccess: "#166534",
    colorWarning: "#92400e",
    colorError: "#b42318",
    colorBgBase: "#f5f5f6",
    colorBgContainer: "#ffffff",
    colorText: "#222222",
    colorTextSecondary: "#5a5d63",
    colorBorder: "#e1e2e5",
    colorTextPlaceholder: "#8a90a0",
    borderRadius: 8,
    fontFamily:
      "ui-sans-serif, system-ui, -apple-system, BlinkMacSystemFont, 'PingFang SC', 'Hiragino Sans GB', 'Microsoft YaHei', 'Segoe UI', sans-serif",
  },
  components: {
    Button: { primaryShadow: "none" },
    Table: { headerBg: "#f5f5f6", headerColor: "#5a5d63", rowHoverBg: "#fafafa" },
  },
};
