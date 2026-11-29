# Addon binaries

`maskd_napi.<platform>-<arch>.node` is a build artifact, so it is not committed.
The loader picks the newest file here that matches the current platform.

Build it from the [maskd](https://github.com/2018wzh/maskd) checkout:

```powershell
./scripts/build-addon.ps1            # Windows: writes native/maskd_napi.win32-x64.node
```

```bash
./scripts/build-addon.sh             # Linux/macOS
```

Or download the release asset of the same name and drop it here. Without it the
plugin still loads, reports `installed: false`, and leaves model traffic alone.
