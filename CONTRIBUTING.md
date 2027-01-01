# 开发与兼容规则

本项目同时支持 macOS 与 Windows 10/11。两平台共用业务逻辑、网页界面和数据格式，原生能力通过平台层接入；后续改动须遵守 [AGENTS.md](AGENTS.md)。

## 改动应该放在哪里

| 能力 | 位置 | 要求 |
| --- | --- | --- |
| 文件句柄、目录遍历、原子发布和可用空间 | `portable_fs.py` | POSIX 保持原有实现，Windows 使用相对目录句柄；保留不跟随链接、不覆盖目标 |
| 跨进程文件锁 | `portable_lock.py` | POSIX 使用 flock，Windows 使用 LockFileEx；关闭句柄自动释放 |
| 选目录、默认打开、定位、回收站 | `system_integration.py` | 两平台用户行为一致；回收失败保留原件 |
| 图片/视频后端选择与启动 | `media_backend.py` | 两端默认共用 Pillow/FFmpeg 后端与 requirements.txt；Mac 原生组件仅为明确降级路径 |
| 扫描、分类、标签、计划、候选篮 | 共用 Python 业务模块 | 不直接增加平台专用依赖；路径与序列化分开处理 |
| 变化扫描 | `scan_cache.py` | 只复用身份一致的解析与小图，不缓存查重哈希；保持遍历、完整 SHA-256 与操作前检查 |
| 影片作品、版本和分段 | `movie_grouping.py` | 规则与人工修正共用；跨端报告用纯路径解析；修正只写应用资料 |
| 影片及附件整组复制 | `movie_bundle.py` / `file_operations.py` | 仅扩展明确预览的复制，不扩展清理；附件沿用身份核对、无覆盖、完整副本校验、锁、日志和安全停止 |
| 附件完整性核对 | `movie_attachments.py` | 只读报告；影片详情、封面关联与整组复制共用规则，不读取个人原片来检查 |
| 整理浏览排序 | `management_browse.js` | 只读报告排序与连续照片序列，不访问原媒体 |
| React 界面 | `frontend/` | 整理检查清单、媒体行与照片卡片、目录浏览、精确重复分组、空间统计、用户名分类，以及媒体中心的浏览卡片、首页统计、相册、标签、详情和重复核对，另外包括扫描范围与长期资料库、共享文件操作弹窗及离线报告分类建议。组件渲染状态，原有 API 负责文件校验和操作 |
| 用户名分类 | `media_users.py` / `frontend/user-workspace.jsx` / `wall_users.js` | 共用用户名管理、墙面筛选与归属；日期模板沿用扫描日期，同名后缀不表示内容重复；资料写入走私有文件和跨进程锁，分类计划保留预览确认 |
| 媒体中心 | `media_center.py` / `media_center.html` / `media_center.js` | 统一卡片和详情，默认浏览；收藏、标签、合集只写私有应用资料，真实文件操作继续复用原有安全接口 |
| 页面交互 | 共用 HTML/JS | 使用通用文件管理器与清理术语，支持两平台路径显示 |

## React 迁移范围核对

| 用户入口 | 已迁移 | 待迁移的交互 |
| --- | --- | --- |
| 启动页 `dashboard.html` | 扫描目录选择、扫描进度与记录、长期资料库卡片和目录、备份与恢复 | 导航与历史、扫描提交与选项、自动更新设置 |
| 媒体中心 `center.html` | 媒体卡片、详情、相册与目录卡片、标签、重复与相似核对、共用弹窗 | 筛选和导航控件、合集表单、目录设置、批次入口 |
| 整理与照片 `organize.html`、`photos.html` | 主筛选、批量操作工具栏和表头勾选框、表格、照片墙、目录、检查清单、精确分组、空间统计、操作记录卡片（进度、筛选分页、安全停止与未处理项核对）、照片大图与并排对比、照片和影片整组核对、批量调整分类目录、候选篮与用户名工具栏、操作确认清单与提交控件、整理结果目录、路径与媒体卡片、单项路径编辑、整理设置和批量分类修正 | 整理结果筛选和分页、手动复制目标选择、刷新和导出 |
| 用户分类 `users.html` | 用户管理、归属、批量分类预览和确认 | — |
| 扫描报告 `report.html` | 可离线使用的分类建议、通过本机服务使用的共享弹窗 | 旧报告的聚焦、相似候选分页、行内操作入口 |
| 影片海报墙 `library.html` | 通过本机服务使用的共享弹窗、用户名工具栏 | 海报墙、搜索和筛选、影片详情与分组编辑 |

### 从筛选和勾选学习 React 状态管理

[筛选区和批量工具栏](frontend/workspace-controls.jsx) 把搜索草稿和已应用的搜索词分开。中文输入法还在选词时，只有输入框需要更新。选词完成后，[页面逻辑](management.js) 的 `changeBrowseFilter` 判断匹配范围有没有变化。只改大小写或首尾空格时，更新输入框即可。目录跳转、候选篮和操作记录恢复也使用同一份 `browse` 状态。

查看 `selectionState` 时，先区分本页可选文件与跨页勾选。前者决定表头全选和半选状态，后者决定总大小、复制和删除等按钮是否可用。按钮状态只提供交互提示，文件身份、预览和确认仍由原有操作流程校验。

在 [页面测试](frontend/workspace-test.cjs) 中对照 `verifyFilterTransitions` 与 `verifyWorkspaceBatchLimits`。前者验证跨页勾选 100 项后取消输入仍保留勾选，后者验证 201 项退回 200 项时哪些操作重新可用。修改组件后运行 `npm run build:ui`，再运行 `python -m unittest test_compact_browsing test_library_server.ReportServerTests.test_react_workspaces_keep_duplicate_and_cleanup_workflows`。

### 从修改一条路径学习版本校验

点击“调整分类位置”后，[编辑弹窗](frontend/target-editor.jsx) 记住打开时的计划版本。[页面](organization.html) 的 `changeTarget` 连同版本一起提交路径。[整理计划](organization_plan.py) 的 `set_target` 在锁内检查版本、同名和目录冲突，成功后才返回新清单。对照 `set_states`，只改核对状态时，锁内可以复用同一份路径检查结果。修改路径时，必须按新目标重新检查全部冲突。

练习时先读 [页面测试](frontend/workspace-test.cjs) 的 `verifyTargetEditor` 和 `verifyQuickSettings`。试着把设置响应推迟到用户输入之后，观察 [整理设置](frontend/quick-settings.jsx) 如何保留目标目录和分批范围。运行 `python -m unittest test_organization_plan test_library_server.ReportServerTests.test_organization_target_edit_api_validates_persists_and_restores test_library_server.ReportServerTests.test_react_workspaces_keep_duplicate_and_cleanup_workflows` 验证过期提交和跨页勾选。

### 跨窗口保存与冲突恢复

在 [整理页](organization.html) 的 `save` 中，勾选标识和 `revision` 一起提交。[本机服务](library_server.py) 要求批量核对状态及单项路径写入携带有效的计划版本。[计划层](organization_plan.py) 在锁内比对版本，再写入核对状态。批量核对冲突时，HTTP 409 直接返回同一时刻的清单，页面通过 [unchangedReviewIds](management_browse.js) 保留身份、目标和核对状态一致的勾选。页面不会自动补交。

运行 `python -m unittest test_library_server.ReportServerTests.test_stale_review_never_includes_a_target_edited_in_another_window test_library_server.ReportServerTests.test_react_workspaces_keep_duplicate_and_cleanup_workflows`。对照 [verifyCrossPageReviewConflict](frontend/workspace-test.cjs)，检查 104 项中跨页变动 3 项后，重试请求只带剩下的 101 项及新版本。

### 从“勾选本组”学习一次完整的界面交互

1. 从 [媒体卡片](frontend/workspace-media.jsx) 的 `actions.bundle(item)` 进入 [页面适配代码](management.js) 的 `openBundleReview`。首次打开时挂载弹窗，后续复用。页面持有跨页勾选、当前清单和文件操作状态。
2. 读 [控制器](frontend/bundle-review-controller.js) 的 `open`、`select`、`dismiss`。每次打开会创建独立的核对对象。关闭后即使上次请求才返回，也不能改动新弹窗的勾选或解除新请求的等待状态。
3. 看 [React 组件](frontend/bundle-review.jsx) 如何把等待、失败、重试和不可勾选的原因显示出来。界面用 `audit.items` 展示媒体和附件，用 `photo_ids` 或 `media_ids` 确定可勾选的媒体。整组核对只改变选择，不能代替后续的文件操作预览和确认。
4. 回到 `checkMembers` 和 `applyBundleSelection`。勾选前要重新读取计划，影片还要重新核对版本与分段。读取期间其他窗口可能调整计划，只有全部媒体仍与展示的路径、文件标识和当前操作记录一致，页面才会替换整批勾选。

**动手验证**　修改 JSX 后运行 `npm run build:ui`。用项目虚拟环境执行下面的命令，先读两个核对测试，再看 [完整页面测试](frontend/workspace-test.cjs) 的 `verifyBundleReviewFlow`。

```sh
python -m unittest test_photo_bundle_audit test_movie_bundle_audit test_library_server.ReportServerTests.test_react_workspaces_keep_duplicate_and_cleanup_workflows
```

尝试在 `test_wrong_anchor_or_undisclosed_member_cannot_replace_selection` 的模拟响应中增加一种异常，例如将照片组的媒体类型改为视频。预期按钮禁用、显示原因、原勾选保留，且不会请求写入。

### 从批量调整目录理解取消与重试

在 [批量目录弹窗](frontend/batch-folder.jsx) 中对照 `check` 和 `save`。只读预览只更新弹窗，核对时复用 [页面索引](management_browse.js)，无需重新筛选整份报告。点击“停止等待”会中止浏览器请求，服务端可能仍在完成只读计算。返回时还要比较请求对象，避免旧响应覆盖新预览或提前解锁。

保存会写入分类计划。先核对当前勾选，再由 [计划服务](organization_plan.py) 的 `apply_folder` 在锁内复查版本和冲突。提交后不能用取消等待来推断保存失败。失败时保留目录输入，必须重新预览。

运行 `node frontend/batch-folder-test.cjs` 可验证 104 个文件的版本冲突与重试。再看 [页面回归](frontend/workspace-test.cjs) 中的 `verifyBatchFolderPendingControls` 和 `verifyWorkspaceSelectionScale`，分别检查 200 项混合媒体与 5 万行报告。后者统计页面读取的报告行数，不衡量磁盘速度。

### 精确重复预览与主清单的勾选范围

从 [分组组件](frontend/duplicate-review.jsx) 进入 [分组预览](duplicate_review.js)，检查保留项与副本是否仍在当前媒体映射中。再看 [确认流程](management.js) 的 `previewOperation` 和 `submitExecution`。本组副本单独发给预览接口，确认时只提交服务端令牌。收到有效操作编号后，才从主清单勾选中移除本组成员，包括保留项，以免下次批量清理又选中它。

运行 `python -m unittest test_preview_wait` 检查取消、迟到响应与连续提交。对照 [页面回归](frontend/workspace-test.cjs) 的 `verifyCancelledDuplicateReview`，核对 104 项跨页选择在取消 200 个副本的预览后是否仍留在第三页。

### 大清单的进度刷新

从 [操作记录](management.js) 的 `refreshOperations` 和 [候选篮](storage_cleanup.js) 的 `refreshBasket` 进入 [整理页](organization.html) 的 `render('activity')`。清单和筛选条件保持不变时，`activityKeepsRows` 只核对当前筛选依赖的成功路径，路径数相同也要比较成员。复用列表仍会更新当前页的按钮与文件标记。勾选和候选篮视图按 ID 索引重新取行。

运行 `python -m unittest test_library_server.ReportServerTests.test_react_workspaces_keep_duplicate_and_cleanup_workflows`。对照 `verifyWorkspaceSelectionScale` 的行读取计数和 `verifyActivityFilters` 的跨窗口预览失效测试。前者衡量页面重复遍历，不能用于推算磁盘传输速度。

### 停止后的只读核对

从 [操作卡片](frontend/operation-card.jsx) 跟到 [reviewRemaining](management.js)。等待时可取消，返回时由 `matchesRecovery` 根据当前批次、媒体索引和处理记录检查每个文件。只有核对通过且存在未处理项时才替换勾选。取消等待与停止文件操作使用独立的入口。

[remaining](file_operations.py) 检查历史记录后，使用 [review_ids_for_paths](organization_plan.py) 按路径取回本批次标识。每次仍重读计划并验证已纳入项的目标冲突，无需生成整份目录统计。运行 `python -m unittest test_operation_progress test_file_operations` 可检查跨页勾选保护、计划冲突及重试。

## 每次功能改动的验证

1. 确认同一功能在两平台的入口、正常流程、取消和失败处理；需要原生接口时一并实现两平台适配。
2. 更新使用临时样例的行为测试；既验证正常结果，也验证相关保护仍有效。禁止测试访问真实媒体或真实回收站。
3. 本机运行测试，更新 README 的依赖与使用方式，并在 PR 中说明实际验证的平台。
4. 等待 GitHub Actions 的 macOS/Windows、Python 3.9/3.12/3.14 全部通过；桌面安装包与原生窗口测试也必须全部通过。汇总检查 `Dual-platform compatibility` 成功才允许合并。

macOS 安装 `requirements.txt` 后运行 `./.venv/bin/python -m unittest -v`，验证共用媒体路径；原生降级测试另需编译 Mac 原生组件。应用启动脚本与资料库入口都必须使用同一项目 `.venv`。
两平台开发环境使用 Node.js 22+。首次运行 `npm ci` 安装前端构建和测试依赖。修改 `frontend/` 或它导入的共享脚本（例如根目录的 `management_browse.js`）后先运行 `npm run typecheck`，再运行 `npm run build:ui`，把生成的 `issue_list_bundle.js` 和源码一起提交。两平台 CI 会重新构建并检查产物是否与提交一致。应用运行不依赖 Node.js。
Windows 先运行 `安装Windows依赖.bat`，再运行 `.\.venv\Scripts\python.exe -X utf8 -m unittest -v`。
完整矩阵在 PR 提交更新与 main 推送时执行；开发分支的单独 push 不再重复启动同一套检查。合并前核实 PR，合并后还须核对 main 推送的实际运行结果，并明确区分两者，不能用 PR 成功代替主分支结果。

`npm run typecheck` 使用项目锁定的 TypeScript。它对 `frontend/` 下的 TS 和 TSX 执行严格检查，对现有 JS、JSX 及 `management_browse.js` 打开 `checkJs`，允许旧代码中未标注的参数隐式推断为 any。两组都检查空值和类型声明，只在 `node_modules/.cache/` 保存本地增量信息。可运行 `npm run typecheck -- --force` 强制全量检查。前端类型只描述字段约定，接口返回值仍需运行时校验。

PR 更新时取消同一 PR 的过期检查。独立的 `React and TypeScript` 任务与双平台矩阵并行执行，类型、测试或打包失败都会阻止汇总检查通过。只有 GitHub 明确标注 macOS ARM64 容量不足、对应任务均未执行任何步骤且其余业务检查通过时，默认分支上的 `retry-macos.yml` 才会为当前仓库的最新提交申请一次失败任务重试。手动取消、旧提交、外部仓库 PR 和真正的测试失败都不重试。重试脚本只读取默认分支的代码，可以用 `node --test .github/scripts/retry-macos.test.cjs` 离线验证。

CI 使用 setup-python/setup-node 的 pip/npm 下载缓存，仍执行依赖安装、`npm ci` 和前端重建；不缓存虚拟环境、`node_modules`、测试结果或安装包。依赖清单变化会更新缓存键。完整六组平台/Python 矩阵和三组桌面检查保持不变。
`python -X utf8 ci_tests.py --workers 2` 使用标准 unittest 发现全部用例，再按整个模块分配给最多两个独立进程，避免同一模块的 fixture 被拆开；重复发现的用例也保留。所有进程结束后才汇总，测试失败、导入失败、进程异常或未发现测试都会失败；平台跳过原因继续逐项输出。可用 `--workers 1` 对照同一组测试，原来的 `python -m unittest -v` 仍可直接使用。并行仅用于生成样例测试，不改变应用的扫描或文件操作并发。

后台文件检查的 `stop()` 是非阻塞停止请求。临时媒体测试须在清理目录前等待检查结束，超时应明确失败，不能忽略 Windows 文件占用错误或跳过相关用例。

GitHub Actions 会在两端自动安装同一依赖并编译 Mac 降级后端。保持一套业务与页面代码；不得增加两份扫描或资料库实现来适配平台。缺少符号链接权限可以明确跳过符号链接样例，Windows 目录联接测试仍应运行。

## 将兼容检查设为 GitHub 合并硬性条件

仓库中的规则和 PR 检查项提醒开发者；**GitHub 分支保护/Ruleset 才能阻止绕过测试合并**。
仓库维护者在 GitHub 的 **Settings → Rules → Rulesets** 中给 `main` 配置保护规则：

- 要求通过 Pull Request 合并。
- 启用 **Require status checks to pass**，添加 **`Dual-platform compatibility`**。这个名称来自 workflow 的汇总 job，只有整个两平台矩阵成功才会通过；测试失败、取消或跳过都会使汇总失败。
- 要求分支与目标分支保持更新，并尽可能关闭常规开发者的绕过权限和直接推送。

汇总检查需要 workflow 至少运行一次后才能从 GitHub 的已识别检查列表中选择。仓库文件不能自行开启 GitHub 端的保护设置；需要仓库管理权限配置。本地添加 workflow 不表示远程检查已通过或保护已开启。

## 支持范围的调整

不得通过删掉一个平台、缩小测试矩阵、改为允许失败、取消安全检查来修复红色 CI。确需调整系统或 Python 支持范围时，先由维护者明确决定，同步修改 README、AGENTS、依赖和 CI，并在 PR 描述中说明用户影响。

## 桌面打包

`requirements-desktop.txt` 的原生窗口组件独立于扫描依赖，两端发布包均使用 Python 3.12。不要为 Python 3.14 安装尚不兼容的 pythonnet；该版本源码版继续使用相同的浏览器界面。CI 同时安装验证各版本的适用依赖，在 Mac arm64、Mac x86_64 和 Windows x64 构建，并运行内置媒体与原生窗口检查。安装包只能在对应目标系统生成。应用内不自动安装依赖。

Mac 磁盘镜像制作仅对 `hdiutil: create failed - Resource busy` 原始诊断最多尝试三次，等待 2 秒、4 秒；每次都保留原始输出，最后失败仍使构建失败。其他错误立即失败，不重试测试、应用构建或原生窗口检查。该分支通过两端的系统调用替身测试，并由 Mac Intel/Apple 芯片实际 CI 制作镜像；Windows 继续执行独立的 Inno Setup 构建与原生窗口检查。
