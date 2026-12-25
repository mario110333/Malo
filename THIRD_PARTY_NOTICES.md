# 第三方组件、字体与素材

Malo 自有代码的[许可](LICENSE)、[版权说明](COPYRIGHT.md)和[品牌规则](BRANDING.md)不替代第三方条款。请保留各组件随附的完整许可、声明和归属信息。下文的 `app/` 表示 Windows 程序目录下的静态资源。在源码中查找时将其换成 `public/`。

## 前端依赖和图标

| 许可与署名文件 | 内容 |
| --- | --- |
| `app/editor-third-party-notices.txt` | CodeMirror、Lezer 等 23 个包的 MIT 声明 |
| `app/upgrade-third-party-notices.txt` | 含上列编辑依赖在内的 159 个包，包括 ProseMirror、Mermaid、highlight.js 和 markdown-it-footnote。DOMPurify 3.4.15 选用 Apache-2.0。es-toolkit 1.52.0 的 NOTICE 保留了兼容层所用的 Lodash 声明 |
| `app/runtime-third-party-notices.txt` | 其余运行依赖和直接导入的样式，包括 React、Base UI、Tailwind CSS 和 Lucide。Lucide 采用 ISC，其中源自 Feather 的图标另附 MIT 声明 |

源码中的 `windows/collect-runtime-licenses.mjs` 按包名和版本检查上两份汇总，并生成第三份。安装锁文件所列依赖后，可在项目根目录执行 `node windows/collect-runtime-licenses.mjs --check` 核对声明。`fastdom`、`strictdom`、`hash.js` 和 `isarray` 的许可正文取自各自版本的 README。

服务选择器使用 [LobeHub Icons](https://github.com/lobehub/lobe-icons) 的 `@lobehub/icons-static-svg` 1.107.0，共 33 个 SVG。Copyright (c) 2023 LobeHub。[MIT 许可](https://github.com/lobehub/lobe-icons/blob/master/LICENSE)全文位于 `app/ai-brands/LICENSE-lobe-icons.txt`。这些标识用于识别服务，商标权归各自权利人所有，不表示合作或背书。Preferred Networks PLaMo 仅使用文字和通用连接图标。

## 离线识别

本节相对路径以 `app/ocr/v7-fast/` 为起点。`resource-manifest.json` 记录来源、版本和 SHA-256，`license-provenance.json` 记录上游许可来源。清单中的 `runtime/` 前缀在发布目录中省去。清单还记录了开发时查阅的资料、压缩包和测试样本，未全部随软件分发。

- `js/` 中的 [Tesseract.js](https://github.com/naptha/tesseract.js) 7.0.0 和 `core/` 中内嵌 WebAssembly 的 [Tesseract.js-core](https://github.com/naptha/tesseract.js-core/tree/v7.0.0) 7.0.0 采用 Apache-2.0。许可及脚本声明分别位于 `licenses/tesseract.js/` 和 `licenses/tesseract.js-core/`。内嵌的图像、数学和识别库另见 `licenses/core-upstream/`。
- 浏览器 Worker 所用的 buffer、ieee754、idb-keyval 和 Jameson Little 的 [base64-js 1.5.1](https://github.com/beatgammit/base64-js/blob/v1.5.1/LICENSE) 等保留各自的声明，见 `licenses/browser-bundle/`。regenerator-runtime 和 zlibjs 等许可另列在 `licenses/` 下的同名目录。
- 英文和简体中文模型 `lang/eng.traineddata`、`lang/chi_sim.traineddata` 取自 [tessdata_fast 固定版本](https://github.com/tesseract-ocr/tessdata_fast/tree/87416418657359cb625c412a48b6e1d6d41c29bd)。两份模型采用 Apache-2.0，许可与说明见 `licenses/tessdata_fast/LICENSE` 和 `licenses/tessdata_fast/README.md`。
- IJG libjpeg 致谢（原文见 `licenses/core-upstream/libjpeg/README`）

  this software is based in part on the work of the Independent JPEG Group

## Windows 组件

- WebView2 SDK 的许可和声明随程序放在根目录 `WebView2-LICENSE.txt`、`WebView2-NOTICE.txt`，取自构建时所用的 SDK。运行时和引导程序适用其各自的 Microsoft 条款。
- 安装器使用 Zhenghan Yang (Kira) 维护的 [Inno Setup 简体中文译文](https://github.com/kira-96/Inno-Setup-Chinese-Simplified-Translation)，Copyright (c) 2019 - 2020 kirakira。译文的 [MIT 许可](https://github.com/kira-96/Inno-Setup-Chinese-Simplified-Translation/blob/main/LICENSE)在源码 `windows/installer/ChineseSimplified-LICENSE.txt` 和 Windows 包根目录 `ChineseSimplified-LICENSE.txt`。译文许可不涵盖 Inno Setup 编译器本身。

## 办公文档与 PDF

- 办公文档使用 `docx 9.6.1`（MIT）、`docx-preview 0.4.1`（Apache-2.0）和 `jszip 3.10.2`（选择 MIT 许可）。Word 和 WPS 本体不随程序打包。

- PDF.js / pdfjs-dist 6.4.299 的主许可为 [Apache-2.0](public/document-engines/pdfjs/LICENSE)。`app/document-engines/pdfjs/manifest.json` 记录所附文件和 SHA-256。`cmaps/`、`standard_fonts/` 和 `iccs/` 分别保留 Adobe、FOXIT／PDFium、Liberation 字体和 ICC 配置的条款。`wasm/` 中的 JBIG2、OpenJPEG、QCMS 模块及 JavaScript 后备实现随附各自的 `LICENSE_*` 和 `LICENSE_PDFJS_*` 文件。

### Liberation Sans 字体源码

随 PDF.js 分发的 Liberation Sans 1.07.4 适用 `app/document-engines/pdfjs/standard_fonts/LICENSE_LIBERATION` 中的 GPLv2 及特定例外。

Windows 程序目录的 `app/font-sources/LiberationSans-1.07.4.zip` 随附常规、斜体、粗体、粗斜体四份可编辑 SFD、原始导出脚本、Makefile、作者说明、License.txt 和 COPYING。源码树中的同一文件位于 `public/font-sources/`。同名 JSON 列出字体、源文件与压缩包的 SHA-256。分发这些字体时请一并保留对应源码、作者和许可。字体自身适用原许可，Malo 的代码许可不替代它。

这四份源文件取自 [Liberation 1.07.4 固定提交](https://github.com/liberationfonts/liberation-1.7-fonts/tree/819661898cf7b177602210b019821e98e4d901b3)。压缩包只收录所用的四种样式。要单独导出一款，可在新的空目录解压并在其中执行 `fontforge -script scripts/fontexport.pe -ttf src/LiberationSans-Regular.sfd`，按需替换文件名。上游 Makefile 默认目标还依赖其他字体，全家族构建请取完整上游树。

[PDF.js 的说明](https://github.com/mozilla/pdf.js/blob/v6.4.299/external/standard_fonts/README.md#liberation-fonts)指出字宽和缩放数据依赖字形顺序。重新生成的文件可能因工具版本而有所不同，替换前请核对顺序、字宽和缩放数据，并遵守修改字体时的命名条款。

## 阅读与导出字体

- [KaTeX](https://katex.org/) 和 [KaTeX 数学字体](https://github.com/KaTeX/katex-fonts/blob/master/LICENSE)采用 MIT 许可。可携带 HTML 导出会附上 Noto 和 KaTeX 字体的署名与许可，见 `app/export-font-notices.txt`。
- Noto Sans、Serif、Naskh Arabic 等 18 个 Fontsource 可变字体包采用 SIL Open Font License 1.1。简体中文许可位于 `app/fonts/NotoSans-LICENSE.txt` 和 `app/fonts/NotoSerif-LICENSE.txt`，其余语种见 `app/fonts/noto-*-LICENSE.txt`。
- [得意黑 Smiley Sans v2.0.1](https://github.com/atelier-anchor/smiley-sans/tree/v2.0.1#关于) 的版权归属为 © 2022–2024 atelierAnchor。字体内列出的设计者为 oooooohmygosh、陈渚、眭佳宁、史贺达、李健。SIL Open Font License 1.1 许可和保留字体名称见 `app/fonts/SmileySans-LICENSE.txt`。
- KaiTi 和 FangSong 调用 Windows 已安装的字体，不随软件或 HTML 导出文件分发。
