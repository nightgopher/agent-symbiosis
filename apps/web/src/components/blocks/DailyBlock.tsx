/** 日销售分析块:三信号进度屏 + 分析(赶得上吗 / 趋势还是偶发) */

import { useEffect, useState } from "react";
import type { EChartsOption } from "echarts";
import { Chart } from "../Chart.tsx";
import { apiBlock, type DailyBlockData } from "../../api.ts";
import { BlockShell, statusColor, statusLabel } from "./common.tsx";

const BLUE = "#1d4ed8";
const GRAY = "#b9c0cc";
const wan = (n: number) => `${(n / 10000).toFixed(1)}万`;

export function DailyBlock({ token }: { token: string }) {
  const [data, setData] = useState<DailyBlockData | null>(null);

  useEffect(() => {
    apiBlock<DailyBlockData>(token, "daily").then(setData).catch(() => {});
  }, [token]);

  const trendOption: EChartsOption | null = data
    ? {
        grid: { left: 8, right: 8, top: 28, bottom: 0, containLabel: true },
        tooltip: { trigger: "axis", backgroundColor: "#ffffff", borderColor: "#e2e2e2", textStyle: { color: "#262626", fontSize: 12 } },
        legend: { data: ["营收", "节奏线"], top: 0, right: 0, itemWidth: 14, textStyle: { color: "#5a5d63" } },
        xAxis: { type: "category", data: data.series.map((s) => s.date.slice(5)), axisLine: { lineStyle: { color: "#e1e2e5" } }, axisLabel: { color: "#5a5d63" } },
        yAxis: { type: "value", axisLabel: { color: "#5a5d63", formatter: (v: number) => `${Math.round(v / 10000)}万` }, splitLine: { lineStyle: { color: "#eeeff1" } } },
        series: [
          { name: "营收", type: "line", data: data.series.map((s) => s.revenue), smooth: true, symbolSize: 5, itemStyle: { color: BLUE }, areaStyle: { color: "rgba(29,78,216,0.08)" } },
          { name: "节奏线", type: "line", data: data.series.map((s) => s.target), smooth: true, symbol: "none", lineStyle: { type: "dashed", color: GRAY }, itemStyle: { color: GRAY } },
        ],
      }
    : null;

  return (
    <BlockShell title="日销售分析" tag="日次 · BBB 进度" analysis={data?.analysis ?? []}>
      {!data ? (
        <div className="dim">加载中…</div>
      ) : (
        <>
          {/* 三信号进度屏 */}
          <div className="signals">
            {data.signals.map((s) => (
              <div key={s.name} className="signal-card" style={{ borderTopColor: statusColor(s.status) }}>
                <div className="signal-name">
                  {s.name}
                  <span className="signal-status" style={{ color: statusColor(s.status) }}>{statusLabel(s.status)}</span>
                </div>
                <div className="signal-headline" style={{ color: statusColor(s.status) }}>{s.headline}</div>
                <div className="signal-detail dim">{s.detail}</div>
              </div>
            ))}
          </div>
          <div className="panel-card">
            <div className="panel-card-title">日累计 vs 节奏线(近 7 日)</div>
            {trendOption && <Chart option={trendOption} height={230} />}
          </div>
          {data.today && (
            <div className="panel-card">
              <div className="panel-card-title">当日分品类</div>
              <div className="cat-row-wrap">
                {data.today.byCategory.map((c) => (
                  <div key={c.category} className="cat-row">
                    <span>{c.category}</span>
                    <span className="mono">{wan(c.revenue)}</span>
                    <span className="dim">/ {wan(c.target)}</span>
                    <span className="mono" style={{ color: c.revenue >= c.target ? "#166534" : "#b42318" }}>
                      {Math.round((c.revenue / c.target) * 1000) / 10}%
                    </span>
                  </div>
                ))}
              </div>
            </div>
          )}
        </>
      )}
    </BlockShell>
  );
}
