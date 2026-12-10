/**
 * 轻量 ECharts 挂载组件:直连 echarts v6,不经过类型滞后的包装层。
 * StrictMode 双挂载安全(init 同容器复用实例),容器尺寸变化自动 resize。
 */

import { useEffect, useRef } from "react";
import * as echarts from "echarts";
import type { EChartsOption } from "echarts";

export function Chart({ option, height = 240 }: { option: EChartsOption; height?: number }) {
  const divRef = useRef<HTMLDivElement>(null);
  const chartRef = useRef<echarts.ECharts | null>(null);

  useEffect(() => {
    const div = divRef.current;
    if (!div) return;
    chartRef.current ??= echarts.init(div);
    const chart = chartRef.current;
    chart.setOption(option, true);
    const ro = new ResizeObserver(() => chart.resize());
    ro.observe(div);
    return () => ro.disconnect();
  }, [option]);

  return <div ref={divRef} style={{ height }} />;
}
