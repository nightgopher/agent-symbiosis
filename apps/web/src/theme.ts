import type { ThemeConfig } from "antd";

/** antd 主题对齐设计系统(index.css 的 CSS 变量):中性画布 + 石墨文字 + 品牌蓝 */
export const theme: ThemeConfig = {
  token: {
    colorPrimary: "#1d4ed8",
    colorInfo: "#1d4ed8",
    colorSuccess: "#166534",
    colorWarning: "#92400e",
    colorError: "#b42318",
    colorBgBase: "#f5f5f6",
    colorBgContainer: "#ffffff",
    colorText: "#222222",
    colorTextSecondary: "#5a5d63",
    colorTextTertiary: "#6f7278",
    colorTextPlaceholder: "#8a90a0",
    colorBorder: "#e1e2e5",
    colorBorderSecondary: "#eeeff1",
    borderRadius: 8,
    borderRadiusLG: 12,
    fontFamily:
      "ui-sans-serif, system-ui, -apple-system, BlinkMacSystemFont, 'PingFang SC', 'Hiragino Sans GB', 'Microsoft YaHei', 'Segoe UI', sans-serif",
    boxShadowTertiary: "0 1px 2px rgba(34, 34, 34, .05), 0 4px 12px rgba(34, 34, 34, .04)",
  },
  components: {
    Button: { primaryShadow: "none" },
    Table: { headerBg: "#f5f5f6", headerColor: "#5a5d63", rowHoverBg: "#fafafa" },
    Drawer: {},
  },
};
