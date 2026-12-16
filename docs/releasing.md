# Making a release

The app and both extensions share one version number. Mozilla never accepts the same version
twice, so every upload needs a new one.

1. **Set the version** in `package.json` (`npm version <x.y.z> --no-git-tag-version` also updates
   the lock file), `extension/manifest.json`, `extension/manifest.firefox.json` and
   `src/index.ts`. A test checks that they match. Commit and push.
2. **Build:** `npm run package:release`. Files go to `dist/release`.
3. **Sign the Firefox extension.** At https://addons.mozilla.org/developers/ open the add-on,
   choose **Upload New Version**, and distribution **On your own** (not "On this site": Mozilla
   refuses the update address on listed add-ons). Upload the `-unsigned.zip` from
   `dist/release/to-sign`. When asked for source code, upload `source-<version>.zip` from the same
   folder: the scripts are bundled with esbuild, by `npm ci && npm run package:firefox`.
4. **Add the signed file:** download the `.xpi` from Mozilla, then run
   `npm run package:release -- path/to/file.xpi`. It checks the file, and writes `updates.json`.
5. **Publish** a GitHub release with the tag `v<version>`, and attach every file directly inside
   `dist/release` (not the `to-sign` folder). Mark it as the latest release, not a pre-release.

**Every release must include the `.xpi` and `updates.json`.** Installed extensions look for
updates at the latest release's `updates.json`; without it they stop finding them.

**Don't delete the add-on at Mozilla.** Its ID (`browser_specific_settings.gecko.id`) can't be used
again after that, and an extension with a new ID doesn't update the installed one. Always upload a
new version to the existing add-on.
