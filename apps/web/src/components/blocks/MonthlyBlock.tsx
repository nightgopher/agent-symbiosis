/** 月销售分析块:四步复盘屏(差多少 → 为什么 → 谁补 → 补了吗)+ 分析 */

import { useEffect, useState } from "react";
import { Table, Tag } from "antd";
import { apiBlock, type MonthlyBlockData } from "../../api.ts";

const wan = (n: number) => `${(n / 10000).toFixed(0)}万`;

const STEPS = ["① 差多少", "② 为什么", "③ 谁补", "④ 补了吗"] as const;

export function MonthlyBlock({ token }: { token: string }) {
  const [data, setData] = useState<MonthlyBlockData | null>(null);

  useEffect(() => {
    apiBlock<MonthlyBlockData>(token, "monthly").then(setData).catch(() => {});
  }, [token]);

  return (
    <div className="block">
      <div className="block-head">
        <h2 className="block-title">月销售分析</h2>
        <span className="block-tag">月次 · 累计达成</span>
        <span className="scope-chip">{data?.scope ?? "…"}</span>
      </div>
      {!data ? (
        <div className="dim">加载中…</div>
      ) : (
        <>
          {/* 四步复盘 */}
          <div className="steps">
            <div className="step-card">
              <div className="step-no">{STEPS[0]}</div>
              <div className="step-big" style={{ color: data.steps.total.gap >= 0 ? "#166534" : "#b42318" }}>
                {data.steps.total.achPct}%
              </div>
              <div className="dim">营收 {wan(data.steps.total.revenue)} / 目标 {wan(data.steps.total.target)}</div>
              <div className="step-gap">缺口 <b style={{ color: data.steps.total.gap >= 0 ? "#166534" : "#b42318" }}>{wan(data.steps.total.gap)}</b></div>
            </div>
            <div className="step-card">
              <div className="step-no">{STEPS[1]}</div>
              <div className="step-why">最大欠账品类</div>
              <div className="step-why-val">{data.steps.why.worstCategory}</div>
              <div className="dim">最弱部门:{data.steps.why.worstDept}</div>
            </div>
            <div className="step-card">
              <div className="step-no">{STEPS[2]}</div>
              <div className="step-why">在途承诺 {data.steps.who.length} 条</div>
              <div className="step-who">
                {data.steps.who.length === 0 ? (
                  <span className="dim">暂无——需先在台账登记对策</span>
                ) : (
                  data.steps.who.slice(0, 3).map((e) => (
                    <div key={e.id} className="step-who-row">
                      {e.dept}·{e.owner}:{e.commitment.slice(0, 18)}…
                    </div>
                  ))
                )}
              </div>
            </div>
            <div className="step-card">
              <div className="step-no">{STEPS[3]}</div>
              <div className="step-why">已兑现 {data.steps.doneCount} 条</div>
              <div className="dim">按台账截止日逐条跟踪,未兑现的进日例会</div>
            </div>
          </div>

          {/* 为什么的下钻:品类缺口 */}
          <div className="panel-card">
            <div className="panel-card-title">缺口按品类归因</div>
            <div className="cat-row-wrap">
              {data.steps.byCategory.map((c) => (
                <div key={c.category} className="cat-row">
                  <span>{c.category}</span>
                  <span className="mono">{wan(c.revenue)}</span>
                  <span className="dim">/ {wan(c.target)}</span>
                  <span className="mono" style={{ color: c.gap >= 0 ? "#166534" : "#b42318" }}>
                    {c.gap >= 0 ? "+" : ""}
                    {wan(c.gap)}
                  </span>
                </div>
              ))}
            </div>
          </div>

          <div className="panel-card">
            <div className="panel-card-title">分部门明细</div>
            <Table
              size="small"
              rowKey="dept"
              dataSource={data.steps.byDept}
              pagination={false}
              columns={[
                { title: "部门", dataIndex: "dept" },
                { title: "营收", dataIndex: "revenue", render: (v: number) => wan(v) },
                { title: "目标", dataIndex: "target", render: (v: number) => wan(v) },
                { title: "缺口", dataIndex: "gap", render: (v: number) => <span style={{ color: v >= 0 ? "#166534" : "#b42318" }}>{wan(v)}</span> },
                { title: "达成", dataIndex: "achPct", render: (v: number) => `${v}%` },
              ]}
            />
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
