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

---

## 系统架构与数据流

### 1. Monorepo 模块分层

```mermaid
flowchart TD
    subgraph Web["apps/web (React 19 + Vite + Tailwind v4 + Zustand + @xyflow/react)"]
        WSClient["StudioWSClient (指数退避重连 + 指令 ACK)"]
        Store["useStudioStore (快照原子覆盖 + 增量事件收敛)"]
        ChatPane["ChatViewport + AssistantTurnCard + ToolCallCard + Composer"]
        TreePane["SessionSidebar + SessionTreeFlow (DAG 布局与分支回溯)"]
        ApprovalModal["ApprovalModal (Unified Diff 预览与三态审批决策)"]
        Inspector["ContextCacheDrawer (水位线 / Prefix Cache 堆叠图 / System 增量)"]
    end

    subgraph Shared["packages/shared (@pi-studio/shared)"]
        Protocol["protocol.ts (ClientCommand / ServerPacket / StudioSnapshot 判别联合契约)"]
    end

    subgraph Server["apps/server (Node.js 24 + Hono + ws + pi-coding-agent SDK)"]
        Gateway["HTTP (/api/health) + WebSocket (/ws) 网关"]
        Host["StudioSessionHost (AgentSessionRuntime 重绑钩子 + 快照聚合)"]
        Gate["createPermissionGateExtension (高危命令策略 + Unified Diff + AbortSignal)"]
        RuntimeFactory["createStudioModelRuntime (默认真实凭证 -> 无凭证/--demo 回退 fauxProvider)"]
    end

    WSClient <-->|"JSON over WebSocket"| Gateway
    Web --> Protocol
    Server --> Protocol
    Gateway --> Host
    Host --> Gate
    Host --> RuntimeFactory
```

### 2. 断线无损恢复与 Diff 审批打回时序

```mermaid
sequenceDiagram
    participant Browser as apps/web
    participant Host as StudioSessionHost
    participant Session as AgentSession
    participant Gate as PermissionGate (tool_call)

    Browser->>Host: WebSocket 建立连接 (/ws)
    Host-->>Browser: snapshot (messages + streamingMessage + activeToolExecutions + pendingApprovals + tree + stats)
    Browser->>Host: prompt { text }
    Host->>Session: session.prompt(text, { preflightResult })
    Host-->>Browser: command_ack
    Session-->>Host: message_update / tool_execution_start
    Host-->>Browser: session_event (实时流式推送)
    Session->>Gate: beforeToolCall -> pi.on("tool_call")
    Gate->>Host: computeEditPreviewDiff + requestApproval(ctx.signal)
    Host-->>Browser: approval_requested { previewKind: "diff", preview }
    Browser->>Host: approval_decide { approved: false, terminate: false, feedback: "改为 4173 端口" }
    Host-->>Gate: resolve({ approved: false, feedback })
    Gate-->>Session: return { block: true, reason: "User rejected: 改为 4173 端口" }
    Note over Session: 模型读取拦截原因自动发起第 2 轮修正后 edit 调用
    Session-->>Host: agent_settled
    Host-->>Browser: session_event (agent_settled) + tree_updated + stats_updated + sessions_list
```

---

## 目录结构

```text
pi-studio/
├── packages/
│   └── shared/                 # @pi-studio/shared：前后端零编译延迟共享 TypeScript 协议类型
│       └── src/protocol.ts
├── apps/
│   ├── server/                 # @pi-studio/server：Hono + ws 会话宿主与权限拦截网关
│   │   ├── src/
│   │   │   ├── model-runtime-factory.ts  # 真实模型自动探测与多剧本 fauxProvider 回退
│   │   │   ├── permission-gate.ts        # 高危命令分类、Unified Diff 预计算与 ApprovalBroker
│   │   │   ├── session-host.ts           # AgentSessionRuntime 生命周期管理与快照广播
│   │   │   ├── server.ts                 # 可嵌入测试的 HTTP + WS 服务工厂
│   │   │   └── index.ts                  # CLI 启动入口与优雅退出
│   │   └── test/                         # M1~M4 后端与全双工 WebSocket 集成测试套件
│   └── web/                    # @pi-studio/web：React 19 三栏式可视化工作台（支持亮/暗/系统主题）
│       └── src/
│           ├── lib/                      # WebSocket 客户端与主题状态同步
│           ├── store/                    # Zustand 快照替换与增量事件 Reducer
│           └── components/
│               ├── chat/                 # TopBar / ChatViewport / AssistantTurnCard / ToolCallCard / Composer
│               ├── tree/                 # tree-layout 投影算法与 SessionTreeFlow 画布
│               ├── approval/             # ApprovalModal 红绿 Diff 与高危命令审批弹窗
│               └── inspector/            # ContextCacheDrawer 水位/缓存堆叠图/System 增量查看器
└── scripts/                    # 底层 SDK 最小烟雾验证参考脚本 (smoke-minimal.ts / smoke-runtime.ts)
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

# 构建服务端与前端生产产物
pnpm build
```
