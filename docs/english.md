# BambuMan

A local macOS inventory for 3D printing filament. Keep track of each roll, compare color swatches, scan labels with a phone on your local network, and preview colors for multi-material 3MF projects. The current interface is in Simplified Chinese. BambuMan is an independent community project.

[Download releases](https://github.com/akazyp/BambuMan/releases) · [Source](https://github.com/akazyp/BambuMan) · [中文说明](../README.md)

![Color wall with sample rolls, material types and available weight](screenshots/wall.png)

## Getting started

Requires macOS 13 or later. Back up your inventory and quit BambuMan before upgrading.

1. [Download the DMG](https://github.com/akazyp/BambuMan/releases/latest) for **Apple silicon (arm64)** or **Intel (x64)**. Check **Apple menu → About This Mac** if you’re unsure.
2. Open the DMG, drag BambuMan into **Applications**, then open it from there.

If macOS can’t verify the developer and you trust the source, go to **System Settings → Privacy & Security** and click **Open Anyway** next to BambuMan. [Other security alerts](https://support.apple.com/en-us/102445)

## First use

Inventory works offline without local network permission. On macOS 15 or later, allow access only when connecting to a phone or printer. If the shortcut fails, open **System Settings → Privacy & Security → Local Network**, check the installed BambuMan entry, then retry pairing or scan the current QR code.

- Select **库存 → 先看示例** to explore sample rolls. **清掉示例** removes them. **品牌** opens the catalog. **收纳** manages storage locations. **列表** shows individual rolls and exports CSV.
- **手机** starts a local HTTPS session. Use a trusted network and keep the pairing link and QR code private. Check the certificate fingerprint against the Mac if your browser displays a warning. Use desktop photo recognition if you cannot verify the certificate. **入库** adds rolls. **查库存** looks up stock. **结束连接** revokes the session.
- Printer integration requires compatible LAN access and the trust certificate from Bambu Studio on the Mac. Device support depends on printer model, firmware and job metadata. Check **记录** for ambiguous tasks and manual reconciliation. Always verify material, temperature and slot mapping in your slicer before printing.
- Use **设置 → 导出备份** before upgrades. Exports omit printer passwords but may contain private inventory data and device identifiers. Do not share them publicly.

## Build from source

Use macOS, Xcode Command Line Tools, Git, Node.js 24 (see [the version file](../.nvmrc)) and npm 11. Check out the tag for the release you want to reproduce before installing dependencies.

```sh
git clone https://github.com/akazyp/BambuMan.git
cd BambuMan
npm ci
npm start
```

The development app has its own data directory. Run `npm test` followed by `npm run test:ui:all` in a logged-in macOS desktop session. Target the main branch when opening a pull request. External contributions require owner approval on the latest revision in addition to automated tests and static analysis.

Licensed under [AGPL-3.0-only](../LICENSE). See [third-party notices](../THIRD_PARTY_NOTICES.md) for catalog sources and bundled components. Report sensitive issues privately through [GitHub Security Advisories](https://github.com/akazyp/BambuMan/security/advisories/new).
