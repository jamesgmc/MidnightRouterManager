# Midnight Router Manager

A local dashboard and HTTP API for the TP-Link VX420-G2v. The browser
interface lives in [frontend](frontend/). The router client, HTTP service
and offline tests live in [backend](backend/). The web app uses Node.js
and runs without installing npm packages. The desktop build needs Electron
and electron-builder at build time.

## Run locally

Use Node.js 22.9 or later. The default router address is
`http://192.168.1.1`. Override `ROUTER_URI` in `.env` if needed.

```sh
npm test
npm start
```

On Windows, you can also double-click `start.cmd` or run `.\start.cmd`
in PowerShell. Keep the terminal open while using the dashboard.
Press Ctrl+C to stop the server.

Open [Midnight Router Manager](http://127.0.0.1:3020/) and enter the
router's administrator password. No username or password file is needed.
The server verifies the password against the router and keeps it in
memory for reconnects. An HttpOnly session cookie grants read and write
access for up to eight hours. Signing out, restarting the service or
signing in from a second browser ends the previous browser session.

Before signing in to the router's own interface, select **Pause updates**
and wait for the dashboard to show **Updates paused**. The manager releases
its router login and keeps your dashboard session open. Sign out of the
router's interface before selecting **Resume updates**.

## Desktop app

Use Node.js 22.12 or later to develop or build the desktop app.

```sh
npm ci
npm run desktop
npm run desktop:build
```

Run the build on the target OS. It writes a portable Windows executable,
a macOS DMG, or a Linux AppImage to `dist/` for the build machine's
architecture. The package includes Electron, the frontend, and the backend.
Users can launch it without installing Node.js or Docker.

The desktop app opens the same sign-in page and starts its backend on an
available loopback port. The computer running it must be able to reach the
router. To override the default router address, set `ROUTER_URI` in the
launch environment or in a `.env` file. During development, put the file in
the repo root. For the Windows portable build, put it next to the executable.
On macOS or Linux, put it in the app's data directory under
`~/Library/Application Support/` or `$XDG_CONFIG_HOME` (default
`~/.config`), respectively, in the `Midnight Router Manager` folder.

## Manage devices

- Select a hostname to rename a device in the router.
- Select the IP address to reserve it, enter a different address or choose
  **Use dynamic IP**. Changes take effect on DHCP renewal. An address
  configured manually on the device itself must be changed there.
- Check **Block** to add a MAC rule. The **Blacklist** switch controls
  enforcement for the entire list. Avoid blocking the device you are using.
- Internet hours are off by default. The **Internet hours** column shows
  **On** or **Off** for each device. **Inactive** means the schedule is saved
  but router parental controls are off. **Unknown** means the router could
  not be read. Select the status to edit or retry. Schedule information
  loads after the table and is reused for five minutes. Select **Refresh**
  to check sooner. To set a schedule, check
  **Limit internet hours for this device** to set weekdays and weekends in
  router local time. For 8 am to 10 pm, the router blocks internet access
  from 10 pm until 8 am. Wi-Fi stays connected and you can close the app.
  Uncheck either period to clear its schedule, or turn off internet hours
  and select **Remove hours** to clear both. Saving keeps existing limits,
  filters and pause settings. A device without a profile gets a dedicated
  unfiltered profile. Manage shared profiles in the router interface.
  Enabling parental controls activates rules across all profiles.
- Search by hostname, IP or MAC. The table refreshes every 30 seconds.
  Router uptime appears beside the blacklist switch. The duration under
  Online is the time since the device connected, when reported by the router.
  Usage counters run independently. The manager stores no usage history.
  Wi-Fi usage sums active association counters. Ethernet usage shows the
  whole LAN port since its counters last reset, including earlier connections.
  Each wired dashboard row uses `port.name`, `port.bytes` and `port.devices`
  for the port label, total bytes and current device count. Shared ports
  repeat the same total on each row. Count each port once. A dash means
  the router did not supply a usable counter or mapping.
- Open **Router info** for firmware, uptime, radio channels, port status,
  WAN counters and DHCP details.

## Docker on a NAS

The **Test and publish container** workflow publishes
`ghcr.io/jamesgmc/midnightroutermanager` after tests and a dashboard
check pass on pushes to `main`. You can also run it manually on `main`
from GitHub Actions. It uses GitHub's built-in token. Each build provides
`latest` and `sha-<full commit SHA>` tags for Linux AMD64 and ARM64.

1. Wait for the first publish job to finish. If the package is private,
   run `docker login ghcr.io -u YOUR_GITHUB_USERNAME` on the NAS as the
   user running Compose. At the password prompt, enter a GitHub classic
   personal access token with `read:packages` and access to the package.
   For a NAS container UI, use its registry settings instead.
2. Copy [docker-compose.nas.yml](docker-compose.nas.yml) to a new NAS
   project folder as `compose.yaml`. No source checkout is needed.
   If your router address differs, set `ROUTER_URI=http://192.168.1.1`
   in a sibling `.env` file using your router's address.
3. Run `docker compose up -d` in that folder or deploy the project in
   the NAS container UI. The container restarts after a NAS reboot.
4. For browser access, point the NAS's built-in HTTPS reverse proxy to
   `http://127.0.0.1:3020` and preserve the original Host header including
   any nonstandard port. Open the HTTPS address and sign in. Alternatively,
   run `ssh -N -L 3020:127.0.0.1:3020 user@NAS_IP` on your computer and
   open `http://127.0.0.1:3020` while the tunnel is running.

The default binding keeps the router password off plain HTTP on the LAN
between your browser and the NAS. Keep the dashboard private. Set `HOST_PORT`
to change the NAS port or `BIND_IP` to select a specific NAS interface.
The NAS must be able to reach the router. Enter the router password in the
dashboard. No credentials or persistent volumes are required in Compose.

To update, run `docker compose pull` followed by `docker compose up -d`.
To pin or roll back a build, set `IMAGE_TAG=sha-<full commit SHA>` in
`.env` before running those commands. Sign in again after an update.

## Docker for local development

For Docker, run `docker compose up --build`. Compose publishes port 3020
on loopback. The standalone service also defaults to loopback and accepts
`HOST` and `PORT` overrides. Keep the service on loopback. The sign-in
form sends the router password to the local server over HTTP.

## Script access

All API routes require authentication. For optional unattended access,
set both `ROUTER_PASSWORD` and a separate random `API_WRITE_TOKEN` in
`.env` and restart the server. Send `Authorization: Bearer <token>` for
both GET and POST. The token grants full access. Generate one with
`node -p "require('node:crypto').randomBytes(32).toString('hex')"`.

## GET routes

A successful GET response includes `success: true` and
the fields listed below. The service returns 404 for unknown paths, 405 for
other methods and 502 when communication with the router fails.

| Path | Result | Example use |
| --- | --- | --- |
| `/api/dashboard` | `devices`, `wanUp`, `blackListEnabled`, `routerUptimeSeconds` | Combined device view with optional per-device `connectedSeconds` |
| `/api/device` | `device` | Check firmware and uptime after a restart |
| `/api/getHosts` | `hosts`, `blackListEnabled` | Track online devices, IP addresses, leases and MAC rules |
| `/api/blacklist` | `rules`, `blackListEnabled` | Inspect configured blocking rules and whether blacklist mode is active |
| `/api/wifi/radios` | `radios` | Check bands, channels, widths and transmit power |
| `/api/wifi/clients` | `clients` | Compare signal, noise, link rates, traffic and retransmissions |
| `/api/hostPacketCounters` | `devices` | Read Wi-Fi packet totals by MAC |
| `/api/ethernet` | `ports` | Track link state, duplex and error counters |
| `/api/interfaces` | `interfaces` | Monitor IP interface status, uptime and traffic |
| `/api/dhcp` | `pools`, `reservations` | Check address ranges and reserved IPs |
| `/api/bandwidth` | `interfaces`, `devices`, `elapsedMs` | Sample bit rates for IP interfaces and active Wi-Fi associations |
| `/api/presence` | `online`, `joined`, `left` | Detect changes since the previous request |
| `/api/internet` | `wanUp`, `links` | Check whether an Internet WAN interface reports IPv4 or IPv6 up |
| `/api/ipv4` | `addresses` | Inspect interface addresses and masks |
| `/api/dsl` | `lines`, `channels` | Check sync, attenuation and noise margins |
| `/api/wifi/associations` | `associations` | Read radio signal in dBm and retry counts |
| `/api/wifi/alerts?threshold=-70` | `thresholdDbm`, `alerts` | List signals below the threshold, default -70 dBm |
| `/api/parental` | `enabled`, `profiles` | View profile devices, schedules and pause state |

Poll bandwidth and presence every few seconds. All callers in the same session share the last
sample for each route in the running process. The first call establishes a
baseline. Rates are null on first observation or counter reset. Sent and
received directions follow the router's counters. Alerts are returned on
request. WAN status alone cannot confirm external connectivity.

The host table includes remembered devices. Wi-Fi associations are separate
records and may include multiple entries per device. Use `isOnline` for host
presence. `isBlackListed` reports a matching MAC rule even when enforcement
is disabled. The firmware supplies many numbers as strings. Counters are
cumulative and can reset. To estimate bits per second, subtract two byte
readings for the same interface, multiply by eight and divide by elapsed
seconds. Discard intervals where the counter decreases.

## POST routes

Send `Content-Type: application/json` with an authenticated request.
The following PowerShell example assumes the token is in the shell environment.
It changes the hostname of the specified device.

```powershell
$headers = @{ Authorization = "Bearer $env:API_WRITE_TOKEN" }
Invoke-RestMethod -Method Post -Uri http://127.0.0.1:3020/api/hosts/rename `
  -Headers $headers -ContentType application/json `
  -Body '{"mac":"02:00:00:00:00:01","hostname":"Desk"}'
```

| Path | Example JSON body |
| --- | --- |
| `/api/hosts/rename` | `{"mac":"02:00:00:00:00:01","hostname":"Desk"}` |
| `/api/wifi/configure` | `{"band":"5GHz","network":"guest","ssid":"Visitors"}` |
| `/api/dhcp/reserve` | `{"mac":"02:00:00:00:00:01","ip":"192.168.1.30","enabled":true}` |
| `/api/dhcp/remove` | `{"mac":"02:00:00:00:00:01"}` |
| `/api/blacklist/device` | `{"mac":"02:00:00:00:00:01","blocked":true,"name":"Desk"}` |
| `/api/blacklist/enabled` | `{"enabled":true}` |
| `/api/parental/create` | `{"name":"Example","level":"teen"}` |
| `/api/parental/hours` | `{"mac":"02:00:00:00:00:01","profile":null,"weekday":[480,1320],"weekend":[480,1320],"enableControls":false}` |
| `/api/parental/device` | `{"name":"Example","mac":"02:00:00:00:00:01","assigned":true}` |
| `/api/parental/pause` | `{"name":"Example","paused":true}` |
| `/api/parental/schedule` | `{"name":"Example","period":"weekday","limitMinutes":120,"bedtime":[1320,360]}` |
| `/api/parental/remove` | `{"name":"Example"}` |

Reservation requests create or update by MAC and default to enabled.
Use false to unblock, unassign or resume. Blacklist enforcement applies to
all stored rules. Check the list first to avoid blocking your own access.
An active allowlist prevents changing modes here.

For `hours`, pass the current profile name or null for an unassigned device.
Each period accepts an allowed range in minutes after midnight on the same
day or null to clear it. Set `enableControls` to true to allow enabling
parental controls if currently off.

Profile levels are `child`, `preteen`, `teen` and `adult`. Schedules replace
the time settings for `weekday` or `weekend`. Bedtime uses minutes from
midnight in router local time. The example runs from 22:00 to 06:00.
Send null for either limit or bedtime to disable that feature.

POST returns 403 for a foreign origin, 401 for missing or invalid authentication, 400 for invalid input
and 502 for router failures. Writes were tested with a simulator only.
Multi-step operations such as profile creation can partially succeed.
Check the router before retrying a failed request.

## Router protocol

These observations come from the router's own login page, `tpEncrypt.js`,
`proxy.js` and live requests. The web interface uses TP-Link's encrypted
JSON protocol and a TR-181-style Device:2 object model. Firmware changes
can affect object names and response formats.

1. POST to `/cgi/getGDPRParm` for the RSA public key and sequence.
2. Send the password-only login to `/cgi_gdpr?9`. The JSON contains an
   empty `UserName`, a Base64 password and the string action `"1"`.
3. Read the session cookie, then GET the home page for the token.
4. Use the cookie and `TokenID` for subsequent encrypted POSTs. The body
   contains `sign` and `data` lines. The firmware uses AES-128-CBC for the
   JSON and RSA for the session parameters, password digest and sequence.
   See [the codec](backend/src/encryptedSession.js) for exact framing.

The client serializes requests, checks the session with `/cgi/clearBusy`
before reuse and logs out on normal shutdown. Signing in through the web
interface can interrupt the session.

| Method in the client | Operation | Example object |
| --- | --- | --- |
| `get` | `go` | `DEV2_DEV_INFO` |
| `list` | `gl` | `DEV2_HOST_ENTRY` |
| `children` | `gs` | `DEV2_FW_CHAIN_RULE` under a firewall chain |
| Internal session calls | `cgi` | `/cgi/logout` |
| `set`, `add`, `remove` | `so`, `ao`, `do` | `DEV2_DHCPV4_POOL_STATICADDR` |
| `save` | `op` | `ACT_SAVE_CFG` |

The router identifies instances with a comma-separated `stack`. Child
queries pass the parent's stack as `pstack`. Match statistics to their
associated records by stack within a snapshot. Array positions can differ.

## Extending the API

Add a named handler in [resources.js](backend/src/resources.js) and select the
fields it should expose. The HTTP service only accepts registered routes.
For example, this read returned DSL line information on the tested unit.

```js
const lines = await api.list('DEV2_DSL_LINE');
return { lines: lines.map(({ linkStatus, downstreamNoiseMargin }) => ({
  linkStatus, downstreamNoiseMargin,
})) };
```

Tests run offline with a simulated router and disposable encryption keys.
Use `npm run dev` to restart automatically when source files change.
