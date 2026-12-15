# 当前 DSH 0.3.0 适配（2026-12-15）

基线 main `5ab9703`（v0.7.1 合并后），候选保持在源码／CI 层，不改写已发布 v0.7.1 的安装包。本轮目标是把插件从 DSH `0.2.3-alpha.2` 的适配范围延伸到 npm `latest`／`next` `0.3.0-rc.2`，同时保留原有旧版声明。未使用真实模型凭据；模型响应均为隔离脚本夹具。

## 适配范围

| DSH Web | 安装门禁 | 本轮运行验证 |
| --- | --- | --- |
| `0.3.0-rc.2` | 通过官方插件管理器，无版本豁免 | macOS arm64、官方 Node 24.22.3、Chromium 155，隔离 Web profile，脚本模型 |
| `0.2.1-alpha.1`、`0.2.1-alpha.2`、`0.2.2-rc.5`、`0.2.3-alpha.2` | 保留原 peer 声明 | 本轮未重装复测；沿用 [v0.7.1 验收记录](release-checklist-v0.7.1.md) |

`0.2.3-alpha.3`、`0.2.3-alpha.4`、`0.3.0-alpha.1`、`0.3.0-rc.1` 仍不在声明范围内。`dsh.compatibility.dshReleases` 增加 `0.3.0-rc.2: unknown`，因为没有真实模型证据；状态含义见 [v0.7.1 发行验收](release-checklist-v0.7.1.md)。

## 安装门禁与版本声明

DSH 的兼容门禁在没有 `engines.dsh` 时要求每个 `@deepseek-ai/dsh*` peer 范围命中运行版本（DSH 官方升级指南与 `dsh-app-boot` 的插件兼容实现）。原 v0.7.1 的 15 个 DSH peer 都止于 `0.2.3-alpha.2`，因此在 `0.3.0-rc.2` 上由官方管理器在安装阶段拒绝并回滚。本轮没有使用版本豁免。

- 15 个 DSH peer 追加 `|| ^0.3.0-rc.2`，表示继续支持已声明的 0.2.x 版本，并接受 `0.3.0-rc.2` 及后续 `0.3.x`；`0.3.0-rc.2` 已实装，其他 `0.3.x` 未实测。
- `@deepseek-ai/cordis` 追加 `~4.2.0`，`@deepseek-ai/schemastery` 追加 `~3.20.0`，对应 `0.3.0-rc.2` 实际使用的 `4.2.0`／`3.20.0`。
- `react` peer 改为 `^18.2.0 || ^19.0.0`；DSH 自 0.2.3-alpha.2 起在浏览器提供 React 19，本轮构建仍使用 React 18.3.1 开发依赖，运行时由宿主模块表提供 React。
- 开发依赖与锁文件更新到 `0.3.0-rc.2`，Excalidraw、React、Vite 等编辑器和构建依赖未升级。
- pnpm 11 的供应链策略会把发布未满 24 小时的 `0.3.0-rc.2` 包列入 `pnpm-workspace.yaml` 的 `minimumReleaseAgeExclude`。这组生成条目用于让 `pnpm install --frozen-lockfile` 在预发行发布后立即通过；已用 pnpm 11.19.0 复验。24 小时后可按需重新生成或移除。

## 实际改动

| 模块 | 维护边界 |
| --- | --- |
| `package.json`、`pnpm-lock.yaml`、`pnpm-workspace.yaml` | 扩展兼容声明、更新开发依赖与锁文件；不新增运行时依赖、不改存储格式。 |
| `src/client/SketchShell.module.css` | 0.3.0 中 `ui-slots`／`ui-primitives` 改为 `immediately` 动态客户端包后，原生样式表可能晚于插件 `<style>` 安装；提高参考板按钮、全屏按钮与折叠规则的优先级。宿主槽位包装元素带内联 `display: contents`，折叠时用 `display: none !important` 隐藏其后的直接子节点。 |
| `tests/fixtures/browser-session.mjs` | 工作区选择改为 0.3.0 的 Vite 工作区菜单：`Add workspace…` → `Edit path` → `Open`；保留旧菜单分支。 |
| `tests/fixtures/mock-native-agent.mjs` | 0.3.0 移除了模型可调用的 `working_directory` 工具；脚本模型改用宿主 `ctx.agents.get(...)` 与 `workingDirectory.set(...)` 触发真实目录变更，再经原生 `sketch_read` 链路返回；旧版仍走原工具。 |
| `tests/fixtures/pc-hardening.mjs`、`tests/pc-hardening.overlay.yml` | 认证改用 0.3.0 的 Peer 判定；补充可复用的硬化测试覆盖层，`comment-polish` 可在真实宿主记录操作指标。 |
| `tests/browser/{edits,native,fullscreen}.mjs` | 修正跨平台测试假设：撤销快捷键使用 `ControlOrMeta+z`，比较 `realpath` 规范化后的临时工作区，`fullscreen` 在选择工作区时使用跨平台默认值。 |

编辑器和绘图运行时、RPC 协议、存储域、CAS／mutationId、owner 与恢复逻辑均未改变。0.3.0 升级指南中与插件无关的条目（CUA 调整、执行主机改名、会话数据／状态 API、Forge、pi-ai、rewind 等）未做代码改动。

## 兼容性审查

- 对照 0.2.3-alpha.2 与 0.3.0-rc.2 的 `lib/types`、源码和 DSH 升级指南，确认插件使用的公开面未发生破坏：`storageDomain`、`sessionPersistence.stat`、`sessions`（现由 `@deepseek-ai/dsh-session-store` 提供，插件只注入 `sessions` 并导入 `SessionId` 类型）、`defineTool`／`tools.register`、`ToolExecution.agent`、`llm.stream`／`resolveModelInfo`／模型目录、附件、`webServer.register` 与 `connection` 的 Peer 认证。类型检查在 0.3.0 类型上通过。
- 客户端槽位、标准 props、`conversation.content` 工厂、`modelDirectories`、主题服务和附件草稿桥继续可用。实装发现的两处差异都在样式与宿主 DOM 包装层，见上表。
- 官方升级指南 v0.2.3-alpha.3 中的 `directory-picker-composition` 改变了测试覆盖层写法：旧 `tests/browse-picker.overlay.yml` 的禁用／插入组合在 0.3.0 会成为重复服务。0.3.0 测试改用启动参数 `--trusted-host dsh-test.local`，让自适应目录选择器在回环 macOS 宿主上解析为应用内 `browse` surface。

## 验证结果

环境：macOS arm64（Darwin）、官方安装的 Node 24.22.3、pnpm 11.28.5（DSH profile 操作）、Chromium 155 headless shell、DSH CLI `0.3.0-rc.2` 与隔离的 `DSH_HOME`／XDG 目录。测试 profile 使用全新 `dsh plugin --profile web add` 安装本轮 TGZ，未开启版本豁免；模型相关用例加载 `mock-model.overlay.yml`、`mock-native-agent.overlay.yml`、`pc-hardening.overlay.yml`，回答均为脚本响应。

- 源码检查：`pnpm run typecheck`、`pnpm test`（27 个文件、242 项）、`pnpm run bundle`、`pnpm pack`、`pnpm run verify:size` 通过；最终 TGZ 为 15353.6 / 16384.0 KiB，`lib/client.js` 169.8 / 185.0 KiB，最大编辑器分块 gzip 725.1 / 768.0 KiB。
- 安装门禁：原 v0.7.1 包被拒绝并回滚；本轮候选在全新 profile 中通过官方命令安装。当前宿主使用 `--patch <overlay>` 启动；该启动器选项必须置于 `--no-open` 等应用参数之前。
- 浏览器回归：`smoke`（含 `DSH_SMOKE_STORAGE=denied`／`full`）、`native`、`comments`、`agent`、`edits`、`focus`、`visual`、`graph`、`graph-stability`、`fullscreen`、`comment-polish`、`web-review`、`installation` 与 `dsh-compatibility` 的 `directory`、`seed`／`verify` 模式均通过。`persistence` 的 `verify-restart` 在真实重启宿主后核对草图、两类批注状态、修改提议、视觉参考与重点清理。
- 测试脚本对旧版覆盖层的假设已按 0.3.0 调整；`browse-picker.overlay.yml` 保留给已声明的旧版测试 profile，0.3.0 不再使用。

### 运行注意与保留的失败记录

- `test:browser:graph` 必须按 `package.json` 脚本使用 `node --experimental-transform-types`；用默认的 strip-only 运行会报 TypeScript 参数属性语法错误，这是运行方式问题。
- `comment-polish` 需要同时加载 `pc-hardening.overlay.yml`、`mock-model.overlay.yml`、`mock-native-agent.overlay.yml`；`dsh-compatibility` 的 `seed`／`verify` 需在重启前后使用同一端口与 origin，编辑器视口保存在 origin 级存储中。
- 最终串行套件首次运行时，`native` 在 iframe 重新加载后立即点击工具栏关闭、等待 iframe 卸载的步骤超时 1 次；同一构建单独连续重跑 3 次均通过。该步骤依赖编辑器重连握手，属于既有测试时序窗口；本轮未修改关闭协议，保留该次失败记录。
- 本轮改动只针对 `0.3.0-rc.2` 实测；脚本模型、Chromium 与 macOS 结果不能替代真实模型、Windows 或旧版宿主复验。

## 未验证范围

- 没有真实 DeepSeek 请求：图像理解、语义定位、批注与提议质量、真实流式取消／限流／超时、Token 用量均未验证；脚本模型只证明协议、宿主工具循环和持久化。
- 未在 Windows、桌面端 GUI、Linux 或 PTC／其他 Agent 预设上复测本轮改动；也未重装复测四个 0.2.x 版本。
- `^0.3.0-rc.2` 允许后续 `0.3.x` 安装，但只有 `0.3.0-rc.2` 经过上述运行回归。默认 profile、真实用户数据升级和跨宿主迁移仍按原文档的备份与验证要求执行。
