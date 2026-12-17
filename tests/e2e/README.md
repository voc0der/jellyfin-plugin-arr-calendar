# End-to-end harness

Drives the Calendar page in a real Jellyfin with this repository's build of the plugin and the
released JavaScript Injector and Seerr Integration, next to a stand-in Sonarr and Radarr, all in
throwaway containers.

It checks where Calendar sits in each display mode, on its own and under Seerr Integration's
Requests entry, with a mouse and on a touch screen; the month and week views and which one opens;
paging, download progress and the wording that leaves the method unsaid; grouped seasons and
details; time zones and phones, including the side menu a phone keeps on the Calendar; the
settings page; and that nothing about Sonarr or Radarr reaches the browser.

`hint.spec.mjs` covers the menu hint: where it points in each layout, that closing it or opening
the Calendar is remembered for the user on every device, and that it waits its turn after Seerr
Integration's Requests hint. That turn is driven through the state Seerr Integration publishes
(see `docs/DESIGN.md`), standing in for it, since the released Seerr Integration this harness
installs predates the hint and there is no Seerr Proxy here for its hint to need.

## Running

Needs Docker, the .NET 10 SDK and Node. No internet access is needed beyond pulling the images
and the pinned plugin releases.

```bash
cd tests/e2e
npm ci
npx playwright install chromium
npx playwright test
```

A run builds the plugin, starts Jellyfin and the stand-in, creates two users and connects the
Calendar to the stand-in, then runs the tests and removes the containers. About a minute once
the images are cached.

| Variable | Effect |
| --- | --- |
| `HARNESS_KEEP=1` | leave the containers running and print their addresses |
| `JELLYFIN_IMAGE` | another Jellyfin image (default `jellyfin/jellyfin:12.4`) |
| `NODE_IMAGE` | another image to run the stand-in in (default `node:26-alpine`) |
| `INJECTOR_ZIP_URL`, `SEERR_INTEGRATION_ZIP_URL` | other release archives |
| `SEERR_INTEGRATION_DIR` | build Seerr Integration from a checkout instead of using its release |
| `INJECTOR_ZIP_SHA256`, `SEERR_INTEGRATION_ZIP_SHA256` | their SHA-256, required with another archive |

The default archives are pinned by SHA-256. Their DLLs are loaded into Jellyfin, so a release
asset that changes fails the run instead of being installed.

The users are `alice` and `bob`; passwords are `<name>-harness-pw`, and the admin is `admin` /
`harness-admin-pw`. Seerr Integration starts switched off and the tests that need it switch it on.
It runs without Seerr Proxy: its Requests entry is all the Calendar needs.

## The stand-in Sonarr and Radarr

`harness/fake-arr.mjs` answers the endpoints the plugin uses, in the shapes real Sonarr 4 and
Radarr 7 answer them, server paths included, with a schedule built around today: downloaded,
missing and upcoming episodes, one on air right now, a season released at once, a finale, movies
in cinemas, digital and physical, and downloads at 62% and 40%. Real instances would need internet
metadata and their schedules move with the real world; the shapes themselves are pinned by the C#
tests against answers recorded from real instances.

Its `/__log` endpoint lists every request it received, which the tests use to check each carried
its own service's key, and `/__fail?service=radarr&mode=unreachable` makes a service fail.

Downloads are cached in `.cache/` and the build goes to `.build/`, inside this folder rather than
the system temp folder: rootless Docker cannot see this process's `/tmp`.

## The real Android app

`android.mjs` runs the menu hint in the official Jellyfin Android app (the pinned 2.7.3 release
APK, checked by SHA-256) in an Android emulator, against the same stack. It types the server's
address into the app's own screen, signs in through the app's WebView, and checks with real taps
that the hint points at the menu button, that the menu marks the Calendar, and that opening the
Calendar from it is remembered when the app is opened again. Screenshots go to
`test-results/android/`.

It is a local tool, not part of CI: it needs KVM and the Android SDK (platform tools, emulator,
command-line tools and a system image). About a minute once the emulator has booted.

```bash
cd tests/e2e
ANDROID_HOME=~/Android/Sdk node android.mjs
```

| Variable | Effect |
| --- | --- |
| `ANDROID_HOME` | the Android SDK (required) |
| `ANDROID_AVD` | the emulator to boot, created if missing (default `jellyfin-plugin-hints`) |
| `ANDROID_IMAGE` | its system image (default `system-images;android-36;google_apis;x86_64`) |
| `ANDROID_KEEP=1` | leave the emulator running |
| `JELLYFIN_APK_URL`, `JELLYFIN_APK_SHA256` | another app build, with its SHA-256 |
| `HARNESS_KEEP=1` | leave the containers running |

Use a Google APIs system image, not a Google Play one: the release app's WebView can only be
inspected on a debuggable image, and Google Play images are not. An emulator already running as
`emulator-5600` is used as it is; the app is reinstalled each run, so it always starts at its
server screen.
