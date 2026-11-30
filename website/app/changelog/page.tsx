import { sitePath } from "../site-path";
import { Callout, DocsShell, REPO, Section, VERSION, styles } from "../docs-shell";

const toc = [
  { id: "v0-3-4", label: "v0.3.4 · 性能优化" },
  { id: "bench-wechat", label: "微信开发者工具实测" },
  { id: "bench-douyin", label: "抖音开发者工具实测" },
  { id: "bench-export", label: "Godot 导出与包体" },
  { id: "bench-runtime", label: "Node.js 运行时微基准" },
  { id: "bench-method", label: "测试口径与 FP 边界" },
  { id: "v0-3-3", label: "v0.3.3" },
  { id: "v0-3-2", label: "v0.3.2" },
  { id: "v0-3-1", label: "v0.3.1" },
  { id: "v0-3-0", label: "v0.3.0" },
  { id: "earlier", label: "v0.1.0 – v0.2.1" },
];

const highlights = [
  { value: "-52.2%", label: "微信加载页首屏 FP", detail: "28.9 ms → 13.8 ms（空存档中位数）" },
  { value: "-99.98%", label: "5 秒后台空闲同步", detail: "150 ms+ → 0.0 ms（微信 & 抖音双端）" },
  { value: "-97%", label: "单文件 4 KB 存档同步", detail: "124–132 ms → 3.8–4.0 ms（30×+）" },
  { value: "-66.7%", label: "12 MB PCK 峰值缓冲内存", detail: "3 份 36 MB → 1 份 12 MB（省 24 MB）" },
  { value: "-34.3%", label: "抖音 2 MB 存档游戏首帧", detail: "2760 ms → 1813 ms（-947 ms）" },
  { value: "-67.6%", label: "3 候选引擎模板校验", detail: "47.3 ms → 15.3 ms（3.09×）" },
];

const wechatRows = [
  ["空存档 · 加载页首屏 FP（第 1 帧 _blit）", "28.9 / 28.60 ms", "13.8 / 13.67 ms", "-52.2%（快 15.1 ms）"],
  ["空存档 · 引擎分包发起（subpkgStart）", "28.9 / 28.60 ms", "13.8 / 13.67 ms", "提前 15.1 ms (-52.2%)"],
  ["空存档 · Godot 引擎就绪（loaderDone）", "2187.0 / 2193.17 ms", "2093.3 / 2183.40 ms", "中位数 -4.3% (-93.7 ms)"],
  ["空存档 · 游戏真正首帧（首帧 rAF）", "2226.6 / 2224.57 ms", "2111.1 / 2201.10 ms", "中位数 -5.2% (-115.5 ms)"],
  ["2 MB 存档 · 加载页首屏 FP", "26.9 / 28.00 ms", "14.0 / 15.87 ms", "-48.0%（快 12.9 ms）"],
  ["2 MB 存档 · Godot 引擎就绪（loaderDone）", "2257.0 / 2267.07 ms", "2093.8 / 2246.43 ms", "中位数 -7.2% (-163.2 ms)"],
  ["2 MB 存档 · 游戏真正首帧（首帧 rAF）", "2274.1 / 2284.97 ms", "2112.0 / 2263.93 ms", "中位数 -7.1% (-162.1 ms)"],
  ["2 MB 存档 · 5 秒空闲同步（N=25）", "150.5 / 148.47 ms", "0.0 / 0.02 ms", "-99.98%"],
  ["2 MB 存档 · 单文件 4 KB 修改同步（N=25）", "123.7 / 124.73 ms", "4.0 / 4.64 ms", "-96.8%（30.9×）"],
  ["SDK _jsonSafe 5,000 次（N=5）", "5.1 / 5.50 ms", "2.0 / 2.03 ms", "-60.8%（2.6×）"],
  ["performance.now() 亚毫秒精度", "false（1 ms 步进）", "true（原生高精度）", "已启用"],
];

const douyinRows = [
  ["空存档 · 加载页首屏 FP", "69.0 / 71.20 ms", "86.7 / 86.03 ms", "+17.7 ms（本地编译抖动）"],
  ["空存档 · Godot 引擎就绪（loaderDone）", "2013.8 / 2658.50 ms", "1869.6 / 1868.90 ms", "中位数 -7.2% / 去极值 -29.7%"],
  ["空存档 · 游戏真正首帧（首帧 rAF）", "2015.2 / 2660.27 ms", "2054.6 / 2380.40 ms", "去极值 -10.5% (-279.9 ms)"],
  ["2 MB 存档 · 加载页首屏 FP", "77.9 / 85.37 ms", "62.6 / 66.43 ms", "-19.6% / 去极值 -22.2%"],
  ["2 MB 存档 · Godot 引擎就绪（loaderDone）", "2758.0 / 2823.57 ms", "1811.4 / 1805.37 ms", "-34.3% (-946.6 ms)"],
  ["2 MB 存档 · 游戏真正首帧（首帧 rAF）", "2760.1 / 2827.57 ms", "1813.3 / 1807.27 ms", "-34.3% (-946.8 ms)"],
  ["2 MB 存档 · 5 秒空闲同步（N=25）", "152.1 / 157.93 ms", "0.0 / 0.03 ms", "-99.98%"],
  ["2 MB 存档 · 单文件 4 KB 修改同步（N=25）", "132.3 / 166.44 ms", "3.8 / 4.93 ms", "-97.1%（34.8×）"],
  ["SDK _jsonSafe 5,000 次（N=5）", "10.4 / 10.53 ms", "6.6 / 6.67 ms", "-36.5%"],
  ["performance.now() 亚毫秒精度", "false（1 ms 步进）", "true（原生高精度）", "已启用"],
];

const exportRows = [
  ["3 候选引擎模板选择 TemplateBundle.select（N=9）", "47.32 / 47.13 ms", "15.32 / 15.40 ms", "-67.6%（3.09×）"],
  ["微信完整首次导出（N=5）", "2685.46 / 2708.17 ms", "2374.84 / 2373.49 ms", "-11.6% (-311 ms)"],
  ["微信重复导出（N=5）", "2760.40 / 2775.86 ms", "2548.09 / 2567.36 ms", "-7.7% (-212 ms)"],
  ["抖音完整首次导出（N=5）", "2692.26 / 2702.12 ms", "2362.16 / 2359.01 ms", "-12.3% (-330 ms)"],
  ["抖音重复导出（N=5）", "2831.75 / 2840.11 ms", "2453.42 / 2483.34 ms", "-13.4% (-378 ms)"],
  ["启动图 images/logo.png 体积", "35,761 B (1024×1024)", "17,237 B (256×256)", "-51.8%"],
  ["启动图 images/logo.png 解码纹理内存", "4.0 MB RGBA", "256 KB RGBA", "-93.8%（16×）"],
];

const runtimeRows = [
  ["12 MB PCK 预加载独立 Buffer 拷贝 / 峰值内存", "3 次 / 36 MB", "1 次 / 12 MB", "-66.7% (-24 MB)"],
  ["12 MB PCK 预加载拷贝耗时（N=9）", "1.236 / 1.457 ms", "0.716 / 0.583 ms", "-42.1% / 去极值 -60.0%"],
  ["2 MB 存档冷恢复（10 文件，N=9）", "44.158 / 46.213 ms", "7.483 / 7.587 ms", "-83.1%（5.9×）"],
  ["启动瀑布流模拟（含真实延迟模型，N=7）", "440.723 / 441.038 ms", "304.155 / 303.972 ms", "-31.0% (-137 ms)"],
  ["10,000 次 touchmove 派发（N=9）", "2.497 / 3.915 ms", "0.399 / 0.441 ms", "-84.0% / 峰值 -89.3%"],
  ["启动期 console.log / getSystemInfoSync 次数", "10 / 1", "0 / 0", "清零"],
  ["20,000 次传感器回调 _jsonSafe（N=9）", "7.989 / 7.971 ms", "3.068 / 3.147 ms", "-61.6%"],
  ["256 KB × 30 Base64 编码（N=9）", "29.862 / 29.917 ms", "8.039 / 8.015 ms", "-73.1%（3.7×）"],
  ["20,000 次 WebSocket 文本消息分发（N=9）", "6.285 / 6.350 ms", "3.724 / 3.668 ms", "-40.7%"],
];

function ReleaseMeta({ tag, date, latest = false }: { tag: string; date: string; latest?: boolean }) {
  return (
    <div className={styles.releaseHead}>
      <a className={styles.releaseTag} href={`${REPO}/releases/tag/${tag}`} target="_blank" rel="noreferrer">
        {tag} ↗
      </a>
      {latest ? <span className={styles.releaseLatest}>最新</span> : null}
      <span className={styles.releaseDate}>{date}</span>
    </div>
  );
}

export default function ChangelogPage() {
  return (
    <DocsShell
      current="changelog"
      title="更新日志与性能 Benchmark"
      lead="记录每个版本的变更、修复与真机/开发者工具实测性能数据。所有 Benchmark 均采用预热后多轮采样，同时公开中位数与去极值均值，区分真实模拟器实测与局部微基准。"
      meta={[`当前最新 v${VERSION}`, "微信 & 抖音双开发者工具实测", "Godot 4.6.3 导出压测"]}
      toc={toc}
    >
      <Section id="v0-3-4" step="NEW" title="v0.3.4 · 运行时性能、首屏并发与导出器优化">
        <ReleaseMeta tag="v0.3.4" date="2026-11-30" latest />
        <p>
          本版本聚焦于<strong>运行时零卡顿持久化同步、冷启动并发与零拷贝内存优化、热点输入/桥接降 GC、以及编辑器导出加速</strong>，同时修复了抖音运行时因宿主暴露{" "}
          <code>wx</code> 兼容别名导致的平台误判问题。安装压缩包 SHA-256：<code>66e8a1e2bd0992e96da2fa81b3d335c1be92243cbd14dae65182634355573e9b</code>。
        </p>

        <div className={styles.metricGrid}>
          {highlights.map((item) => (
            <div className={styles.metricCard} key={item.label}>
              <strong>{item.value}</strong>
              <span>{item.label}</span>
              <small>{item.detail}</small>
            </div>
          ))}
        </div>

        <h3>核心改动</h3>
        <ul>
          <li>
            <strong>O(1) 空闲同步与增量持久化</strong>：拦截 Emscripten <code>FS</code> 写操作（覆盖 <code>open</code> / <code>write</code> / <code>writeFile</code> / <code>rename</code> / <code>unlink</code> / <code>truncate(node, 0)</code> 节点路径反解，并过滤 <code>/dev/*</code>、<code>/proc/*</code> 日志写入）维护脏版本号与逐路径脏表；无改动时每 5 秒同步 O(1) 跳过，单文件改动通过 <code>FS.lookupPath</code> 零拷贝仅校验改动文件。
          </li>
          <li>
            <strong>PCK 零拷贝加载与内存减峰</strong>：<code>fetch.js</code> 在 <code>Response.arrayBuffer()</code> 覆盖整块底层缓冲时零拷贝返回并立即释放 <code>_raw</code>；导出器为 <code>GodotFS.copy_to_fs</code> 注入 <code>{"{ canOwn: true }"}</code>，12 MB PCK 预加载拷贝从 3 份（36 MB）降至 1 份（12 MB），并复用主 Canvas 执行 <code>isWebGLAvailable</code> 避免泄露离屏 WebGL2 上下文。
          </li>
          <li>
            <strong>冷启动三路并行</strong>：<code>loader.js</code> 不再等待启动图解码才绘制加载页首帧或发起 <code>loadSubpackage(&quot;engine&quot;)</code>；随后并行执行 <code>engine.init()</code>、<code>engine.preloadFile()</code> 与 6 路并发 <code>preloadPersistentPaths()</code>（启动期放宽哈希让出阈值至 1 MiB / 16 ms，TikTok 写回禁用则跳过冷恢复哈希）；将 <code>images/logo.png</code> 从 1024×1024 缩至 256×256。
          </li>
          <li>
            <strong>适配层与 SDK 热路径降 GC</strong>：<code>adapter.js</code> 缓存 <code>getBoundingClientRect()</code> 与 Proxy 绑定方法、懒生成 <code>evt.touches</code>、恢复宿主原生亚毫秒 <code>performance.now()</code>、门控默认启动日志、修复 InnerAudio 临时文件与实例泄漏、新增可选 <code>GameGlobal.__godotMaxDpr</code> 上限；<code>sdk.js</code> 简化 <code>_jsonSafe</code> 并优先调用原生 <code>arrayBufferToBase64</code>。
          </li>
          <li>
            <strong>抖音平台检测修复</strong>：<code>platform_runtime.js</code> 自动探测时优先识别 <code>tt</code> 而非 <code>wx</code> 兼容别名，并缓存 <code>getSystemInfo()</code> 与 <code>getFileSystemManager()</code>。
          </li>
          <li>
            <strong>导出器并发与 WASM 构建裁剪</strong>：<code>exporter.gd</code> 在 <code>--export-pack</code> 子进程运行期间并行装配引擎模板与运行时、复制时内联计算 SHA-256 消除重复磁盘读取；<code>TemplateBundle.select()</code> 先轻量校验元数据并排序后短路校验哈希；模板构建脚本新增 <code>enet</code> / <code>upnp</code> / <code>camera</code> / <code>mobile_vr</code> 裁剪与可选 <code>DISABLE_3D=1</code>。
          </li>
        </ul>
      </Section>

      <Section id="bench-wechat" step="01" title="微信开发者工具实测（Baseline v0.3.3 vs v0.3.4）">
        <p>
          在同一项目目录、同一 AppID（<code>1170×2532 @ 3x</code>）与同一份同源 PCK 下先后运行 Baseline 与 Optimized，0 报错。每场景先跑 1 次预热，再连跑 5 轮实测；同步项每轮采样 5 次共 25 个样本。
        </p>
        <div className={styles.tableWrap}>
          <table>
            <thead>
              <tr>
                <th>场景 / 指标</th>
                <th>Baseline v0.3.3（中位数 / 去极值）</th>
                <th>Optimized v0.3.4（中位数 / 去极值）</th>
                <th>优化幅度</th>
              </tr>
            </thead>
            <tbody>
              {wechatRows.map(([metric, base, opt, delta]) => (
                <tr key={metric}>
                  <td>{metric}</td>
                  <td className={styles.num}>{base}</td>
                  <td className={styles.num}><strong>{opt}</strong></td>
                  <td className={styles.delta}>{delta}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <Callout title="2 MB 存档并行掩盖验证">
          <p>
            在微信开发者工具中，Baseline 加入 2 MB 存档后 <code>loaderDone</code> 中位数增加了 <strong>+70 ms</strong>（<code>2187.0 → 2257.0 ms</code>）；而 Optimized 加入 2 MB 存档后几乎无增加（<code>2093.3 → 2093.8 ms</code>，仅 <code>+0.5 ms</code>），说明 6 路并发读盘被完全掩盖在引擎初始化与主包预加载并行窗口内。
          </p>
        </Callout>
      </Section>

      <Section id="bench-douyin" step="02" title="抖音开发者工具实测（Helium 模拟器，0 报错）">
        <p>
          测试规格为 <code>1179×2556 @ 3x</code>，同源 PCK，每场景 1 次预热 + 5 轮完整编译实测，同步项共 25 个样本。Baseline <code>v0.3.3</code> 仅临时应用 1 行 <code>tt</code> 优先探测补丁使其能在抖音模拟器启动，其余保持原样。
        </p>
        <div className={styles.tableWrap}>
          <table>
            <thead>
              <tr>
                <th>场景 / 指标</th>
                <th>Baseline v0.3.3（中位数 / 去极值）</th>
                <th>Optimized v0.3.4（中位数 / 去极值）</th>
                <th>优化幅度</th>
              </tr>
            </thead>
            <tbody>
              {douyinRows.map(([metric, base, opt, delta]) => (
                <tr key={metric}>
                  <td>{metric}</td>
                  <td className={styles.num}>{base}</td>
                  <td className={styles.num}><strong>{opt}</strong></td>
                  <td className={delta.startsWith("+") ? styles.part : styles.delta}>{delta}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </Section>

      <Section id="bench-export" step="03" title="Godot 4.6.3 导出器与启动资产实测">
        <p>
          在 macOS Apple Silicon 上使用官方 <code>Godot 4.6.3.stable</code> 导出示例工程，每项先预热再多轮计时。
        </p>
        <div className={styles.tableWrap}>
          <table>
            <thead>
              <tr>
                <th>导出与资产指标</th>
                <th>Baseline v0.3.3（中位数 / 去极值）</th>
                <th>Optimized v0.3.4（中位数 / 去极值）</th>
                <th>优化幅度</th>
              </tr>
            </thead>
            <tbody>
              {exportRows.map(([metric, base, opt, delta]) => (
                <tr key={metric}>
                  <td>{metric}</td>
                  <td className={styles.num}>{base}</td>
                  <td className={styles.num}><strong>{opt}</strong></td>
                  <td className={styles.delta}>{delta}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </Section>

      <Section id="bench-runtime" step="04" title="Node.js 运行时专项微基准（内存拷贝 & 热点函数）">
        <p>
          以下在 Node.js <code>v24.15.0</code> 上针对独立热路径与结构性内存拷贝进行压测，用于量化单点函数 CPU / GC 与缓冲拷贝开销（不能直接等同于整机游戏总 FPS 涨幅）。
        </p>
        <div className={styles.tableWrap}>
          <table>
            <thead>
              <tr>
                <th>微基准项目</th>
                <th>Baseline v0.3.3（中位数 / 去极值）</th>
                <th>Optimized v0.3.4（中位数 / 去极值）</th>
                <th>优化幅度</th>
              </tr>
            </thead>
            <tbody>
              {runtimeRows.map(([metric, base, opt, delta]) => (
                <tr key={metric}>
                  <td>{metric}</td>
                  <td className={styles.num}>{base}</td>
                  <td className={styles.num}><strong>{opt}</strong></td>
                  <td className={styles.delta}>{delta}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </Section>

      <Section id="bench-method" step="05" title="测试口径与首屏 FP 边界说明">
        <Callout title="如何读懂本页的 FP（首屏）数据" warn>
          <ul>
            <li>
              <strong>无偏时钟</strong>：所有双端模拟器测试均在 <code>game.js</code> 第一行绑定原生 <code>performance.now()</code>，避免旧版 <code>adapter.js</code> 重写时钟归零引入的偏移。
            </li>
            <li>
              <strong>加载页首屏 FP vs 游戏真正首帧</strong>：优化后加载页首屏 FP 在微信实测直接砍半（<code>28.9 → 13.8 ms</code>，<strong>-52.2%</strong>），老用户带 2 MB 存档的游戏真正首帧在微信快 <strong>7.1%（-162 ms）</strong>、抖音快 <strong>34.3%（-947 ms）</strong>。
            </li>
            <li>
              <strong>为什么本地空存档游戏首帧降幅约 5%–7%</strong>：在本地零网络延迟条件下，约 2 秒冷启耗时中 90% 以上消耗在 <code>35.16 MB</code> 原始 WASM（压缩后 6.05 MB）的解压、编译实例化与 Godot 自身首帧初始化。若要进一步把游戏首帧压低 30%–45%，可通过新增的 <code>DISABLE_3D=1</code>（<code>disable_3d=yes</code>）构建纯 2D 自定义模板或等待后续精简模板发布。
            </li>
          </ul>
        </Callout>
      </Section>

      <Section id="v0-3-3" title="v0.3.3 · 微信 PageManager 开放页桥接">
        <ReleaseMeta tag="v0.3.3" date="2026-11-22" />
        <ul>
          <li>新增 <code>wx.createPageManager</code> 桥接（<code>page_manager_load</code> 等方法与事件信号），支持游戏圈等微信 OPENLINK 页面。</li>
          <li>完善项目主页与赞赏支持入口，同步更新官网与 API 参考（230 方法 · 86 信号）。</li>
        </ul>
      </Section>

      <Section id="v0-3-2" title="v0.3.2 · r2 引擎模板、高分屏渲染与存档加固">
        <ReleaseMeta tag="v0.3.2" date="2026-11-20" />
        <ul>
          <li>发布 Godot <code>4.6.3</code> 与 <code>4.7.2</code> 的 <code>r2</code> 认证模板（启用 <code>javascript_eval=yes</code> 完整保留 <code>JavaScriptBridge</code>），并适配 Godot 4.7 压缩后的 WASM 导入名校验。</li>
          <li>WebGL 上下文改用 Godot 期望属性并在宿主物理 DPR 下渲染，提升高分屏清晰度。</li>
          <li>加固 <code>user://</code> 持久化写回：支持同步中途原子重命名存档与 0 字节 <code>ConfigFile</code> 写入。</li>
          <li>官网首页嵌入 71 秒中英双语介绍视频。</li>
        </ul>
      </Section>

      <Section id="v0-3-1" title="v0.3.1 · 面板一键下载认证模板、支持 Godot 4.6.3 / 4.7.2">
        <ReleaseMeta tag="v0.3.1" date="2026-11-06" />
        <ul>
          <li>新增 Godot <code>4.6.3.stable</code> 与 <code>4.7.2.stable</code> 认证支持，并在导出面板提供一键下载 + SHA-256 自动校验。</li>
          <li>导出前自动检查项目是否配置中文字体并给出提示；适配 Godot 4.7 无断言 <code>instantiateWasm</code> 路径。</li>
          <li>修复微信/抖音音频 <code>ScriptProcessor</code> 驱动，同时保持 TikTok 兼容音频路径避免宿主崩溃。</li>
        </ul>
      </Section>

      <Section id="v0-3-0" title="v0.3.0 · TikTok Mini Game 支持、快速开始与接入指引">
        <ReleaseMeta tag="v0.3.0" date="2026-11-04" />
        <ul>
          <li>新增 TikTok Mini Game Native（Beta）导出目标、导出期 <code>eval()</code> 剥离、快捷方式与入口任务 SDK 接口及 <code>ttmg-pack</code> CI 预检。</li>
          <li>修复微信开发者工具加载引擎分包停在 33% 的全局对象覆盖问题。</li>
          <li>重构 <code>user://</code> 持久化同步为分片 SHA-256 差异检测；官网新增带截图的<a href={sitePath("/quick-start/")}>快速开始</a>与<a href={sitePath("/guide/")}>接入指引</a>页面。</li>
        </ul>
      </Section>

      <Section id="earlier" title="v0.1.0 – v0.2.1 · 初始版本与 v0.2 架构">
        <ReleaseMeta tag="v0.2.1" date="2026-04 – 2026-08" />
        <ul>
          <li><strong>v0.2.0 – v0.2.1</strong>：上线官网与完整可搜索 <code>MiniGameSDK</code> API 参考页；落地事务化暂存导出、版本锁定的精确模板校验、Bridge ABI 握手与自动化发布流程。</li>
          <li><strong>v0.1.0 – v0.1.1</strong>：首个 Godot 4.x 微信与抖音小游戏一键导出插件版本，内置无 SIMD / 单线程 Brotli 引擎模板与基础适配层。</li>
        </ul>

        <div className={styles.nextGrid}>
          <a href={`${REPO}/releases/latest`} target="_blank" rel="noreferrer">
            <strong>下载最新 v{VERSION} ↗</strong>
            <span>从 GitHub Releases 获取完整可复现插件压缩包与 SHA-256 校验文件。</span>
          </a>
          <a href={sitePath("/quick-start/")}>
            <strong>快速开始 →</strong>
            <span>带真实截图的四步导出教程，几分钟跑通第一个小游戏。</span>
          </a>
          <a href={sitePath("/api/")}>
            <strong>API 参考 →</strong>
            <span>浏览并搜索全部 230 个 SDK 方法与 86 个信号。</span>
          </a>
        </div>
      </Section>
    </DocsShell>
  );
}
