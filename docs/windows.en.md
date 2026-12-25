# Install Malo on Windows

[Home](../README.md) · [简体中文](windows.md) · [Download v0.9.1](https://github.com/mario110333/Malo/releases/tag/v0.9.1)

Choose [**Malo-0.9.1-Setup-x64.exe**](https://github.com/mario110333/Malo/releases/download/v0.9.1/Malo-0.9.1-Setup-x64.exe) (about 65 MiB) for Windows 11 or Windows 10 version 1903 and later on x64. Setup asks for administrator approval. Run the app as a standard user. Microsoft Edge WebView2 Runtime is required. If it is missing, setup will need an internet connection to get it.

## Check the download

The installer and program are unsigned. A security product stopped an earlier development build. The cause remains unknown. If your protection software blocks installation, leave it on and stop. Report the detection name, the Malo version and the file hash. Don’t attach your documents.

In PowerShell, go to the folder containing the download and run the following command.

```powershell
$expected = '9df4a0a744cb7fa58280d12423204e202e7622dcc2da823638922efdb192df0d'
(Get-FileHash -LiteralPath '.\Malo-0.9.1-Setup-x64.exe' -Algorithm SHA256 -ErrorAction Stop).Hash -eq $expected
```

If the result is `False` or the file is missing, stop. A match confirms the file’s contents. A checksum alone cannot identify the publisher.

## Open your first file

1. Back up an existing library before changing versions. Save your work and quit other copies of Malo.
2. Use the default installation folder. Keep it separate from your documents, library and other installations.
3. Open **Malo Preview** from Start. To switch from Chinese, go to **设置 → 通用 → 界面语言 → English**.
4. Open a copy of a Markdown or TXT document. Edit a line, press **Ctrl+S**, close it and reopen the file to check the change. If Malo reports a conflict, compare the versions or save a separate copy.

## Move or update a library

Use the library’s backup and restore command. Copy your original documents **and** any folders with linked images. A backup can contain a path without including the file. Keep the old library until you’ve checked your drafts and images on the new installation.

To update from v0.9.0, save your work, back up your files and quit Malo. Run the installer in the same Malo Preview folder. You don’t need to uninstall first. If the outcome of a save is unclear, check its status and preserve a separate copy of your work before trying again.

To uninstall, close Malo and open Windows Settings → Apps → Malo Preview. Personal data and external documents are kept separately from the program. Check your backups before removing any remaining local data. This release was tested in isolation. Standard elevated setup and file associations still need wider testing.

## Privacy and feedback

Reading, editing, annotation and basic OCR work locally. AI is optional. Check the selected material and destination before sending a request to a service you configure. Depending on the tool, a request can include full documents, selections, images or conversation history.

[Report a problem](https://github.com/mario110333/Malo/issues/new/choose) with a minimal example and no private data. For security issues, use [GitHub’s private reporting channel](https://github.com/mario110333/Malo/security/advisories/new). Never post keys, private documents or unredacted logs in a public issue.
