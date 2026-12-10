import { useEffect, useState } from "react";
import { Card, Table, Tag } from "antd";
import type { EChartsOption } from "echarts";
import { ROLE_TOOLS, type Identity, type ToolId } from "@shared/index";
import { Chart } from "./Chart.tsx";
import {
  apiPanel,
  type DailyPanel,
  type LedgerEntryDTO,
  type MacroIndicator,
  type MonthlyPanel,
  type PanelSummary,
  type PlgpRow,
} from "../api.ts";

const wan = (n: number) => `${(n / 10000).toFixed(1)}万`;
const pct = (v: number | null) => (v == null ? "—" : `${v}%`);

const BLUE = "#1d4ed8";
const GREEN = "#166534";
const ORANGE = "#92400e";
const GRAY = "#b9c0cc";

/** Snapshot 快照卡:仿 meter 首屏——彩条顶边 + 彩色大数值 + 悬停上浮 */
function SnapshotCard({ label, value, sub, color, icon }: { label: string; value: string; sub?: string; color: string; icon: string }) {
  return (
    <div className="as-snapshot" style={{ borderTopColor: color }}>
      <div className="as-snapshot-top">
        <div>
          <div className="as-snapshot-label">{label}</div>
          <div className="as-snapshot-value" style={{ color }}>{value}</div>
        </div>
        <div className="as-snapshot-icon" style={{ color }}>{icon}</div>
      </div>
      {sub && <div className="as-snapshot-sub">{sub}</div>}
    </div>
  );
}

export function Dashboard({
  token,
  identity,
  refreshKey,
}: {
  token: string;
  identity: Identity;
  refreshKey: number;
}) {
  // 能力直接由角色矩阵推导(与工具层同一真相),不依赖异步的 me 接口
  const tools: ToolId[] = ROLE_TOOLS[identity.role];
  const [summary, setSummary] = useState<PanelSummary | null>(null);
  const [daily, setDaily] = useState<DailyPanel | null>(null);
  const [monthly, setMonthly] = useState<MonthlyPanel | null>(null);
  const [plgp, setPlgp] = useState<PlgpRow[] | null>(null);
  const [macro, setMacro] = useState<MacroIndicator[] | null>(null);
  const [ledger, setLedger] = useState<LedgerEntryDTO[]>([]);

  const canSee = (t: ToolId) => tools.includes(t);


  useEffect(() => {
    if (!token) return;
    apiPanel<PanelSummary>(token, "summary").then(setSummary).catch(() => {});
    apiPanel<DailyPanel>(token, "daily").then(setDaily).catch(() => {});
    apiPanel<MonthlyPanel>(token, "monthly").then(setMonthly).catch(() => {});
    apiPanel<{ entries: LedgerEntryDTO[] }>(token, "ledger").then((r) => setLedger(r.entries)).catch(() => {});
    if (canSee("plgp")) {
      apiPanel<{ rows: PlgpRow[] }>(token, "plgp").then((r) => setPlgp(r.rows)).catch(() => setPlgp(null));
    }
    if (canSee("macro")) {
      apiPanel<{ indicators: MacroIndicator[] }>(token, "macro").then((r) => setMacro(r.indicators)).catch(() => setMacro(null));
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [token, identity.role, refreshKey]);

  const trendOption: EChartsOption | null = daily
    ? {
        grid: { left: 8, right: 8, top: 28, bottom: 0, containLabel: true },
        tooltip: { trigger: "axis", backgroundColor: "#ffffff", borderColor: "#e2e2e2", textStyle: { color: "#262626", fontSize: 12 } },
        legend: { data: ["营收", "目标"], top: 0, right: 0, itemWidth: 14, textStyle: { color: "#5a5d63" } },
        xAxis: { type: "category", data: daily.series.map((s) => s.date.slice(5)), axisLine: { lineStyle: { color: "#e1e2e5" } }, axisLabel: { color: "#5a5d63" } },
        yAxis: {
          type: "value",
          axisLabel: { color: "#5a5d63", formatter: (v: number) => `${Math.round(v / 10000)}万` },
          splitLine: { lineStyle: { color: "#eeeff1" } },
        },
        series: [
          { name: "营收", type: "line", data: daily.series.map((s) => s.revenue), smooth: true, symbolSize: 5, itemStyle: { color: BLUE }, areaStyle: { color: "rgba(43,90,207,0.08)" } },
          { name: "目标", type: "line", data: daily.series.map((s) => s.target), smooth: true, symbol: "none", lineStyle: { type: "dashed", color: GRAY }, itemStyle: { color: GRAY } },
        ],
      }
    : null;

  const monthlyOption: EChartsOption | null = monthly
    ? {
        grid: { left: 8, right: 8, top: 28, bottom: 0, containLabel: true },
        tooltip: { trigger: "axis", backgroundColor: "#ffffff", borderColor: "#e2e2e2", textStyle: { color: "#262626", fontSize: 12 } },
        legend: { data: ["营收", "目标"], top: 0, right: 0, itemWidth: 14, textStyle: { color: "#5a5d63" } },
        xAxis: { type: "category", data: monthly.rows.map((r) => r.dept), axisLine: { lineStyle: { color: "#e1e2e5" } }, axisLabel: { color: "#5a5d63" } },
        yAxis: {
          type: "value",
          axisLabel: { color: "#5a5d63", formatter: (v: number) => `${Math.round(v / 10000)}万` },
          splitLine: { lineStyle: { color: "#eeeff1" } },
        },
        series: [
          { name: "营收", type: "bar", data: monthly.rows.map((r) => r.revenue), itemStyle: { color: BLUE, borderRadius: [3, 3, 0, 0] }, barMaxWidth: 26 },
          { name: "目标", type: "bar", data: monthly.rows.map((r) => r.target), itemStyle: { color: "#e3e6ee", borderRadius: [3, 3, 0, 0] }, barMaxWidth: 26 },
        ],
      }
    : null;

  return (
    <div className="dash">
      <div className="dash-head">
        <h2>经营驾驶舱</h2>
        <span className="scope-chip">{summary?.scope ?? "…"}</span>
        <span className="lede dim">面板直读底座;「问一问」由中央智能体现场调度——同一份事实库,数字一致。</span>
      </div>

      <div className="kpi-row">
        <SnapshotCard
          label="今日营收"
          icon="☀"
          color={BLUE}
          value={summary?.today ? wan(summary.today.revenue) : "—"}
          sub={summary?.today ? `目标 ${wan(summary.today.target)} · 达成 ${pct(summary.today.achPct)}` : undefined}
        />
        <SnapshotCard
          label="本月累计"
          icon="▦"
          color={(summary?.month.achPct ?? 0) >= 100 ? GREEN : ORANGE}
          value={summary ? wan(summary.month.revenue) : "—"}
          sub={summary ? `缺口 ${wan(summary.month.gap)} · 达成 ${pct(summary.month.achPct)}` : undefined}
        />
        {canSee("plgp") && (
          <SnapshotCard
            label="毛利率(TP · CP3)"
            icon="◈"
            color={BLUE}
            value={summary?.gpRateTp != null ? `${summary.gpRateTp}%` : "—"}
            sub={summary?.gpRateCp3 != null ? `CP3 口径 ${summary.gpRateCp3}%` : undefined}
          />
        )}
        <SnapshotCard label="未兑现承诺" icon="⚑" color={ORANGE} value={summary ? String(summary.openLedger) : "—"} sub="来自对策台账" />
      </div>

      <div className="grid-2">
        {trendOption && (
          <Card
            title="近 7 日 · 营收 vs 节奏线"
            styles={{ header: { borderBottom: "none" } }}
          >
            <Chart option={trendOption} height={240} />
          </Card>
        )}
        {monthlyOption && (
          <Card
            title={`月度达成(${monthly?.month})`}
            styles={{ header: { borderBottom: "none" } }}
          >
            <Chart option={monthlyOption} height={240} />
          </Card>
        )}
      </div>
      {(plgp || macro) && (
        <div className="grid-2">
          {plgp && (
            <Card
              title="PL / GP · 双口径拆解"
              styles={{ header: { borderBottom: "none" } }}
            >
              <Table<PlgpRow>
                size="small"
                rowKey="dept"
                dataSource={plgp}
                pagination={false}
                columns={[
                  { title: "部门", dataIndex: "dept" },
                  { title: "营收", dataIndex: "revenue", render: (v: number) => wan(v) },
                  { title: "毛利", dataIndex: "gp", render: (v: number) => wan(v) },
                  { title: "TP", dataIndex: "gpRateTp", render: (v: number) => `${v}%` },
                  { title: "CP3", dataIndex: "gpRateCp3", render: (v: number) => `${v}%` },
                  { title: "价格施策", dataIndex: "priceEffectWan", render: (v: number) => `${v > 0 ? "+" : ""}${v}万` },
                  { title: "成本偏差", dataIndex: "costDeviationWan", render: (v: number) => `${v > 0 ? "+" : ""}${v}万` },
                ]}
              />
            </Card>
          )}
          {macro && (
            <Card
              title="宏观经济 · 外部先行"
              styles={{ header: { borderBottom: "none" } }}
            >
              <div className="macro-list">
                {macro.map((m) => (
                  <div key={m.indicator} className="macro-row">
                    <span className="macro-name">{m.indicator}</span>
                    <span className="mono">{m.value}</span>
                    <span className="dim">{m.yoy}</span>
                    <Tag color={m.trend.includes("上行") || m.trend.includes("拖累") ? "red" : "green"}>{m.trend}</Tag>
                  </div>
                ))}
              </div>
            </Card>
          )}
        </div>
      )}

      <Card
        title="对策台账 · 承诺与兑现"
        styles={{ header: { borderBottom: "none" } }}
        id="ledger-card"
      >
        <Table<LedgerEntryDTO>
          size="small"
          rowKey="id"
          dataSource={ledger}
          pagination={{ pageSize: 5 }}
          columns={[
            { title: "ID", dataIndex: "id", width: 80 },
            { title: "部门", dataIndex: "dept", width: 80 },
            { title: "负责人", dataIndex: "owner", width: 90 },
            { title: "承诺", dataIndex: "commitment" },
            { title: "截止", dataIndex: "due", width: 110 },
            {
              title: "状态",
              dataIndex: "status",
              width: 90,
              render: (v: string) => (v === "open" ? <Tag color="orange">未兑现</Tag> : <Tag color="green">已兑现</Tag>),
            },
          ]}
        />
      </Card>
    </div>
  );
}
