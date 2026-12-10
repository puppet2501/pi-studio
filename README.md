# Pi Studio — 全栈可视化编程 Agent 工作台

基于 `@earendil-works/pi-coding-agent` 构建的 **Web 可视化编程 Agent 工作台**，将命令行编程助手的流式执行过程、多分支会话演进、高危操作人工审批以及上下文缓存开销，直观呈现为现代三栏式 Web IDE 界面。

---

## 核心工程特性

1. **流式对话与刷新无损恢复**
   - 采用「全量快照 + 实时增量事件」双阶段同步机制：哪怕模型正在吐字或工具正在运行，中途刷新浏览器或网络闪断重连，页面也能瞬间恢复到当前毫秒级进度，不丢字、不闪烁。
   - 默认自动读取本机真实大模型凭证；若本机未配置任何密钥（或手动开启演示模式），将自动切换至内置免 Key 演示引擎，零配置即可体验完整交互。

2. **可视化对话分支树与历史回溯**
   - 将整场对话实时绘制为直观的树状图（实线表示当前活跃路径，虚线保留历史探索分支），像管理代码分支一样管理复杂任务的试错过程。
   - 点击任意历史节点即可回退重来：支持直接原地切换分支、让模型自动提炼废弃分支的试错摘要带入新路径，或从该节点一键派生出全新的独立会话。

3. **人工权限审批与运行中动态干预**
   - 在模型真正写入文件或执行高危命令前自动拦截，弹窗展示红绿代码变更对比（Diff）或待执行命令预览。
   - 支持「批准执行」、「拒绝并立即终止」，以及**「填写修改意见打回重做」**（模型收到打回意见后会自动调整方案重新提交）；在长任务运行期间，还支持随时**插队纠偏**或**排队追加后续指令**。

4. **上下文水位与缓存成本观测**
   - 实时监控上下文窗口占用率与自动压缩警戒线，支持一键手动压缩历史对话，并直观对比压缩前后的 Token 削减比例。
   - 按轮次展示提示词前缀缓存（Prefix Cache）的命中趋势与累计花费，同时提供系统提示词与可用工具集的增量变更查看器，让底层上下文开销一目了然。

5. **缓存感知的上下文垃圾回收（Cache-Aware Context GC）**
   - 内置 `@pi-studio/harness-pack` 后端扩展包并默认挂载至 `apps/server` 会话运行时，自动识别已被覆盖的旧文件 `read`、过期长体积命令输出（`bash`/`powershell`/`grep`）以及已闭环的验证报错消息。
   - 结合客户端本地缓存租约推算（精确识别 Prefill 时间戳与 `cache_warm` 续命）与**两阶段提交协议**（`context` 请求前内存预裁剪 + `turn_end` 持久化 `ContextEditEntry`）：在冷缓存 TTL 过期窗口实现零击穿成本搭便车清理，在热缓存期基于盈亏平衡模型避免盲目裁剪打碎前缀缓存，同时联动 `cache_warming_decision` 阻止高冗余前缀空闲续命。
   - 支持 `/gc` 查看当前缓存剩余 TTL 与冗余占比、`/gc --force` 手动触发下一轮清理，并通过 `entry_appended` 产出 `harness:gc_audit` 审计事件。

6. **增量编译与单测自愈网关（Auto-Verify Gate）**
   - 自动追踪本轮工具调用修改的脏文件（`edit`/`write` 及 shell 变更），在模型准备结束回合（`agent_before_settle`）时，针对受影响目录增量执行 `tsc --noEmit` 与关联单测（自动识别 `vitest` / `node --test`），并支持自定义检查命令与超时/中断进程树清理。
   - 校验失败时自动剥离 ANSI 与 `node_modules` 噪音堆栈、按 Token 预算截断核心诊断并注入上下文驱动模型自愈（内置 `maxAttempts` 熔断器防止死循环）；校验通过后写入 `harness:verify_state` 审计条目，并自动将历史 `harness:verify_failure` 报错消息标记为可被 Context GC 回收。

---

## 目录结构

```text
pi-studio/
├── packages/
│   ├── shared/                 # @pi-studio/shared：前后端零编译延迟共享 TypeScript 协议类型
│   │   └── src/protocol.ts
│   └── harness-pack/           # @pi-studio/harness-pack：纯后端扩展包（可嵌入 server 也可 pi -e 独立加载）
│       ├── src/
│       │   ├── index.ts        # ExtensionFactory 入口（导出 default 与 createHarnessExtension）
│       │   ├── config.ts       # .pi/harness.json 加载、TypeBox Schema 校验与默认值合并
│       │   ├── types.ts        # CUSTOM_TYPES、GcAuditData / VerifyStateData 等共享契约
│       │   ├── gc/             # cache-clock / analyzer / economics / 两阶段提交 controller
│       │   └── verify/         # dirty-tracker / 增量 runner / 降噪 parser / agent_before_settle controller
│       └── test/               # cache-clock、gc-two-phase、verify-parser 与 faux 端到端闭环单测
└── apps/
    ├── server/                 # @pi-studio/server：Hono + ws 会话宿主、权限拦截与 Harness 运行时
    │   ├── src/
    │   │   ├── model-runtime-factory.ts  # 真实模型自动探测与多剧本 fauxProvider 回退
    │   │   ├── permission-gate.ts        # 高危命令分类、Unified Diff 预计算与 ApprovalBroker
    │   │   ├── session-host.ts           # AgentSessionRuntime 生命周期、扩展挂载与快照/事件广播
    │   │   ├── server.ts                 # 可嵌入测试的 HTTP + WS 服务工厂
    │   │   └── index.ts                  # CLI 启动入口与优雅退出
    │   └── test/                         # M1~M5 后端与全双工 WebSocket 集成测试（含审计事件透传验证）
    └── web/                    # @pi-studio/web：React 19 三栏式可视化工作台（支持亮/暗/系统主题）
        └── src/
            ├── lib/                      # WebSocket 客户端与主题状态同步
            ├── store/                    # Zustand 快照替换与增量事件 Reducer
            └── components/
                ├── chat/                 # TopBar / ChatViewport / AssistantTurnCard / ToolCallCard / Composer
                ├── tree/                 # tree-layout 投影算法与 SessionTreeFlow 画布
                ├── approval/             # ApprovalModal 红绿 Diff 与高危命令审批弹窗
                └── inspector/            # ContextCacheDrawer 水位/缓存堆叠图/System 增量查看器
```

---

## 扩展包配置与独立运行（`@pi-studio/harness-pack`）

- **项目级配置文件**：在目标工作区根目录创建 `.pi/harness.json` 即可覆盖默认阈值或追加自定义检查命令（配置无效时会自动回退默认值）：
  ```json
  {
    "gc": {
      "enabled": true,
      "keepRecentTurns": 2,
      "minColdReclaimTokens": 150,
      "minHotReclaimTokens": 4000
    },
    "verify": {
      "enabled": true,
      "maxAttempts": 3,
      "timeoutMs": 30000,
      "enableTypecheck": true,
      "enableRelatedTests": true,
      "customChecks": [
        {
          "name": "lint",
          "command": "pnpm",
          "args": ["lint"],
          "filePatterns": [".ts", ".tsx"]
        }
      ]
    }
  }
  ```
- **独立 CLI 挂载**：除内置于 `pi-studio` 后端运行时外（可在 `StudioSessionHostOptions` 中通过 `harness: false` 禁用或传入覆盖项），也支持直接在 Pi CLI 中单独加载：
  ```powershell
  pi -e ./packages/harness-pack
  ```

---

## 快速启动

### 环境要求
- **Node.js** `>= 22.6`（推荐 `v24.x`，支持原生 TypeScript 解析）
- **pnpm** `>= 10.x`

### 1. 安装依赖

```powershell
pnpm install --ignore-scripts
```

### 2. 启动开发工作台

- **默认模式（优先连接本机真实模型凭证，无凭证自动回退 Demo）**：
  ```powershell
  pnpm dev
  ```
- **强制免 Key 演示模式（不消耗任何真实 API 额度）**：
  ```powershell
  $env:STUDIO_DEMO="1"; pnpm dev
  ```
- 启动后在浏览器访问 `http://localhost:5173`（后端默认监听 `http://127.0.0.1:3001`，可通过 `PORT` 与 `STUDIO_CWD` 环境变量自定义端口及目标工作区路径）。

### 3. 类型检查、自动化测试与生产构建

```powershell
# 全仓 TypeScript 严格类型检查
pnpm check

# 运行全部单元与 WebSocket 端到端集成测试（自动使用隔离目录与 fauxProvider，零真实额度消耗）
pnpm test

# 仅运行 @pi-studio/harness-pack 单测与闭环集成测试
pnpm --filter @pi-studio/harness-pack test

# 构建服务端与前端生产产物
pnpm build
```
