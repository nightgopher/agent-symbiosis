/** 宏观经济·外部块:先行指标屏 + 分析(外部归因 / 兑现率的先验) */

import { useEffect, useState } from "react";
import { Tag } from "antd";
import { apiBlock, type MacroBlockData } from "../../api.ts";

export function MacroBlock({ token }: { token: string }) {
  const [data, setData] = useState<MacroBlockData | null>(null);

  useEffect(() => {
    apiBlock<MacroBlockData>(token, "macro").then(setData).catch(() => {});
  }, [token]);

  return (
    <div className="block">
      <div className="block-head">
        <h2 className="block-title">宏观经济 · 外部</h2>
        <span className="block-tag">月 / 季 · 环境变量</span>
      </div>
      {!data ? (
        <div className="dim">加载中…</div>
      ) : (
        <>
          <div className="panel-card">
            <div className="panel-card-title">先行指标</div>
            <div className="macro-list">
              {data.indicators.map((m) => (
                <div key={m.indicator} className="macro-row">
                  <span className="macro-name">{m.indicator}</span>
                  <span className="macro-value mono">{m.value}</span>
                  <span className="dim">{m.yoy}</span>
                  <Tag color={m.trend.includes("上行") || m.trend.includes("拖累") ? "red" : "green"}>{m.trend}</Tag>
                </div>
              ))}
            </div>
          </div>

          <div className="block-analysis">
            <div className="block-ui-label">分析</div>
            <ul className="block-analysis-list">
              {data.analysis.map((a, i) => (
                <li key={i}>{a}</li>
              ))}
            </ul>
          </div>
        </>
      )}
    </div>
  );
}
