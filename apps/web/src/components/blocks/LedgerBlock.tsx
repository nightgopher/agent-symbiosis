/** 对策台账块:承诺与兑现(记忆外置的权威存储) */

import { useEffect, useState } from "react";
import { Table, Tag } from "antd";
import { apiBlock, type LedgerBlockData } from "../../api.ts";

export function LedgerBlock({ token }: { token: string }) {
  const [data, setData] = useState<LedgerBlockData | null>(null);

  useEffect(() => {
    apiBlock<LedgerBlockData>(token, "ledger").then(setData).catch(() => {});
  }, [token]);

  return (
    <div className="block">
      <div className="block-head">
        <h2 className="block-title">对策台账</h2>
        <span className="block-tag">承诺与兑现</span>
        <span className="scope-chip">{data?.scope ?? "…"}</span>
        <span className="dim">记忆外置:不依赖会话,换人可查;写入走「问一问」让智能体登记</span>
      </div>
      {!data ? (
        <div className="dim">加载中…</div>
      ) : (
        <div className="panel-card">
          <Table
            size="small"
            rowKey="id"
            dataSource={data.entries}
            pagination={{ pageSize: 8 }}
            columns={[
              { title: "ID", dataIndex: "id", width: 80 },
              { title: "部门", dataIndex: "dept", width: 80 },
              { title: "负责人", dataIndex: "owner", width: 90 },
              { title: "承诺", dataIndex: "commitment" },
              { title: "登记日", dataIndex: "createdAt", width: 100 },
              { title: "截止", dataIndex: "due", width: 110 },
              {
                title: "状态",
                dataIndex: "status",
                width: 90,
                render: (v: string) => (v === "open" ? <Tag color="orange">未兑现</Tag> : <Tag color="green">已兑现</Tag>),
              },
            ]}
          />
        </div>
      )}
    </div>
  );
}
