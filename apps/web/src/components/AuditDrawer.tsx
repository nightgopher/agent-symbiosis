import { useEffect, useState } from "react";
import { Drawer, Table, Tag } from "antd";
import { apiAudit, type AuditRow } from "../api.ts";

export function AuditDrawer({ open, onClose, token }: { open: boolean; onClose: () => void; token: string }) {
  const [rows, setRows] = useState<AuditRow[]>([]);

  useEffect(() => {
    if (open) {
      apiAudit(token)
        .then((r) => setRows([...r.records].reverse()))
        .catch(() => setRows([]));
    }
  }, [open, token]);

  return (
    <Drawer title="审计日志 · 我的工具调用" placement="right" width={560} open={open} onClose={onClose}>
      <Table<AuditRow>
        size="small"
        rowKey="ts"
        dataSource={rows}
        pagination={{ pageSize: 12 }}
        columns={[
          { title: "时间", dataIndex: "ts", width: 90, render: (v: string) => new Date(v).toLocaleTimeString() },
          { title: "块", dataIndex: "tool", width: 110 },
          {
            title: "结果",
            dataIndex: "ok",
            width: 70,
            render: (v: boolean) => (v ? <Tag color="green">成功</Tag> : <Tag color="red">拒绝</Tag>),
          },
          { title: "耗时", dataIndex: "durationMs", width: 80, render: (v: number) => `${v}ms` },
          { title: "摘要", dataIndex: "summary", ellipsis: true },
        ]}
      />
    </Drawer>
  );
}
