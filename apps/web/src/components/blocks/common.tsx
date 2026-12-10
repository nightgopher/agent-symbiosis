/**
 * 块公共外壳:标题栏(块名 + 节奏标签)+ 内容 + 「分析」栏。
 * 对应架构图里每个块的「界面生成」+「分析」两栏。
 */

import type { ReactNode } from "react";

export function BlockShell({
  title,
  tag,
  children,
  analysis,
}: {
  title: string;
  tag: string;
  children: ReactNode;
  analysis: string[];
}) {
  return (
    <div className="block">
      <div className="block-head">
        <h2 className="block-title">{title}</h2>
        <span className="block-tag">{tag}</span>
      </div>
      <div className="block-ui">
        <div className="block-ui-label">界面生成</div>
        {children}
      </div>
      <div className="block-analysis">
        <div className="block-ui-label">分析</div>
        <ul className="block-analysis-list">
          {analysis.map((a, i) => (
            <li key={i}>{a}</li>
          ))}
        </ul>
      </div>
    </div>
  );
}

export function statusColor(status: "good" | "warn" | "risk"): string {
  return status === "good" ? "#166534" : status === "warn" ? "#92400e" : "#b42318";
}

export function statusLabel(status: "good" | "warn" | "risk"): string {
  return status === "good" ? "正常" : status === "warn" ? "临界" : "风险";
}
