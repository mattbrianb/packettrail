# Third-party notices

PacketTrail is (c) 2026 Matthew Burnett and released under the MIT licence (LICENSE).

- **IP geolocation by DB-IP** (https://db-ip.com): the DB-IP Lite City and ASN databases, licensed CC BY 4.0 (https://creativecommons.org/licenses/by/4.0/). The Windows installer includes the City and ASN databases. On other platforms and in the portable ZIP, they can be downloaded on request in Settings. Updates are always requested there.
- **Country flags:** the Twemoji Country Flags font (TalkJS, MIT), with Twemoji graphics licensed CC BY 4.0. In the release downloads the full text follows below; in the source it is third_party/TwemojiCountryFlags-LICENSE.md.
- **Native window on macOS and Linux:**
  - webview (https://github.com/webview/webview), MIT, Copyright (c) 2017 Serge Zaitsev and contributors. The prebuilt libwebview libraries are embedded.
  - go-webview (https://github.com/abemedia/go-webview), MIT, Copyright (c) 2025 Adam Bouqdib.
  - purego (https://github.com/ebitengine/purego), Apache-2.0.
- **Native window on Windows:** go-webview2 (https://github.com/jchv/go-webview2), MIT.
- **Go libraries:** modernc.org/sqlite (BSD-3), github.com/oschwald/maxminddb-golang (ISC), golang.org/x/sys and golang.org/x/net (BSD-3).

The website (docs/) uses Ghost Fibers by David Haz (React Bits, https://reactbits.dev), MIT + Commons Clause, as a background. Its licence is in the header of docs/ghost-fibers.js. It is not part of the app.

## Natural Earth map outlines

The bundled world-land.svg is derived from Natural Earth 1:110m land polygons (public domain), projected to longitude/latitude coordinates. Source: https://github.com/nvkelso/natural-earth-vector/blob/master/geojson/ne_110m_land.geojson . Terms: https://www.naturalearthdata.com/about/terms-of-use/ .

## WinDivert (Windows only)

PacketTrail optionally loads WinDivert 2.2.2-A for bandwidth limits.
WinDivert is distributed under GNU LGPL version 3.
The Windows package includes the license and corresponding source in
`tools/WinDivert`. See https://github.com/basil00/WinDivert/releases/tag/v2.2.2.

## go-iperf3 v0.2.0 (https://github.com/appshubcc/go-iperf3)

MIT License

Copyright (c) 2026 litesme

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
