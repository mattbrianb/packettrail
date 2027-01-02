# Packet Trail

By Matthew Burnett · v1.0.0 · MIT licence

Packet Trail shows which apps are using your connection, where their traffic
goes and how much data moves in each direction. Select an app to inspect its
connections, trace a route or track latency over time. In Networks, select a provider to see the remote IPs your computer contacted. On Windows and macOS, set per-app download, upload or combined limits from the Applications tab.

**[Download Packet Trail](https://mattbrianb.github.io/packettrail/#download)** ·
[Try the interactive demo](https://mattbrianb.github.io/packettrail/#demo) ·
[Official release and checksums](https://github.com/mattbrianb/packettrail/releases/tag/v1.0.0) ·
[Code signing policy](https://mattbrianb.github.io/packettrail/policies.html#signing) ·
[Privacy policy](https://mattbrianb.github.io/packettrail/policies.html#privacy) ·
[Donate](https://paypal.me/matthewbrianburnett)

Read download and upload rates side by side, with session totals and peak rates below each reading. The latency strip shows your running monitors on every tab.

**Updated v1.0.0** · Table headings and values now line up on the left, even after resizing or sorting. Unpin a remote IP from its row or beside Monitor while details are open. Resetting the last bandwidth limit in Tools preserves custom column widths. If you already have v1.0.0, download the current build manually to get the fix.

### Find a game's server

1. Open **Applications**, choose the game and sort its connections by traffic.
2. In **Remote IPs**, find the destination and choose **Pin** beside its address. The table pauses while capture continues.
3. Copy the IP, run Ping or MTR, or add a monitor from the pinned row. **Unpin** resumes automatic updates unless you paused the table yourself.

<picture>
  <source media="(prefers-color-scheme: light)" srcset="docs/assets/apps-light.png">
  <img src="docs/assets/apps-dark.png" alt="Applications ranked by live traffic, with download and upload charts above the table">
</picture>

<details>
<summary>Explore Remote IPs, Networks, Monitors, Tools and System with sample data</summary>

**Remote IPs** groups connections by destination so you can see which apps share a server.

![Remote IPs with hostnames, network owners and traffic totals](docs/assets/ips-dark.png)

**Networks** combines Overview, Performance and Peering. Select an operator to inspect its prefixes, IPs and exchange presence.

![Networks overview with traffic, RTT, packet loss and shared exchanges](docs/assets/asns-dark.png)

**Monitors** shows a small latency graph for each target. Select a row to inspect spikes and missed replies on its timeline.

![Monitors with an expanded latency timeline](docs/assets/monitors-dark.png)

**Tools** shows a summary above the diagnostic output. Globalping compares average response times with bars beside the measured values.

![Globalping comparison and probe output](docs/assets/globalping-dark.png)

Use the collapsible sidebar for workspaces and Quick tools, or press **Ctrl+K** to search. The **Support** link opens GitHub Sponsors and PayPal options.

**System** opens on Overview. Jump to processes sorted by memory, check the busiest connected adapter or compare free space across drives. Use Network adapters, Disks or Processes to inspect one table at a time. Ctrl+K jumps directly to each view.

![System dashboard showing resource use and network activity](docs/assets/system-dark.png)

</details>

## Choose a download

| Platform | Available builds |
|---|---|
| [Windows 10 or 11](#quick-start-windows) | x64 installer with offline GeoIP data or portable ZIP. Both use a built-in iperf3 client. |
| [macOS](#linux-and-macos) | Apple silicon and Intel ZIPs, or the Terminal installer |
| [Linux](#linux-and-macos) | x64 and ARM64 archives. The desktop window uses WebKitGTK 4.1. |

Windows is the primary platform. Capture details depend on your operating
system and permissions. See [Linux and macOS](#linux-and-macos) for differences.

## What stays on your computer

Packet Trail stores traffic history locally. Country, city and network lookups
use local databases. If the files are missing, use **Settings → Download latest**.
Packet Trail also checks for database refreshes after upgrades.

Reverse DNS uses your resolver. Opening Networks sends AS numbers to PeeringDB.
ISP detection can probe 1.1.1.1. Packet Trail checks GitHub for releases at
launch and every 12 hours. Diagnostics and monitors contact their targets.
Globalping uses an online probe directory and sends your test parameters to
the service when you run a comparison. Speed tests transfer data to and from
Cloudflare or your chosen iperf3 server.

## Quick start (Windows)

1. Download `packettrail-windows-x64-setup.exe` from the
   [official release](https://github.com/mattbrianb/packettrail/releases/tag/v1.0.0).
   In PowerShell you can download the installer directly:

   ```powershell
   curl.exe -fL --retry 3 -O https://github.com/mattbrianb/packettrail/releases/latest/download/packettrail-windows-x64-setup.exe
   ```

   Verify its SHA-256 against the published `SHA256SUMS.txt` and run the installer if the hashes match.
   A command-line download may help when a browser download fails; it does not
   bypass security software or computer policy.
2. Open Packet Trail from the Start menu. If Windows warns or blocks it, read
   [Security warnings and trust](#security-warnings-and-trust) before proceeding.
3. Windows shows a UAC prompt.
   - **Yes** gives full capture: bytes per app, per remote IP, TCP and UDP,
     plus DNS names.
   - **No** gives connections-only mode: apps and remote IPs are listed, but
     with no byte counts and no UDP. You can switch later with the
     **Restart as administrator** button.
4. The dashboard opens in its own window. Closing the window stops the
   monitor.

**Why admin?** Per-process byte counts come from the Windows kernel's network
event provider (ETW `Microsoft-Windows-Kernel-Network`). Windows only lets
administrators enable it. Membership of *Performance Log Users* is not enough
for this provider.

**Check that capture works on a PC:** open an *administrator* terminal and run:

```
packettrail.exe --selftest 20
```

Browse a little while it runs. It prints the top apps and remote IPs with byte
counts and saves the report in the Packet Trail data folder.

## Security warnings and trust

Packet Trail's Windows executable is unsigned, and its macOS app is ad-hoc
signed but not notarised. Some computers may warn or block it on first run.
A successful run on the development PC does not establish that other
computers will accept it.

- **Download from the official release:** use the links above. Compare the
  downloaded archive's SHA-256 with its entry in the release's
  `SHA256SUMS.txt`. On Windows, for example, run
  `Get-FileHash .\packettrail-windows-x64-setup.exe -Algorithm SHA256`.
  A matching checksum confirms the archive matches the published download;
  it is not a security scan or a guarantee that the app is safe.
- **First-run warnings:** the operating system may offer an option to approve
  an unfamiliar app. Only proceed after checking the download's origin and
  understanding the warning. Some policies do not permit an override.
- **If security software blocks or quarantines it:** keep the detection
  details and submit the file for review to your security software provider.
  Do not assume a detection is a false positive or disable protection to
  run the app. On a managed computer, ask your IT team to review it.
- **Platform testing:** Matthew has tested Packet Trail on Windows and macOS. Linux desktop testing by users is still welcome.

## Using the dashboard

New users get a **guided tour** the first time the app opens (Back, Next,
Esc to leave). The **?** button in the toolbar, or **F1**, opens **Help**:
the views, what each column means, diagnostics, keyboard shortcuts, what
leaves the PC, troubleshooting, and a button to replay the tour.

| Area | What it shows |
|---|---|
| Toolbar | Capture status (with an inline *Restart as administrator* button when byte counts are unavailable), period (*Live, 1H, 24H, 7D, 30D, All*), bps ↔ B/s, appearance (*System, Light, Dark*), help, settings |
| Overview | Current download and upload rate with totals, plus the traffic chart. *Live* shows per-second traffic for the last 5 minutes; other periods show the average rate over the period for all apps. Hover the chart for exact values. |
| **Applications** | Every process with network activity, with its own icon (extracted from the executable on Windows), 60-second sparkline, PIDs, current ↓/↑ rate and the combined **Total rate** (sort by it to catch whatever is using the most bandwidth right now; it re-sorts live), bytes down/up/total, number of remote IPs and endpoints, first and last seen. Click an app to open its details. |
| App detail | Resize the side panel by dragging its edge. Scroll through connections independently of the application list. Click another app to switch. Click the same app again, anywhere outside the panel, the ✕ or Esc to close it; the toolbar (period, units, appearance) leaves it open. Shows the app's rates, totals, RTT and loss as tiles, its traffic chart, and **every remote IP / port** it talked to: protocol, direction, DNS hostname, rates, bytes, path quality, country, city, ASN, AS organisation, reverse DNS, first and last seen. |
| **Remote IPs** | The same, aggregated per remote IP across all apps, with country flags, the apps and ports involved. *Hide LAN / private* removes RFC 1918, CGNAT, link-local and similar ranges. Click a row for full details. |
| **Networks (ASN)** | Use Overview for volume, Performance for rates and TCP quality, or [Peering](#peering) for off-net traffic and shared exchanges. |
| **Monitors** | See [Path quality, peering and monitors](#path-quality-peering-and-monitors). |
| **Tools** | Run local diagnostics, compare Globalping probes, measure throughput and manage app bandwidth limits. See [Tools tab](#tools-tab). |
| **System** | CPU, memory, disks, network adapters, the TCP/IP stack and processes, with a list of things worth checking. See [System monitor](#system-monitor). |

- **Search** with Ctrl+K (⌘K on macOS). Use a table's filter to narrow the current view.
- Drag a header divider to resize a column and shift the remaining columns together.
  **Columns** lets you select individual fields or use presets such as
  *All*, *Traffic* and *Latency* where available. Apply your selection to
  update the table. **Density** beside **Export CSV** switches between
  *Compact* and *Comfortable* rows.
- **Period:**
  - *This session (live)* is in-memory data since the monitor started; tables
    refresh every 2 s.
  - *Last hour / 24 hours / 7 days / 30 days / All history* come from the
    history database and include previous runs.
- **Pause** freezes the current traffic table while capture and diagnostics
  continue. Open an app and pause its connections to sort by total bytes,
  copy an IP or run a test. Opening details also pauses the parent list
  until you close them or choose **Resume**. A manual pause stays in place
  when you close details. Changing the time range resets paused tables.
- **Sorting:** click any column header to sort; click again to reverse. IPs
  sort numerically, and empty values always sort last. Each table remembers
  its sort.
- **Filter:** type in the filter box to narrow a table. It matches any column
  (IP, hostname, country, `AS13335`, app name, …). Separate words with spaces
  and a row must match all of them. Press `/` to jump to the filter.
- **Export CSV:** saves the current table (current period, filter and sort,
  *all* rows) to your Downloads folder.
  - Numbers are raw: bytes and bytes/s as integers, so locale decimal
    separators don't matter.
  - Times are `YYYY-MM-DD HH:MM:SS` local time.
  - The file is UTF-8 with a BOM so Excel opens it correctly. The delimiter is
    your Windows list separator.
- **Details panel:** click a row in *Remote IPs* or *Networks* (or
  press Enter on it) to open its details in an inspector panel that slides in
  from the right, while the table stays usable on the left. Click another row
  to switch. Click the same row again, anywhere outside the panel, the ✕ or Esc to
  close it; the toolbar (period, units, appearance) leaves it open. Inside an app's
  panel, its endpoint rows expand in place instead.
  - For an IP: every hostname apps looked up for it, reverse DNS, routed
    prefix, ASN, location with flag, traffic, and which apps and ports used
    it.
  - For a network: the prefixes carrying your traffic and its busiest IPs.
    Click one of those IPs to jump to it.
  - Press Esc to close. Nothing opens an external website.
- **Diagnostics:** every IP panel has *MTR*, *Traceroute*, *Ping* and *TCP ping* tools.
  To test an address that isn't in the tables, use the [Tools tab](#tools-tab).
  - **MTR** probes every hop each second and keeps loss, last, avg, best,
    worst and stdev per hop. Each hop shows its reverse DNS, ASN,
    organisation and location, plus a best/avg/worst latency bar.
  - **Traceroute** maps the path once (three probes per hop).
  - MTR and traceroute results start with a **path diagram**: your PC on the
    left, then each hop as a dot with its latency, grouped into coloured
    bands per network (your LAN, your ISP, an internet exchange, transit,
    the destination). Yellow and red dots mark hops with loss, and a dashed
    line marks hops that didn't answer. Network bands show the compact ASN;
    hover a band or dot for the full organisation name. Exchange LANs that aren't announced in BGP are recognised from
    their reverse DNS (for example `….ixp.durban`). Private addresses count
    as **your LAN** only until the path first leaves it: a later hop that
    answers from a private address is a provider's router. It is shown
    inside the network whose hops surround it, or as **Private IPs** when
    the networks on each side differ.
  - **Ping** shows loss, min/avg/max and jitter, with an RTT bar strip.
  - **TCP ping** times the TCP handshake to a port, for paths that filter
    ICMP. It defaults to the port the app used.
  - *Copy results* gives an mtr-style text report.
  - Probes go only to the IP you chose, and a run stops when you close the
    panel, start another test in the Tools tab, or after 15 minutes. At most
    four run at once.
  - On Windows these use the same system ICMP API as `ping.exe` and
    `tracert.exe`, so they work without admin. On macOS they also work as a
    normal user. On Linux, MTR and traceroute need root to see intermediate
    hops.
  - The first round walks outward a few hops at a time and stops at the
    destination, and probes leave a few milliseconds apart. A burst of pings
    to one host gets rate-limited, which would show up as false loss on the
    last hop.
- **Copying:** IPs are plain selectable text. Live updates pause while you have
  text selected in a table, so a selection isn't wiped by the 2-second
  refresh. Every IP, hostname, prefix and ASN has a copy button (it appears on
  hover in the tables). *Copy details* copies the whole panel as text.
- **Port column:** `→ 443` means the app connected *out* to remote port 443.
  `← 3389` means a remote host connected *in* to local port 3389. Inbound
  traffic is grouped by local port, so a server doesn't produce one row per
  client port.
- **Appearance:** *System* follows Windows, while *Light* and *Dark* override
  it. The window's title bar follows the choice. The setting is remembered,
  and the app also respects Windows' reduce-motion, transparency-effects and
  high-contrast settings.
- **Traffic colours and glow:** *Settings → Appearance* sets the download
  and upload colours:
  - A choice is a whole data palette: it colours every chart and data bar.
    Download and upload use its two named colours; on the System tab CPU and
    the per-core bars follow download, disk follows upload, and two matching
    colours cover memory and kernel time, and TCP retransmits. Buttons stay
    blue.
  - Seven presets, download colour first, each graded like a film look:
    *Blue & ice* (default), *Green & yellow* (phosphor green and gold), *Green & red*
    (emerald and crimson), *Blue & red*, *Cyan & magenta* (neon), *Lime &
    purple* and *Blue & orange*. Lines and dots use
    vivid shades; small text uses a darker shade of the same colour in
    light mode so it stays readable (4.5:1 contrast or more). Green & red is
    the hardest pair for colour-blind viewers. Pairs with red, yellow or
    green share those colours with the status dots.
  - *Custom*: pick any two exact colours with the colour picker, or type hex
    codes such as `#43afff`. They are used as-is in both light and dark
    mode, and an inline note warns when a colour would be hard to read in
    either.

  Status dots and loss figures always stay green, yellow and red. *Glow in
  dark mode* turns the soft halo around chart lines and status dots on or
  off.
- **Units:** decimal (1 MB = 1,000,000 bytes, 1 Mbps = 1,000,000 bit/s).
- **Byte counts** are payload bytes: TCP/UDP data without IP/TCP/UDP headers.
  Totals are therefore a few percent lower than interface or router counters.
  TCP retransmissions are not counted twice.

### Tools tab

Choose a one-off test in the sidebar. For ongoing checks, use [Monitors](#monitors).
Ping, MTR and TCP ping offer 1, 4, 10, 20 or 30 samples or rounds.

| Tool | How to use it |
|---|---|
| Ping | Enter up to three IP addresses or hostnames, separated by commas, to compare latency and loss. |
| MTR | Run several rounds to see whether loss or delay at a hop continues to the destination. |
| Traceroute | Trace the path once. Explore the hops in [Path, Map or Globe](#route-geography). |
| TCP ping | Enter a host and port (1–65535), or paste `example.com:443`. Packet Trail checks that the port accepts connections before timing TCP handshakes. If it cannot connect, it stops and explains why. |
| Globalping | Compare results from remote probes with the view from your computer where supported. |
| Speed test | Measure download and upload separately and compare recent results. |
| App bandwidth limits (Windows) | Run Packet Trail as administrator. Right-click an application and choose **Set bandwidth limits**. Set download, upload or a shared **Total** for both directions. Leave a field blank for no cap. Use **Tools → App bandwidth limits** to remove individual limits or reset all. Limits end when Packet Trail closes. |
| App bandwidth limits (macOS, prototype) | Right-click an application and choose **Set bandwidth limits** to cap its download, upload or total. macOS asks for an administrator password. The limits end when Packet Trail closes. They apply to the servers the app connects to, so the start of the first connection to a new server can slip through, and UDP without a fixed remote address is not limited. Security or VPN software that manages the macOS packet filter (pf) can conflict with them. |

#### Windows bandwidth limits

The first limit loads the bundled [WinDivert](https://reqrypt.org/windivert.html)
driver. Keep the portable app with its `tools` folder. Limits apply across
processes using the same executable path. Packet Trail checks socket ownership
every 250 ms, so brief connections can finish before a limit takes effect.
Loopback, ambiguous shared ports and shared Windows services are excluded.
The cap counts IP headers. Download limits pace delivery to the app after
packets reach the PC, so incoming UDP can still use the connection.
Closing Packet Trail removes its active filters. If a Windows QoS upload
policy from another build is still active, restarting Windows clears it.

#### Globalping

Choose the target and probe locations on the left. Results appear alongside the controls on wide windows and underneath on smaller screens.

![Globalping local and remote ping results](docs/assets/globalping-dark.png)

Choose Ping, Traceroute, MTR, DNS or HTTPS and enter a public target.
Locations start empty. Choose a city or country, or enter `AS8075+ZA` to
request probes on Microsoft's network in South Africa. Both conditions
must match. Availability depends on which probes are online.

Select up to 10 remote probes. Ping, DNS and HTTPS also run from **This PC**
so you can compare local and remote results. Review **What gets shared?**
before submitting a test.

#### Speed test

Select **Run speed test** to start. Cloudflare selects the test server automatically. The download and upload
charts and progress bars show each direction separately.

Cloudflare uses **sampled throughput**. It reports the 90th percentile of
seven transfers per direction, using about 62 MB in total. The result reflects
the faster samples in each direction. The live chart shows the running rate,
so the last point can differ from the reported speed.

To test a specific server, select **Custom iperf3 server** and enter its host
and port. Each direction runs for 10 seconds and reports average throughput.
On Windows the client runs inside Packet Trail. Install iperf3 separately on
macOS and Linux. Use `--iperf3` to specify its absolute path.

## Path quality, peering and monitors

### Path quality (passive)

Traffic tables offer three path-quality columns. **Columns → Fit to width** adapts the visible fields to the window. Choose **Latency** to focus on connection quality or **All** to see every field. No probes are sent; the numbers
come from the operating system's own TCP statistics.

- **RTT:** the average TCP round-trip time.
- **Loss ↓ (est.):** the download side. It is the share of received segments
  where your PC saw a gap in the incoming data (a duplicate-ACK episode), so
  packets were lost or reordered on the way *to* you. Yellow above 0.5%, red
  above 2%. This is the useful one for download-heavy traffic such as
  streaming, updates and browsing, where your PC sends almost nothing and so
  has nothing to retransmit.
- **Retrans ↑:** the upload side. It is the share of sent bytes TCP had to
  retransmit. Yellow above 1%, red above 5%.

The app panel and the IP panel show the same figures as tiles.

| | Retrans ↑ | Loss ↓ | RTT |
|---|---|---|---|
| Windows | ETW Kernel-Network retransmit events (admin) | TCP extended statistics: duplicate-ACK episodes ÷ segments received, sampled every 5 s (admin) | TCP extended statistics, smoothed RTT (admin) |
| Linux | `tcp_info` total retransmits / bytes retransmitted (kernel 4.19+) | not available | `tcp_info` smoothed RTT |
| macOS | `nettop` `re-tx` column | not available | `nettop` `rtt_avg` column |

In connections-only mode (Windows without admin) these columns stay empty.
Loss ↓ is an estimate: reordering also triggers duplicate ACKs, and one
episode can cover several lost packets.

### Peering

In **Networks**, switch between **Overview**, **Performance** and **Peering**.
Overview and Performance include local and unidentified traffic. Peering
focuses on external networks with an ASN.

Select a network to open its side panel. Choose **Remote IPs** to search
addresses, hostnames or apps. **Open filtered list** shows the full Remote IPs
table for that exact ASN and time period. Choose **← Networks** to return
to the selected provider. Use the up and down arrows to compare providers.

**Exchange map** shows shared exchange presence. It cannot confirm that
your traffic crossed an exchange. Use **Route map** to trace the path.

- **Your network:** found automatically from the first public hop on the path
  to 1.1.1.1. That is, it's the network of the router that hands you to the
  internet. Open **Your network** in the summary and select **Change** to enter your own AS numbers instead. That's
  useful if you work for the ISP or use a VPN; for example, add your
  employer's or VPN provider's AS number so its traffic counts as on-net.
- **Traffic mix:** on-net (your AS numbers), off-net and local/private
  traffic, plus how concentrated the off-net traffic is.
- **Off-net networks:** ranked by volume with share, rates, bytes, RTT and
  retransmits. **Share** is a network's downloaded + uploaded
  bytes divided by all off-net bytes in the selected period: of everything
  this PC exchanged with networks outside your own, how much went to this
  one. Traffic to your own network (on-net) and LAN addresses isn't counted,
  because peering can't move it. A line above the table shows the off-net
  total it is measured against. A high share with no shared exchange is
  where peering would move the most traffic off transit. For the top 25 networks it adds PeeringDB data: network type,
  peering policy, exchange count, the **exchanges you have in common**, and a
  short peering hint such as "Open policy, 4 common IX". Click a row to see
  every exchange with port speed and route-server peering in the details
  panel; shared ones are listed first.
- **Route map:** click *Route map* to trace the path to the busiest IP of each
  of your top 8 networks (4 at a time, two probes per hop, about a minute in
  total). The paths are merged into one tree, so you can see where they share
  your ISP's routers, where each one **leaves your network** (ringed dot), and
  whether it goes through an internet exchange or a transit network. A table
  below lists, per network, the traced IP, the exit router, the next network,
  whether an IX was used, the hop count and the RTT.
- **What leaves your PC:** PeeringDB lookups send the AS numbers being looked
  up to peeringdb.com. They are anonymous and batched: up to 10 networks per
  request, one request every 4 s. If PeeringDB asks clients to slow down
  (HTTP 429), the monitor waits as long as it's told and the note above the
  table says so. Results are cached in the history database for 7 days
  (1 day for networks without a record). Detection sends a handful of ICMP
  probes towards 1.1.1.1, at most every 6 hours. The route map sends normal
  traceroute probes to the 8 chosen IPs, only when you click it.

### Monitors

Monitors keep checking targets while you use other tabs. Expand a monitor to inspect its timeline. Pausing keeps the last reading visible.

- **Adding monitors:** type an IP or hostname and choose *Ping* (ICMP) or
  *TCP* (handshake to a port), with an interval of 1–30 s. You can also click
  one of the suggestions (your default gateway, your DNS servers, 1.1.1.1,
  8.8.8.8), or **Monitor** in any IP's Diagnostics card.
- **Each card** shows last, average, min/max, jitter and loss, plus a chart:
  a min–max band, the average line, and red marks for loss. The chart follows
  the period selector. *Live* plots up to 600 recent probes. The timeline
  shows its duration. Live statistics and status cover the last five minutes.
  Other periods use stored history.
- **Overview:** the first four monitors also appear as status chips. Green
  means healthy. Yellow shows either the loss percentage or a latency spike
  with the peak in milliseconds. A peak above four times the average and more
  than 50 ms above it can trigger a warning even with zero loss. Red means
  at least 20% loss or three missed probes in a row.
- **Limits and controls:** up to 20 monitors. Pause/resume with the button on
  the card; removing a monitor (click ✕ twice) deletes its history.
  **Pause all** (top right of the list, next to the running count) stops
  probing for every monitor at once and keeps their history; it turns into
  **Resume all** once everything is paused, which restarts every monitor,
  including any you had paused one by one. The paused state survives a
  restart of the app.
- **Hostnames** are re-resolved every 5 minutes.

## System monitor

The **System** tab helps rule the PC itself in or out when the network looks
bad. It samples every 2 s in the background and keeps 15 minutes of history.

- **Tiles:** CPU, memory, disk activity and TCP retransmits over the last
  minute, each with a 5-minute sparkline.
- **Things to look at:** plain-language findings, worst first. Short spikes
  are ignored; most checks need a condition to last about 30 s.

  | Check | Flags when |
  |---|---|
  | CPU | above 75% (yellow) or 90% (red) for 30 s; or one core pinned near 100% while the total is low |
  | Interrupt / DPC time (Windows) | above 8% for 30 s. That is usually a network, Wi-Fi, storage or audio driver, and it causes latency spikes. |
  | Memory | above 85% / 92% used; commit charge above 90% of the limit; heavy swap use |
  | Disk space | under 2 GB free, or under 10% and under 20 GB |
  | Disk activity | busy above 90% for 30 s, or average response time above 50 ms |
  | Adapters | any packet errors in the last minute; a steady stream of discards; a link over 85% utilised; Ethernet negotiated at 100 Mbit/s or less (cable or port problem); Wi-Fi link rate under 50 Mbit/s |
  | TCP | more than 2% of sent segments retransmitted over the last minute, once there's real traffic (≥ 3,000 segments and ≥ 30 retransmits, so a few SYN retries to a dead host don't count) |
  | UDP | datagrams dropped because an app's receive buffer was full |

  When a check fires while you're on another tab, the *System* tab shows an
  yellow or red dot.
- **Last 15 minutes:** CPU, memory and disk-busy percentages on one chart.
- **Processors:** per-core load, and the split between user, kernel, DPC and
  interrupt time (Windows) or user, system, IRQ, I/O wait and steal (Linux).
- **TCP / IP stack:** machine-wide segments in and out, retransmitted share,
  established connections, resets sent, failed connection attempts, TCP
  receive errors, and UDP traffic and drops.
- **Network adapters:** type (Ethernet, Wi-Fi, VPN, virtual), link speed,
  current rates, utilisation of the link, errors and discards (last minute and
  since boot), MTU and MAC.
- **Disks:** used, free and size per volume.
- **Processes:** CPU (share of the whole machine), memory (private working
  set), I/O rate, threads and handles. The capture adds each process's own
  network rate. Searchable, sortable and exportable like the other tables.

To end a process, right-click it (or a group) in the live Processes view, or point at the row and use its **⋯** button. Review the names and PIDs before confirming. Ending processes can lose unsaved work. On macOS and Linux, **End process** asks the program to quit and **Force quit** stops it at once; processes owned by the system or another user need Packet Trail to run as root.

Where the figures come from:

| | Windows | Linux | macOS |
|---|---|---|---|
| CPU | `NtQuerySystemInformation` per-processor times, including DPC and interrupt | `/proc/stat` | `iostat` (total only, no per-core) |
| Memory | `GlobalMemoryStatusEx` | `/proc/meminfo` | `vm_stat`, `sysctl` |
| Disk activity | Performance counters (PhysicalDisk) | `/proc/diskstats` | `iostat` (MB/s only) |
| Adapters | `GetIfTable2` | `/proc/net/dev`, `/sys/class/net` | `netstat -ibn`, `ifconfig` |
| TCP / UDP stack | `GetTcpStatisticsEx`, `GetUdpStatisticsEx` | `/proc/net/snmp` | `netstat -s` |
| Processes | `NtQuerySystemInformation` | `/proc/<pid>` | `ps` |

Viewing these system metrics does not require admin rights. On Linux, other users' process I/O and paths
need root.

## Command-line options

```
packettrail.exe [options]
  --browser        open the dashboard in your default browser instead of a window (uses less RAM)
  --headless       no UI; capture in the background and serve the dashboard (print its URL)
  --no-elevate     do not show the UAC prompt at start (connections-only unless already admin)
  --limited        force connections-only mode
  --port N         dashboard port on 127.0.0.1 (default 47810; a free port is used if taken)
  --data DIR       data folder (default: stable per-user Packet Trail folder)
  --retention N    days of history to keep (default 90)
  --loopback       include 127.0.0.1 / ::1 traffic (e.g. app -> local proxy/VPN client)
  --selftest N     capture for N seconds, print a diagnostic report, exit
  --demo           test aid: real connections with synthetic byte counts, stored in packettrail-demo.db
                   (shows the computer name as DEMO-PC, for screenshots)
  --no-geoip-download
                   skip automatic GeoIP refresh after upgrading
  --iperf3 PATH    absolute path to the iperf3 client
  --install        Linux only, add the application menu entry
  --uninstall      Linux only, remove the application menu entry
  --version
```

If the monitor is already running, starting it again opens the running
instance's dashboard in your browser instead of starting a second capture. The dashboard
listens on `127.0.0.1` only. It rejects requests with a foreign `Host` header
and cross-site POSTs.

## Resource use (example measurements)

| | RAM (private) |
|---|---|
| Monitor process (capture, history, web server, system sampler) | ~68 MB |
| Built-in window (WebView2, GPU disabled to save memory) | ~130 MB more |
| `--browser` mode | only one tab in your existing browser |

With the System tab open and refreshing every 2 s, the monitor process used
about 0.2% of one core on a 12-thread PC in demo mode. These figures were
measured in demo and connections-only mode. CPU and memory
under real ETW capture on a busy link have not been measured yet. ETW
delivers one event per send/receive, so expect more CPU during large
downloads.

If RAM is tight, use `--browser`, or `--headless` and open the URL when you
need it.

History is stored at 5-minute resolution for two days, then rolled up into
hourly buckets. Data older than `--retention` days is deleted. Growth is
estimated (not yet measured) at a few MB per busy day.

## App updates

Packet Trail checks the public GitHub release at launch and every 12 hours. When
there is a newer stable version, a notice appears above the dashboard. Open it
to read the release notes. *Download update* saves the build for your platform
in your Downloads folder (or the local data folder's `updates` subfolder when
Downloads is unavailable) and verifies it against the SHA-256 digest
published with that release. This checks the file against GitHub's release
metadata; the app is not independently code-signed. On Windows, opening the
update from the app stops capture, saves history and closes the monitor before
Setup opens, so Setup can replace the executable. On macOS and Linux the app
shows the verified archive for you to install. It never installs silently.
*Check now* in Settings retries a failed check or looks for a just-published
release. The release request contains no history or test results.

## Data folder

The default folder is `%APPDATA%\packettrail` on Windows,
`~/Library/Application Support/packettrail` on macOS and
`~/.config/packettrail` on Linux. It is independent of the app installation.
Use `--data DIR` to choose another folder.

| File | Purpose |
|---|---|
| `packettrail.db` | SQLite history. Tables: `apps`, `flows` (5-minute buckets per app × protocol × remote IP × port × direction, hourly after 2 days), `app_series` (per-app per-minute totals), `ipinfo` (cached reverse DNS and DNS names), `monitors` and `monitor_series` (per-minute results), `peeringdb` (cached records), `meta` (settings such as your own AS numbers). `flows` also holds retransmitted bytes, RTT sums and download-loss counters. Open it with any SQLite tool for your own queries. |
| `dbip-city-lite.mmdb`, `dbip-asn-lite.mmdb` | Offline GeoIP and ASN databases. Use *Settings → Download latest* to update them (published monthly). MaxMind `GeoLite2-City.mmdb` / `GeoLite2-ASN.mmdb` are used instead if the DB-IP files are absent. |
| `packettrail.log` | Start-up and error log |
| `webview2\` | Cache of the built-in window |

Close Packet Trail before copying the folder to another PC. Deleting the folder removes your local history and settings.

## How it works

| | Windows | Linux | macOS |
|---|---|---|---|
| Bytes per process and remote IP | ETW `Microsoft-Windows-Kernel-Network`, real-time session (admin) | `sock_diag` netlink: per-socket kernel counters (`tcp_info` bytes_acked / bytes_received), polled every second | `nettop` per-socket counters (TCP, UDP and QUIC), read about once a second |
| UDP | ETW (admin) | AF_PACKET socket with a UDP-only BPF filter, attributed via the UDP socket table (root) | `nettop` |
| Short-lived TCP connections | always seen | caught via sock_diag destroy notifications (root); without root, connections shorter than 1 s may be missed | may be missed (2 s polling) |
| "Hostname the app looked up" | ETW `Microsoft-Windows-DNS-Client` event 3008 (per process), plus the Windows DNS cache | parsed from DNS responses on UDP/53, including systemd-resolved's 127.0.0.53 (root) | not available (reverse DNS only) |
| Without admin/root | connections only (TCP table), no bytes | TCP bytes; only your own processes map to an app, others show as `(user …)`. No UDP, no DNS names. | should work (nettop normally needs no root) |

Enrichment covers every public IP:
- Country, region and city from DB-IP Lite City.
- ASN and organisation from DB-IP Lite ASN.
- Reverse DNS (PTR) via your system resolver: 4 parallel lookups, cached for
  7 days (failures for 1 day).
- Private, loopback, link-local, CGNAT, multicast, documentation and reserved
  ranges are labelled and never looked up.

### Things to know when reading the numbers

- **VPN, proxy and acceleration tools** (FortiClient, Windscribe, ExitLag,
  NetLimiter): traffic is attributed at the TCP/UDP socket layer.
  - With a full-tunnel VPN you see each app's traffic to its real destinations
    (inner traffic), plus the VPN client's encrypted traffic to the VPN server.
  - With a local proxy or redirector you see app → `127.0.0.1` (hidden unless
    you use `--loopback`) and proxy-process → real destination.
- **Browsers using DNS-over-HTTPS** (Chrome/Edge/Firefox "Secure DNS") bypass
  the Windows DNS client. The *Hostname (DNS)* column then stays empty for
  them, and *Reverse DNS* is the fallback. Turning Secure DNS off in the
  browser restores the names.
- **svchost.exe** is split per hosted service, for example
  `svchost.exe (wuauserv)`, so Windows Update, Delivery Optimisation and
  similar services are separate rows.
- **"This session"** keeps flows that were idle for more than 6 hours out of
  memory. History is unaffected.

## Linux and macOS

On macOS, the Applications tab groups helper processes under their parent
app and shows its icon. Names such as `Browser.app` and `browser.app` keep
separate traffic histories. Active bandwidth limits appear beside app names.
The Processes table hides metrics the operating system cannot provide.

> The publisher has tested Packet Trail on Windows and macOS. Linux desktop feedback is welcome.

Both open the dashboard in **their own app window**, like on Windows, using
the system's WebKit. If that can't start, Packet Trail uses a Chrome, Edge,
Chromium or Brave app window, and otherwise your default browser.

**macOS, easiest:** paste this into Terminal. It downloads the right build,
checks it against the release's SHA-256 checksum, puts **PacketTrail.app** in
*Applications* and opens it. The script prints the installed app path; its ZIP
download is temporary and removed afterward. Review the script before running
it. Security policy may still block the app:

```bash
curl -fsSL https://mattbrianb.github.io/packettrail/install.sh | bash
```

**macOS, by hand** (`packettrail-macos-arm64.zip` for Apple silicon,
`packettrail-macos-x64.zip` for Intel):

1. Unzip it and drag **PacketTrail.app** to *Applications*.
2. Open it. Packet Trail isn't notarised by Apple (that needs a paid developer
   account), so the first time macOS says it can't verify the developer.
   Click **Done**, then open *System Settings → Privacy & Security*, scroll
   down and click **Open Anyway** next to Packet Trail. On macOS 14 and earlier you
   can instead right-click the app, choose **Open**, then **Open**.
3. On a managed computer, your IT team may need to approve the app.

Terminal alternative for step 2:
`xattr -dr com.apple.quarantine /Applications/PacketTrail.app`. History and
settings live in `~/Library/Application Support/packettrail`.

**Linux** (x86-64 or arm64):

To download the x64 archive with curl:

```bash
curl -fL --retry 3 -O https://github.com/mattbrianb/packettrail/releases/latest/download/packettrail-linux-x64.tar.gz
```

For ARM64, replace `x64` with `arm64` in the download and extract
commands. Then extract and run:

```bash
tar xzf packettrail-linux-x64.tar.gz
cd packettrail-linux-x64
./packettrail --install       # adds Packet Trail to your applications menu, then start it from there
./packettrail                 # or run it directly
sudo ./packettrail            # full capture (all processes, UDP, DNS); opens in your browser
```

The app window needs WebKitGTK 4.1, which most desktops already have
(`sudo apt install libwebkit2gtk-4.1-0` on Debian/Ubuntu,
`sudo dnf install webkit2gtk4.1` on Fedora). Run as root, Packet Trail opens your
browser as the desktop user instead of a root window. The Linux build uses a
`~/.config/packettrail` folder (or `--data DIR` for a custom location).

On macOS and Linux, use *Settings → Download latest* once to install the
free GeoIP databases. After an app upgrade, Packet Trail checks for missing or stale databases on the next launch.

What's weaker than on Windows, and why:
- **Linux without root** has no UDP and no DNS names, and can only attribute
  your own processes. That's a kernel permission rule, not a missing feature.
- **Linux in general** polls TCP counters once a second instead of getting
  per-packet events. eBPF would be more precise, but it needs a C/clang
  toolchain to build the probe, which this project avoids.
- **macOS** depends on the text output of Apple's `nettop`. If a future macOS
  changes that format, capture breaks until the parser is updated. DNS names
  are not captured.
  Security software can carry other apps' connections through a network
  extension. That traffic is shown under the app that opened the connection when
  only one app has that remote endpoint open, and under the extension otherwise.
- **System tab on macOS** is built from `iostat`, `vm_stat`, `netstat`,
  `ifconfig`, `df` and `ps`, because reading the kernel directly would need
  cgo. As a result there's no per-core CPU, no disk busy time or latency, and
  no thread or handle counts. Wi-Fi link speed isn't shown either.
- **Loss ↓** (download-side loss) is Windows-only.

## Licences and attribution

Packet Trail is © 2026 Matthew Burnett. The publisher and copyright appear in the
Windows file properties of `packettrail.exe` (*Details* tab), in Task
Manager, in *Settings → About* and in `packettrail --version`.

The executable is not code-signed, so Windows still shows "Unknown
publisher" when it asks for administrator rights. See
[Security warnings and trust](#security-warnings-and-trust).

Third-party components:

- **IP geolocation by [DB-IP](https://db-ip.com)**: DB-IP Lite databases,
  licensed [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/). Free
  for commercial use with attribution. The dashboard footer carries the
  required link.
- **Country flags**: the
  [Twemoji Country Flags](https://github.com/talkjs/country-flag-emoji-polyfill)
  font (TalkJS, MIT), embedded in the executable.
  - The flag artwork is [Twemoji](https://github.com/jdecked/twemoji),
    licensed CC BY 4.0. Credited in *Settings*.
  - Licence text: `third_party/TwemojiCountryFlags-LICENSE.md`.
- Go libraries:
  - `modernc.org/sqlite` (BSD-3)
  - `github.com/oschwald/maxminddb-golang` (ISC)
  - `github.com/jchv/go-webview2` (MIT)
  - `golang.org/x/sys` and `golang.org/x/net` (BSD-3)
- The tool does not use ip-api.com or any other online lookup service. Those
  are typically non-commercial only.

## Building from source

The Go build produces five native binaries. Windows builds include a native iperf3 client. The optional --iperf3 flag selects an external client instead.

```powershell
.\build.ps1            # vet + tests + build all five targets into .\dist
.\build.ps1 -SkipTests
.\release.ps1          # build, then package installer, zips/tarballs and checksums
```

The website is plain HTML in `docs/`, published with GitHub Pages.

`build.ps1` uses the portable Go in `.toolchain\go` if present, otherwise `go`
from PATH (Go 1.27+). No C compiler is needed. For a Windows installer,
`release.ps1` also needs Inno Setup 7. It uses DB-IP Lite files in
`dist\data`; if they are missing, `go run ./tools/geoipseed -dir dist/data`
fetches and validates them from DB-IP before packaging.

For a public release, push the version tag and create a draft release with the
Windows and Linux packages and `SHA256SUMS.txt`. Run the **macOS app** workflow
manually with that tag. Wait for it to finish and verify the checksum manifest
covers all six packages, including both Mac ZIPs, before publishing the draft.
This keeps the website and in-app updater on a complete release during packaging.

Layout:
- `cmd/packettrail`: entry point, self-test, demo mode, Windows resources
  (icon and manifest).
- `internal/capture`: OS backends behind one `Capturer` interface.
- `internal/core`: live aggregation and rates.
- `internal/store`: SQLite history.
- `internal/enrich`: GeoIP, ASN and PTR.
- `internal/web`: JSON API and the embedded dashboard.

Unit tests cover:
- An end-to-end ETW session test. It registers its own test providers, so it
  needs admin or *Performance Log Users*.
- All payload parsers.
- History rollup and retention.

Website screenshots can be regenerated with `node tools/screenshots.mjs`
(Node.js 22+ and Chrome). They use synthetic fixtures and never read live
traffic. The same command checks the website at desktop and mobile sizes.

## Route geography

MTR and traceroute offer Path and Map views. The map uses the installed City database and bundled Natural Earth outlines; it needs no account, map service or extra geolocation requests. Zoom, drag or use arrow keys to pan, and select a hop for its address, ASN, organisation, location, latency and loss. Live updates preserve the map view. Private, unanswered and unlocated hops stay unmapped. IP locations are approximate; connecting lines do not describe physical cables.


Route geography also offers a rotatable Globe. Both views distinguish database estimates from inferred regions and unknown locations. A curated list recognises common anycast DNS addresses (it is not exhaustive); it never treats a whole ASN as anycast. Known anycast addresses do not receive precise pins.

With at least three replies, a conservative distance/round-trip-time check flags coordinates that conflict with earlier hop estimates. It uses the sum of round-trip times and a generous margin, never subtracts adjacent hop latencies, and cannot establish which database entry is wrong. Two earlier low-latency hops with the same country may support a *likely region* label; this is an inference, not a verified site. Conflicting pins are withheld while original database locations remain in hop details. These checks use existing diagnostic results only, with no extra probes or external requests.
