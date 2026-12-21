# Running a public demo server

A public demo is an AXti.me RM on the internet that holds only the demo club, so anyone can try RM and the AXti.me app without being at an event: App Store reviewers, clubs thinking about RM, and volunteers learning a role. The project runs one at **demo.axti.me**. This guide is for whoever looks after that server, or anyone who wants their own.

A club's own RM never needs this. It runs at the event, with no internet.

## What a public demo does

Turn it on with `"publicDemo": true` in the config file (or `AXTIME_PUBLIC_DEMO=1`). To try it from a source checkout beside your usual dev server: `npm run dev -- --env demo`, then open `http://localhost:5193`. Then RM:

- adds the [demo club](demo.md) by itself when it starts, without the setup wizard, which is never shown;
- keeps the demo timer running, so cars are always being queued, started and finished;
- leaves the final results up for 10 minutes after the last heat, then puts the demo back as new and starts again;
- puts the demo back as new with the new date after midnight, so today's event is always today and its PINs never run out;
- refuses password sign-in, for everyone (the demo logins' password is public). People sign in with the event PINs below;
- shows the demo club's sample photos but refuses any change to photos (uploads, approving, hiding, tags, removing), so nobody can post pictures to a public site or take the samples away;
- refuses adding, refreshing or removing the demo, and stopping its timer, from the web;
- turns off live.axti.me, MotorsportReg, the update check and `axtime.local`, whatever the config file says;
- says `"publicDemo": true` in `GET /api/v1/connect`, so the app can show that it's made-up data;
- shows a **Demo guide** panel on every page of the web app, so a visitor who arrives with no one to show them around knows what to try: it says the data is made up and when the day starts again, lists each role below with its PIN, a line on what to do and a **Sign in** button, suggests a short tour, and tips how to watch two roles update live. It sits beside the page on a laptop and over the bottom of the screen on a phone. A visitor can close it (remembered on their device) and open it again from the **Demo guide** button. `GET /api/v1/demo` lists the PINs for everyone here, for the guide.

When the demo is put back as new, everyone signed in with a PIN is signed out and sees the PIN page again. Today's event is made again, often with the same number, so an app should watch for a lost sign-in rather than a new event id.

## Event PINs

| Role | PIN |
|---|---|
| Time Keeper | `111111` |
| Registrar | `222222` |
| Car Queuer | `333333` |
| Cone Counter | `444444` |
| Tech Inspector | `555555` |
| Worker Check-in | `666666` |

Results, run lists and the announcer screens need no PIN.

## Setting one up

A small Linux machine is enough: RM runs on a Raspberry Pi. Any cloud server with 1 GB of memory and Ubuntu or Debian works (for example, the smallest AWS Lightsail plan). Keep it on its own machine, not on a server that runs other services, so nothing a visitor does can reach them.

1. **Point the name at the machine.** Add an `A` record (and `AAAA` for IPv6) for the demo's name, such as `demo.axti.me`, to the machine's address. Allow ports 80 and 443 in the machine's firewall, and nothing else besides SSH. (Using a Cloudflare Tunnel instead, step 4? Skip this step: the tunnel makes the DNS record, and the firewall allows only SSH.)
2. **Install RM as a service.** On a cloud server's minimal Ubuntu, first run `sudo apt-get install -y libatomic1`: the executable needs it, and it isn't there by default. Download the Linux executable from the [releases page](https://github.com/AXtime/axtime-rm/releases), unpack it and run `sudo ./axtime install-service`, as in the [quick start](quick-start.md). The data lives in `/var/lib/axtime`.

   **Or run it from a git checkout, to put any branch, tag, commit or pull request on it with one command** (demo.axti.me runs this way). As root:

   ```sh
   apt-get install -y git curl
   # Node.js, the version in the repository's .node-version (26.14.0 here), checked against its SHA256SUMS
   V=node-v26.14.0-linux-x64
   curl -fsSLO https://nodejs.org/dist/v26.14.0/$V.tar.xz
   curl -fsSLO https://nodejs.org/dist/v26.14.0/SHASUMS256.txt
   grep " $V.tar.xz\$" SHASUMS256.txt | sha256sum -c -
   mkdir -p /opt/node-v26.14.0
   tar -xJf $V.tar.xz -C /opt/node-v26.14.0 --strip-components=1 --no-same-owner
   for b in node npm npx; do ln -sfn /opt/node-v26.14.0/bin/$b /usr/local/bin/$b; done
   # A build user without sudo owns the checkout and runs git and npm, so a package's install
   # script never gets root.
   useradd --system --create-home --shell /usr/sbin/nologin axtime-build
   install -d -o axtime-build -g axtime-build -m 755 /opt/axtime-rm
   sudo -u axtime-build -H git clone https://github.com/AXtime/axtime-rm.git /opt/axtime-rm
   cd /opt/axtime-rm
   sudo -u axtime-build -H git checkout v3.0.0-beta.1
   sudo -u axtime-build -H npm ci --no-audit --no-fund
   sudo -u axtime-build -H env NODE_OPTIONS=--max-old-space-size=1024 npm run build
   node server/src/cli.js install-service
   install -o root -g root -m 755 scripts/deploy-demo.sh /usr/local/bin/deploy-demo
   ```

   On a 1 GB server, add 2 GB of swap first (`fallocate -l 2G /swapfile`, `chmod 600 /swapfile`, `mkswap /swapfile`, `swapon /swapfile`, and the line `/swapfile none swap sw 0 0` in `/etc/fstab`), or the build may run out of memory.

   From then on, `sudo deploy-demo main` (or a tag, a commit, or `pr/290` for a pull request) fetches it, installs and builds it, restarts RM and waits for it to answer. `sudo deploy-demo` alone shows what's deployed. If the new version doesn't build or start, it puts the previous one back and says so. If it can't open the demo data that is there (an older version, say), it starts a fresh demo, keeping the old data in `/var/lib/axtime/replaced-data` until the next time (and puts it back if the fresh demo doesn't start either). A version that answers and then crashes, or doesn't start the demo timer within 90 seconds, counts as not started. It refuses to run if the checkout's owner can use sudo. So use it only on a demo, never on a server with a club's real data. A pull request's code runs on the server, so deploy only one someone has read. When `.node-version` changes, install that Node the same way, move the links in `/usr/local/bin` and run `node server/src/cli.js install-service` again, as root, while a version you trust is deployed (it runs the checkout's code as root): the service runs the Node path written in its unit, and `deploy-demo` warns when the two differ.
3. **Turn on the public demo.** Edit `/var/lib/axtime/axtime.config.json` and add:

   ```json
   {
     "host": "127.0.0.1",
     "publicDemo": true,
     "trustProxy": true
   }
   ```

   `host` keeps RM reachable only from the machine itself, through Caddy. `trustProxy` makes RM count each visitor by the address Caddy passes on, so the rate limits work per visitor instead of treating everyone as one. Then `sudo systemctl restart axtime`. The demo club takes a few seconds to add on first start (about 15 on a small server).
4. **Add HTTPS with Caddy.** Install Caddy from its [install page](https://caddyserver.com/docs/install) (its Debian and Ubuntu package runs it as a service), then put this in `/etc/caddy/Caddyfile`, with your name:

   ```
   demo.axti.me {
       reverse_proxy 127.0.0.1:5181
   }
   ```

   and run `sudo systemctl reload caddy`. Caddy gets the certificate by itself and passes live results' WebSocket connections through.

   **Or, with the domain's DNS on Cloudflare, use a Cloudflare Tunnel instead of Caddy** (demo.axti.me runs this way). In the Cloudflare dashboard, Zero Trust → Networks → Tunnels → Create a tunnel (Cloudflared), run the install command it shows on the machine, and add the public hostname `demo.axti.me` → `http://127.0.0.1:5181`. Cloudflare serves HTTPS, passes WebSockets through, and the machine opens no web ports. Give the demo its own tunnel rather than sharing one with another server, so the demo machine holds nothing that reaches anything else. `trustProxy` works as with Caddy, because `cloudflared` runs on the same machine. Leave Cloudflare's Bot Fight Mode off: it challenges the app's requests.
5. **Check it.** Open `https://demo.axti.me/api/v1/connect`: it should list the demo event and `"publicDemo": true`. Open `https://demo.axti.me`, pick the Car Queuer and enter `333333`.

## Looking after it

- `sudo axtime doctor` prints a health report. `journalctl -u axtime` shows the log, including each time the demo is put back as new.
- To update RM, follow [upgrading](upgrading.md), or run `sudo deploy-demo <ref>` on a server set up from a git checkout (the `axtime` command there is whatever executable was installed before, if any, so `axtime --version` may not show what runs). The demo is put back as new on the next start if the date changed.
- Nothing on the server needs backing up: everything in it is made up and rebuilt by itself.
- The app's App Store review notes give reviewers this server's address and the PINs above.
