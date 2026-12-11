/**
 * @agent-symbiosis/shared
 * 全栈共享:角色体系、能力块契约 v0、API DTO、错误语义。
 * 前后端单一真相源——改这里,两端类型同步变。
 */

// ---------- 角色体系 ----------

/** 教学三角色:参谋看全貌、部门长看本域、总经理看全局结论 */
export const ROLES = ["bp", "manager", "gm"] as const;
export type Role = (typeof ROLES)[number];

export const ROLE_LABELS: Record<Role, string> = {
  bp: "参谋",
  manager: "部门长",
  gm: "总经理",
};

/** 演示身份是用户自选标签,角色权限仅用于演示,不能代替真实认证。 */
export type Identity = {
  user: string;
  role: Role;
  /** 部门长必填(数据级过滤的边界);其他角色为空 */
  dept?: string;
};

export const DEPTS = ["华东", "华南", "华北", "西南", "东北"] as const;

// ---------- 能力块契约 v0 ----------

/** 能力块工具的注册 ID(即 pi 工具名) */
export type ToolId =
  | "daily_sales"
  | "monthly_sales"
  | "plgp"
  | "macro"
  | "ledger_read"
  | "ledger_write"
  | "make_chart";

/** 契约要求的三类可区分错误 */
export type BlockErrorCode = "PERMISSION_DENIED" | "DATA_MISSING" | "UPSTREAM_DOWN";

export type BlockMeta = {
  block: string;
  /** 数据时间范围,如 "2026-11" */
  timeframe?: string;
  /** 引用的口径名,保证跨块同数 */
  basis?: string;
};

/** 所有块统一的返回形状:结构化出参,拒绝散文 */
export type BlockResult<T = unknown> =
  | { ok: true; data: T; meta: BlockMeta }
  | { ok: false; error: { code: BlockErrorCode; message: string } };

// ---------- 角色 → 能力矩阵(工具层可见性) ----------

/** 部门长默认看不到 PL/GP 与宏观块——工具不可见,LLM 根本不会调用它。
 *  这是默认值;运行时矩阵以服务端 /api/config/tools 为准(可在「配置」页调整)。 */
export const DEFAULT_ROLE_TOOLS: Record<Role, ToolId[]> = {
  bp: ["daily_sales", "monthly_sales", "plgp", "macro", "ledger_read", "ledger_write", "make_chart"],
  manager: ["daily_sales", "monthly_sales", "ledger_read", "make_chart"],
  gm: ["daily_sales", "monthly_sales", "plgp", "macro", "ledger_read", "ledger_write", "make_chart"],
};
/** 兼容别名(前端初始值;运行时配置经 GET /api/config/tools 下发) */
export const ROLE_TOOLS = DEFAULT_ROLE_TOOLS;

/** 运行时角色工具矩阵(可配置) */
export type RoleToolMatrix = Record<Role, ToolId[]>;

/** 工具 ID → 展示名(前端能力条用) */
export const TOOL_LABELS: Record<ToolId, string> = {
  daily_sales: "日销售分析",
  monthly_sales: "月销售分析",
  plgp: "PL/GP 分析",
  macro: "宏观·外部",
  ledger_read: "对策台账·读",
  ledger_write: "对策台账·写",
  make_chart: "生成图表",
};

/** 智能体生成的图表规格(前端按此渲染 ECharts) */
export type ChartSpec = {
  title: string;
  unit?: string;
  chart_type: "line" | "bar" | "pie";
  x_labels: string[];
  series: { name: string; data: number[] }[];
};

// ---------- API DTO ----------

/** browserKey 由浏览器生成并保存在本地;旧客户端缺省时每次登录获得独立空间。 */
export type LoginRequest = { user: string; role: Role; dept?: string; browserKey?: string };
export type LoginResponse = { token: string; identity: Identity };
export type MeResponse = { identity: Identity; tools: ToolId[]; skills?: string[] };
export type ErrorResponse = { error: string };

/**
 * SSE 聊天事件流。
 * tool_start/tool_end 由服务端工具包装器直接发出——
 * 教学点:块调用对用户完全可见,这正是"人看着中央调度"的体验。
 */
export type ChatEvent =
  | { type: "delta"; text: string }
  | { type: "tool_start"; tool: ToolId; label: string; args: Record<string, unknown> }
  | { type: "tool_end"; tool: ToolId; label: string; ok: boolean; durationMs: number; summary?: string }
  | { type: "chart"; chart: ChartSpec }
  | { type: "notice"; text: string }
  | { type: "done"; text: string }
  | { type: "error"; message: string };

// ---------- 审计 ----------

export type AuditRecord = {
  ts: string;
  user: string;
  role: Role;
  /** 工具名;配置变更等非块操作用 "config.tools" 等伪工具名 */
  tool: string;
  args: Record<string, unknown>;
  ok: boolean;
  durationMs: number;
  /** 结果摘要(给审计看,不给 LLM 看) */
  summary: string;
};
