# Inside Malo

[Back to Malo](README.md) · [简体中文](engineering.md) · [Build on Windows](#build-on-windows)

## Which file does Ctrl+S save?

Type on the left, then scroll through a reference on the right. **Ctrl+S still saves the left draft.** Editing the right document changes the save target. Each pane has its own reading position and document state.

The React and TypeScript interface uses ProseMirror for rich editing and CodeMirror for Markdown source. Each save request identifies its document. If the save on the left finishes while you’re editing on the right, that response can only clear the pending state of the original draft.

## What if another program edits the file?

The C# host receives file operations through WebView2. It writes new content to a temporary file and compares the original bytes with the version it opened. If they differ, Malo stops for review.

A second program could still write between the comparison and the replacement. Malo checks the backup made at replacement time and preserves a recovery copy when it detects a conflict. After an interruption, check the previous save result before retrying.

## How do annotations survive repeated text?

A quote can appear twice. Malo keeps the document identity, revision, selection offsets, quoted passage and surrounding text. If it can no longer resolve the reference confidently, it keeps the annotation for review. You can undo a manual reassignment.

## Build on Windows

Use Windows x64, Windows PowerShell 5.1, Node.js 22.13.1 or a newer compatible release, pnpm 11.25.0 and the 64-bit .NET Framework 4.x C# compiler. Extract the complete source archive to a short path. From the directory containing `package.json`, run the following commands.

```powershell
pnpm install --frozen-lockfile
pnpm verify:governance
pnpm exec playwright test --list
pnpm build:windows
```

The Playwright command lists tests. It does not run them. The desktop build produces an isolated preview for testing. The first build fetches the pinned WebView2 package from NuGet. Running the app requires the WebView2 Runtime.

[Windows setup](docs/windows.en.md) · [Detailed build instructions in Chinese](BUILD.md) · [Third-party notices](THIRD_PARTY_NOTICES.md)
