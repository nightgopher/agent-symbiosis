/** PL/GP 分析块:双口径屏(TP·CP3)+ 价格施策/成本偏差 + 分析 */

import { useEffect, useState } from "react";
import { Table } from "antd";
import { apiBlock, type PlgpBlockData } from "../../api.ts";

const wan = (n: number) => `${(n / 10000).toFixed(0)}万`;

export function PlgpBlock({ token }: { token: string }) {
  const [data, setData] = useState<PlgpBlockData | null>(null);

  useEffect(() => {
    apiBlock<PlgpBlockData>(token, "plgp").then(setData).catch(() => {});
  }, [token]);

  return (
    <div className="block">
      <div className="block-head">
        <h2 className="block-title">PL / GP 分析</h2>
        <span className="block-tag">月次 · 价格与利润</span>
        <span className="scope-chip">{data?.scope ?? "…"}</span>
      </div>
      {!data ? (
        <div className="dim">加载中…</div>
      ) : (
        <>
          <div className="panel-card">
            <div className="panel-card-title">GP / GPr · 双口径({data.month})</div>
            <Table
              size="small"
              rowKey="dept"
              dataSource={data.rows}
              pagination={false}
              columns={[
                { title: "部门", dataIndex: "dept" },
                { title: "营收", dataIndex: "revenue", render: (v: number) => wan(v) },
                { title: "成本", dataIndex: "cost", render: (v: number) => wan(v) },
                { title: "毛利", dataIndex: "gp", render: (v: number) => wan(v) },
                { title: "TP 口径", dataIndex: "gpRateTp", render: (v: number) => `${v}%` },
                { title: "CP3 口径", dataIndex: "gpRateCp3", render: (v: number) => `${v}%` },
                { title: "价格施策", dataIndex: "priceEffectWan", render: (v: number) => <span style={{ color: v >= 0 ? "#166534" : "#b42318" }}>{v > 0 ? "+" : ""}{v}万</span> },
                { title: "成本偏差", dataIndex: "costDeviationWan", render: (v: number) => <span style={{ color: v > 0 ? "#92400e" : "#166534" }}>{v > 0 ? "+" : ""}{v}万</span> },
              ]}
            />
          </div>

          <div className="plgp-duo">
            <div className="panel-card">
              <div className="panel-card-title">价格施策效果</div>
              <div className="plgp-list">
                {data.rows.map((r) => (
                  <div key={r.dept} className="plgp-item">
                    <span>{r.dept}</span>
                    <b style={{ color: r.priceEffectWan >= 0 ? "#166534" : "#b42318" }}>{r.priceEffectWan > 0 ? "+" : ""}{r.priceEffectWan}万</b>
                  </div>
                ))}
              </div>
            </div>
            <div className="panel-card">
              <div className="panel-card-title">成本偏差</div>
              <div className="plgp-list">
                {data.rows.map((r) => (
                  <div key={r.dept} className="plgp-item">
                    <span>{r.dept}</span>
                    <b style={{ color: r.costDeviationWan > 0 ? "#92400e" : "#166534" }}>{r.costDeviationWan > 0 ? "+" : ""}{r.costDeviationWan}万</b>
                  </div>
                ))}
              </div>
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
