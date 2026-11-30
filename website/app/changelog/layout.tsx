import type { Metadata } from "next";
import { releaseData } from "../site-data.generated";

const pageUrl = "https://anrans.github.io/godot_for_minigame/changelog/";

export const metadata: Metadata = {
  title: `更新日志与性能 Benchmark - Godot Mini Game v${releaseData.pluginVersion}`,
  description:
    "Godot Mini Game 版本更新日志与 v0.3.4 实测性能 Benchmark：微信开发者工具、抖音开发者工具、Godot 4.6.3 导出器与运行时对比数据。",
  alternates: { canonical: pageUrl },
  openGraph: {
    url: pageUrl,
    title: `Godot Mini Game 更新日志 · v${releaseData.pluginVersion} Benchmark`,
    description: "版本演进记录与微信、抖音双开发者工具多轮实测性能报告。",
  },
};

export default function ChangelogLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  return children;
}
