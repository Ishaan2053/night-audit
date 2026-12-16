# Blockers

## T01: no Linux pnpm on the build machine (resolved)

- **Problem:** in WSL2, `pnpm` resolved to the Windows `pnpm.exe` under `/mnt/c`, which
  panics in a Linux directory (`current dir is an absolute path with drive letter`), so
  the verify step of `autobuild.sh` failed.
- **Fix:** Tirion installed a Linux pnpm for this user with
  `npm install --global --prefix ~/.local pnpm@12.29.0`. `~/.local/bin` comes before
  `/mnt/c` on `PATH`, so `pnpm install && pnpm check` now passes there.
- **Undo:** `npm uninstall --global --prefix ~/.local pnpm`.
