# 测试说明

请在项目根目录使用合成文件和隔离配置。开发构建的程序目录、用户文稿和资料库不要放进测试目录。

## 常规检查

- `pnpm verify:governance` 覆盖 TypeScript、Oxlint、结构检查、工具测试和原生文件接口契约。后两类测试使用 Node 自带的测试运行器。
- `pnpm exec playwright test --list` 收集浏览器规格。运行单项可用 `pnpm exec playwright test tests/malo-annotations.spec.ts`，需要 Microsoft Edge 与空闲的本地 5178 端口。该例覆盖同名稿区分、勾选和离线摘录隐私。
- `node windows/collect-runtime-licenses.mjs --check` 检查运行依赖的补充声明。修改依赖后先检查差异及再分发条件。

## 测试材料

两份 PDF 是通过 [original-source-fixtures.mjs](support/original-source-fixtures.mjs) 在空目录生成的合成样本，放在 [fixtures/original-source](fixtures/original-source/)。需要旧版私有提交、历史文稿或专用环境的部分回归仅在原开发工程保留。其余浏览器规格和 Node 测试包含独立场景，收集成功只说明入口可载入。

- 导出集成按顺序运行。先用 `extraction-csv-file-entry.spec.ts` 和 `epub-export.spec.ts` 的默认输出生成 CSV、EPUB，再运行相应的原生输出测试和 `selection-ai-file-output.test.mjs`。PDF 核验脚本的输入来自 `searchable-original-pdf.spec.ts`。
- `recognition-request-fields.spec.ts` 与 `selection-ai-annotation-collection.spec.ts` 需要以 tests 目录为根提供专用测试页。`source-retainer-feedback.spec.ts` 需要专用空目录变量 `MALO_FEEDBACK_RUN` 和本机 5212 端口的服务。`b4-comparison-recovery.spec.ts` 会向 `work/b4-recovery` 写入结果，请先建立该目录。
- 生产前端、性能和 Windows 原生集成测试另有构建及环境要求。先核对各脚本的参数和目标路径。不要借用日常安装、真实文稿、密钥或浏览器配置。安装升级和文件关联检查只在隔离测试系统运行。
