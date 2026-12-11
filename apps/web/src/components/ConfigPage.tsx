/**
 * 配置页:角色 × 工具矩阵(参谋部专属)。
 * 对应架构图"能力块可增删"的可视化:勾选即该角色会话可用的工具,
 * 保存后受影响角色的对话会话按新矩阵重建,全程留审计。
 */

import { useEffect, useMemo, useRef, useState } from "react";
import { Switch, Table, Button, Modal } from "antd";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import { ROLES, ROLE_LABELS, TOOL_LABELS, type Role, type RoleToolMatrix, type ToolId } from "@shared/index";
import { apiConfigSkills, apiConfigTools, apiPutConfigSkills, apiPutConfigTools, type SkillDefDTO, type ToolConfigChange } from "../api.ts";

type SkillMatrix = Record<Role, string[]>;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** 不信任接口响应：缺失角色或未知技能时禁止编辑和保存，避免把损坏数据写回。 */
function parseSkillMatrix(value: unknown, known: Set<string>): SkillMatrix {
  if (!isRecord(value)) throw new Error("技能矩阵格式无效");
  const matrix = {} as SkillMatrix;
  for (const role of ROLES) {
    const list = value[role];
    if (!Array.isArray(list) || list.some((name) => typeof name !== "string" || !known.has(name))) {
      throw new Error(`角色 ${ROLE_LABELS[role]} 的技能矩阵无效`);
    }
    if (new Set(list).size !== list.length) throw new Error(`角色 ${ROLE_LABELS[role]} 的技能重复`);
    matrix[role] = [...list];
  }
  return matrix;
}

function parseSkillResponse(value: unknown): { skills: SkillDefDTO[]; matrix: SkillMatrix; defaults: SkillMatrix } {
  if (!isRecord(value) || !Array.isArray(value.skills)) throw new Error("技能列表格式无效");
  const skills: SkillDefDTO[] = value.skills.map((skill: unknown) => {
    if (!isRecord(skill) || typeof skill.name !== "string" || !skill.name.trim() ||
        typeof skill.description !== "string" || !skill.description.trim() ||
        typeof skill.body !== "string" || !skill.body.trim()) {
      throw new Error("技能定义或正文格式无效");
    }
    return { name: skill.name, description: skill.description, body: skill.body };
  });
  const known = new Set(skills.map((skill) => skill.name));
  if (known.size !== skills.length) throw new Error("技能名称重复");
  return { skills, matrix: parseSkillMatrix(value.matrix, known), defaults: parseSkillMatrix(value.defaults, known) };
}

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
  const [skillMatrix, setSkillMatrix] = useState<SkillMatrix | null>(null);
  const [savedSkillMatrix, setSavedSkillMatrix] = useState<SkillMatrix | null>(null);
  const [skillDefaults, setSkillDefaults] = useState<SkillMatrix | null>(null);
  const [skillDefs, setSkillDefs] = useState<SkillDefDTO[]>([]);
  const [viewSkill, setViewSkill] = useState<SkillDefDTO | null>(null);
  const [loadingSkills, setLoadingSkills] = useState(true);
  const [skillLoadError, setSkillLoadError] = useState("");
  const [skillReload, setSkillReload] = useState(0);
  const skillRequestId = useRef(0);
  const [savingSkills, setSavingSkills] = useState(false);
  const [skillNote, setSkillNote] = useState<{ kind: "ok" | "err"; text: string } | null>(null);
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

  useEffect(() => {
    const requestId = ++skillRequestId.current;
    setLoadingSkills(true);
    setSavingSkills(false);
    setSkillLoadError("");
    setSkillNote(null);
    setSkillMatrix(null);
    setSavedSkillMatrix(null);
    setSkillDefaults(null);
    setSkillDefs([]);
    setViewSkill(null);
    apiConfigSkills(token)
      .then((response) => {
        const parsed = parseSkillResponse(response);
        if (skillRequestId.current !== requestId) return;
        setSkillDefs(parsed.skills);
        setSkillMatrix(parsed.matrix);
        setSavedSkillMatrix(parsed.matrix);
        setSkillDefaults(parsed.defaults);
      })
      .catch((error: unknown) => {
        if (skillRequestId.current !== requestId) return;
        setSkillLoadError(error instanceof Error ? error.message : String(error));
      })
      .finally(() => {
        if (skillRequestId.current === requestId) setLoadingSkills(false);
      });
    return () => {
      if (skillRequestId.current === requestId) skillRequestId.current++;
    };
  }, [token, skillReload]);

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
      setNote("✅ 已保存：当前回答结束后，下次提问按新配置生效；变更已入审计日志");
    } catch (e) {
      setNote(`❌ ${e instanceof Error ? e.message : e}`);
    } finally {
      setSaving(false);
    }
  }

  const changedSkillRoles = skillMatrix && savedSkillMatrix
    ? ROLES.filter((role) => JSON.stringify([...skillMatrix[role]].sort()) !== JSON.stringify([...savedSkillMatrix[role]].sort()))
    : [];

  function toggleSkill(role: Role, name: string, on: boolean) {
    setSkillMatrix((current) => {
      if (!current) return current;
      const selected = new Set(current[role]);
      if (on) selected.add(name);
      else selected.delete(name);
      return { ...current, [role]: [...selected] };
    });
    setSkillNote(null);
  }

  async function saveSkills() {
    if (!skillMatrix || !savedSkillMatrix || savingSkills || changedSkillRoles.length === 0) return;
    const requestId = skillRequestId.current;
    const changes = changedSkillRoles.map((role) => ({ role, skills: [...skillMatrix[role]] }));
    setSavingSkills(true);
    setSkillNote(null);
    try {
      const res = await apiPutConfigSkills(token, changes);
      if (res.ok !== true) throw new Error("服务端未确认保存");
      const matrix = parseSkillMatrix(res.matrix, new Set(skillDefs.map((def) => def.name)));
      for (const change of changes) {
        if (JSON.stringify([...matrix[change.role]].sort()) !== JSON.stringify([...change.skills].sort())) {
          throw new Error(`返回的${ROLE_LABELS[change.role]}技能与提交内容不一致`);
        }
      }
      if (skillRequestId.current !== requestId) return;
      setSkillMatrix(matrix);
      setSavedSkillMatrix(matrix);
      setSkillNote({ kind: "ok", text: "技能矩阵已保存，当前回答结束后，下次提问按新配置生效" });
    } catch (error) {
      if (skillRequestId.current !== requestId) return;
      setSkillNote({
        kind: "err",
        text: `保存未确认：${error instanceof Error ? error.message : String(error)}。可重试保存或重新加载核对。`,
      });
    } finally {
      if (skillRequestId.current === requestId) setSavingSkills(false);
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
        <span className="block-tag">工具与 Skill</span>
        <span className="dim">分别配置各角色可用的工具和方法论；配置变更留有审计。</span>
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
                  disabled={saving}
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
        <Button onClick={() => void resetDefaults()} disabled={saving || !defaults}>
          恢复默认矩阵
        </Button>
        {note && <span className={note.startsWith("✅") ? "ok" : "err"}>{note}</span>}
      </div>

      <div className="panel-card">
        <div className="panel-card-title">技能矩阵 · 角色可获得的方法论剧本</div>
        <p className="dim">对话按需读取该角色启用的技能正文；工具可用性与数据范围仍由工具矩阵和角色权限独立决定。</p>
        {loadingSkills ? (
          <div className="dim">正在加载技能配置…</div>
        ) : skillLoadError ? (
          <div role="alert" className="err">
            技能配置加载失败：{skillLoadError}{" "}
            <Button size="small" onClick={() => setSkillReload((n) => n + 1)}>重试</Button>
          </div>
        ) : skillDefs.length === 0 ? (
          <div className="dim">没有可用的技能包，请检查服务端技能目录和日志。</div>
        ) : (
          <Table
            size="middle"
            rowKey="name"
            pagination={false}
            dataSource={skillDefs}
            columns={[
              { title: "技能", dataIndex: "name", className: "mono" },
              { title: "用途", dataIndex: "description" },
              {
                title: "正文",
                render: (_: unknown, row: SkillDefDTO) => (
                  <Button type="link" size="small" onClick={() => setViewSkill(row)}>查看内容</Button>
                ),
              },
              ...ROLES.map((r) => ({
                title: ROLE_LABELS[r],
                render: (_: unknown, row: SkillDefDTO) => (
                  <Switch
                    size="small"
                    aria-label={`${ROLE_LABELS[r]}：${row.name}`}
                    checked={skillMatrix?.[r].includes(row.name) ?? false}
                    disabled={savingSkills || !skillMatrix}
                    onChange={(on: boolean) => toggleSkill(r, row.name, on)}
                  />
                ),
              })),
            ]}
          />
        )}
        <div className="config-actions" style={{ marginTop: 10 }}>
          <Button
            type="primary"
            onClick={() => void saveSkills()}
            disabled={loadingSkills || savingSkills || !skillMatrix || changedSkillRoles.length === 0}
          >
            {savingSkills ? "保存中…" : `保存技能变更(${changedSkillRoles.length} 个角色)`}
          </Button>
          <Button
            disabled={loadingSkills || savingSkills || !skillMatrix || !skillDefaults}
            onClick={() => {
              if (!skillDefaults) return;
              setSkillMatrix(structuredClone(skillDefaults));
              setSkillNote(null);
            }}
          >
            恢复技能默认（待保存）
          </Button>
          {skillNote && <span role="status" className={skillNote.kind}>{skillNote.text}</span>}
          {skillNote?.kind === "err" && (
            <Button disabled={savingSkills} onClick={() => setSkillReload((n) => n + 1)}>重新加载核对</Button>
          )}
        </div>
      </div>

      <Modal
        title={viewSkill ? `技能正文 · ${viewSkill.name}` : "技能正文"}
        open={viewSkill !== null}
        onCancel={() => setViewSkill(null)}
        footer={<Button onClick={() => setViewSkill(null)}>关闭</Button>}
        width={720}
      >
        <p className="dim">以下为服务启动时加载的 SKILL.md 正文。文件变更后，重启服务可更新预览。</p>
        <div style={{ maxHeight: "60vh", overflowY: "auto", lineHeight: 1.7 }}>
          <ReactMarkdown remarkPlugins={[remarkGfm]}>{viewSkill?.body ?? ""}</ReactMarkdown>
        </div>
      </Modal>

      <div className="panel-card">
        <div className="panel-card-title">生效机制(教学点)</div>
        <ul className="block-analysis-list">
          <li>保存后，当前回答结束；下次提问按新配置重建会话。工具权限撤销会在下一次工具执行时检查。</li>
          <li>新增一个能力块 = 服务端注册新工具 + 这里勾给角色;中央调度逻辑零改动。</li>
          <li>每次变更写入审计日志(who/when/矩阵),与工具调用同一套审计。</li>
        </ul>
      </div>
    </div>
  );
}
