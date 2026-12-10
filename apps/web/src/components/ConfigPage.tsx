/**
 * 配置页:角色 × 工具矩阵(参谋部专属)。
 * 对应架构图"能力块可增删"的可视化:勾选即该角色会话可用的工具,
 * 保存后受影响角色的对话会话按新矩阵重建,全程留审计。
 */

import { useEffect, useMemo, useState } from "react";
import { Switch, Table, Button } from "antd";
import { ROLES, ROLE_LABELS, TOOL_LABELS, type Role, type RoleToolMatrix, type ToolId } from "@shared/index";
import { apiConfigTools, apiPutConfigTools, type ToolConfigChange } from "../api.ts";

export function ConfigPage({
  token,
  matrix,
  onMatrixChange,
}: {
  token: string;
  matrix: RoleToolMatrix;
  onMatrixChange: (m: RoleToolMatrix) => void;
}) {
  const [draft, setDraft] = useState<RoleToolMatrix>(matrix);
  const [defaults, setDefaults] = useState<RoleToolMatrix | null>(null);
  const [saving, setSaving] = useState(false);
  const [note, setNote] = useState("");

  useEffect(() => {
    setDraft(matrix);
  }, [matrix]);

  useEffect(() => {
    apiConfigTools(token)
      .then((d: { defaults: RoleToolMatrix }) => setDefaults(d.defaults))
      .catch(() => {});
  }, [token]);

  const toolIds = useMemo(() => Object.keys(TOOL_LABELS) as ToolId[], []);

  const isEnabled = (role: Role, tool: ToolId) => (draft[role] ?? []).includes(tool);

  function toggle(role: Role, tool: ToolId, on: boolean) {
    setDraft((d) => {
      const cur = new Set(d[role] ?? []);
      if (on) cur.add(tool);
      else cur.delete(tool);
      return { ...d, [role]: [...cur] };
    });
    setNote("");
  }

  const changedRoles = ROLES.filter(
    (r) => JSON.stringify([...(draft[r] ?? [])].sort()) !== JSON.stringify([...(matrix[r] ?? [])].sort()),
  );

  async function saveAll() {
    const changes: ToolConfigChange[] = changedRoles.map((r) => ({ role: r, tools: draft[r] ?? [] }));
    if (changes.length === 0) return;
    setSaving(true);
    setNote("");
    try {
      const res = await apiPutConfigTools(token, changes);
      onMatrixChange(res.matrix);
      setNote("✅ 已保存:变更角色的对话会话已按新矩阵重建,变更已入审计日志");
    } catch (e) {
      setNote(`❌ ${e instanceof Error ? e.message : e}`);
    } finally {
      setSaving(false);
    }
  }

  async function resetDefaults() {
    if (!defaults) return;
    setSaving(true);
    setNote("");
    try {
      const changes = ROLES.map((r) => ({ role: r, tools: defaults[r] ?? [] }));
      const res = await apiPutConfigTools(token, changes);
      onMatrixChange(res.matrix);
      setNote("✅ 已恢复默认矩阵");
    } catch (e) {
      setNote(`❌ ${e instanceof Error ? e.message : e}`);
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="block">
      <div className="block-head">
        <h2 className="block-title">配置</h2>
        <span className="block-tag">角色 × 工具矩阵</span>
        <span className="dim">勾选即该角色对话可用的能力块;保存后立即生效,全程留审计。</span>
      </div>

      <div className="panel-card">
        <Table
          size="middle"
          rowKey="tool"
          pagination={false}
          dataSource={toolIds.map((t) => ({ tool: t, label: TOOL_LABELS[t] }))}
          columns={[
            { title: "能力块", dataIndex: "label" },
            { title: "工具 ID", dataIndex: "tool", className: "mono dim" },
            ...ROLES.map((r) => ({
              title: ROLE_LABELS[r],
              render: (_: unknown, row: { tool: ToolId }) => (
                <Switch
                  size="small"
                  checked={isEnabled(r, row.tool)}
                  onChange={(on) => toggle(r, row.tool, on)}
                />
              ),
            })),
          ]}
        />
      </div>

      <div className="config-actions">
        <Button type="primary" onClick={() => void saveAll()} disabled={saving || changedRoles.length === 0}>
          {saving ? "保存中…" : `保存变更(${changedRoles.length} 个角色)`}
        </Button>
        <Button onClick={() => void resetDefaults()} disabled={saving}>
          恢复默认矩阵
        </Button>
        {note && <span className={note.startsWith("✅") ? "ok" : "err"}>{note}</span>}
      </div>

      <div className="panel-card">
        <div className="panel-card-title">生效机制(教学点)</div>
        <ul className="block-analysis-list">
          <li>保存后,该角色的在途对话会话立即失效,下次提问按新矩阵重建会话——工具集变更不需要改中央代码。</li>
          <li>新增一个能力块 = 服务端注册新工具 + 这里勾给角色;中央调度逻辑零改动。</li>
          <li>每次变更写入审计日志(who/when/矩阵),与工具调用同一套审计。</li>
        </ul>
      </div>
    </div>
  );
}
