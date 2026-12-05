# v0.7.1 发行验收

候选从 main `a85a719` 准备。通过官方插件管理器安装同一候选运行代码。测试环境使用 Linux、Node 24.22.3、Chromium 和隔离的 DSH Web profile，涉及 Agent 的用例使用脚本模型。

| DSH Web | 候选结果 |
| --- | --- |
| `0.2.1-alpha.1` | 新装和基础浏览器回归通过 |
| `0.2.1-alpha.2` | 新装和基础浏览器回归通过。另从正式 v0.7.0 升级，核对原草图、批注、提议、PNG、视口和未发送文字 |
| `0.2.2-rc.5` | 新装和基础浏览器回归通过 |
| `0.2.3-alpha.2` | 新装和基础浏览器回归通过。另通过原生界面、全屏、网页批注、样式提议、Agent 批注、重点与 PNG 读取回归。全新无覆盖层 profile 验证了安装和卸载后的重启 |
| `0.2.3-alpha.3` | 官方管理器按 peer 范围拒绝，未进入运行验证 |

基础回归包括绘制矩形和中文、保存、关闭重开、导出 PNG 与可编辑备份、添加附件和去重、保留原生输入，以及保存返回 503 后的本地恢复。旧包升级使用公开 v0.7.0 TGZ，其 SHA-256 与 GitHub Release 记录一致。

DSH `0.2.3-alpha.2` 的批注回归覆盖失效锚点、原生撤销、取消、超时和无效 JSON。实际退出并重启宿主后，绘图版本、两类批注及状态、修改提议和恢复快照保持一致。画板关闭时仍可读取缓存 PNG，临时选区按预期清除。

## Muse 复测

- DSH Web `0.2.3-alpha.2` 使用真实 V4.1-Flash。填充提议 `#FFF3B0` 默认展开，预览无写入，确认后精确生效。空画板提示先绘图，未调用模型。重启浏览器后仍可读取提议状态及已应用历史。
- 草图到网页通过 DSH Personalized Pages 验证，生成了独立的登录预览页，本次记录约 8 分钟、92 步、10M Token（界面显示缓存命中 99%）。这些数字含宿主创建流程，未测工作区 HTML 路线的耗时或用量，也未核对计费量。
- 独立预览未进入工作区网页批注流程，真实模型收取圈选意见、修改文件并回看仍待验证。跨模型测试已取消。

`package.json` 中的 `dsh.compatibility.dshReleases` 为项目的经验记录。状态 `tested` 表示上方范围有真实模型证据，`unknown` 表示未按该范围复测。安装范围仍由 DSH peer 声明决定。

## 复验与发布

1. 运行 `pnpm run typecheck`、`pnpm test`、`pnpm run bundle`、`pnpm pack`、`pnpm run verify:size <安装包.tgz>`。CI 另运行工作流浏览器回归，报告首屏体积和满载帧间隔。
2. 用隔离 profile 安装候选 TGZ。可通过 `pnpm run test:browser:installation` 检查官方新装与卸载后的重启，用 `pnpm run test:browser` 复验绘图、导出和恢复。种下与复查旧数据使用 `test:browser:compatibility` 的 seed 和 verify 模式。[测试环境](validation.md)
3. 合并发行 PR 后，等待该 main 提交的 build-and-test CI。创建指向该 SHA 的 v0.7.1 草稿，通过 `prepare-release-assets` 上传同次 CI 的 TGZ、安装 ZIP 和 SHA256 清单。
4. 核对草稿资产、来源和校验值，再发布。发布后确认 Latest 与公开下载可用，并用公开 TGZ URL 复验默认安装。

新版的 Windows 桌面端、真实 DeepSeek 批注追问及工作区 HTML 路线的 Token 用量仍需实机验证。网页预览支持静态 HTML、CSS 和本地位图。安装 ZIP 内含预构建包。源码 ZIP 解压并构建后可直接把目录添加到 DSH。
