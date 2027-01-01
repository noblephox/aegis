# Aegis v2

**Aegis** decides who can reach the sites behind one server's Caddy. It is a single static Go binary (**`aegis`**) next to **stock Caddy v2**, with two optional add-ons that each run as their own service: a **web panel** (`aegis-frontend`) and an **SSO portal** (`aegis-sso`), both built on Ashy.

## Core Design

- **1 server = 1 scope:** each server runs its own non-root `aegis` daemon, owning a local ECDSA P-256 CA (`ca.key` `0600`), its SQLite state and the Caddy config it generates.
- **Stock Caddy v2:** Caddy handles HTTPS/ACME and client certificates (`trust_pool file /var/lib/aegis/ca.pem`) and asks `aegis` about every request (`forward_auth /internal/verify`), so revocation and group changes apply at once.
- **First-class groups:** groups are managed as their own category (`aegis groups` / **Groups** page). A fresh server has one, `everyone`. Any group can be added by itself to each new user, each new project or both (`aegis groups edit ops --default-users`); `everyone` is added to both. Users with no groups cannot access any protected project, and `aegis init webpanel` creates `sudo` (or your `--group` override) automatically.
- **One user, up to three credentials:** every user has zero or more groups and at most one **client certificate** (mtls), one **API token** and one **SSO password**.
- **CLI (`root`) and web panel:** `sudo aegis ...` needs no credentials and is audited as `root`. The web panel is a normal, editable project (created with `aegis init webpanel` using mTLS + your chosen group, editable afterwards like any other project).
- **Projects:** `public`, or any mix of `mtls`, `sso` and `token`, allowed strictly by group (`any`), with rules for single paths where needed (see *Rules for paths*). SSO passwords never reach apps. Every app gets the same headers: `X-Proxy-Secret` on every request, plus `X-Forwarded-User`, `X-Forwarded-Groups` and `X-Auth-Method` (`mtls`, `sso`, `basic`, or `token`) once a user is signed in. `--auth sso` works out of the box via HTTP Basic Auth fallback (browser login prompt); adding the optional SSO portal upgrades all SSO projects to cookie-based sign-in with same-origin `POST /_auth/logout`.
- **Logs with retention:** SQLite audit log, rotating daemon/auth JSONL logs in `/var/log/aegis/aegis.log`, and Caddy rolling JSON access logs in `/var/log/aegis/caddy/access.log` — all governed by configurable max-size and TTL policies (`aegis logs policy` / **Settings**).
- **CLI = panel:** the CLI and the web panel are thin clients over the same `/api/v1/*` API.

## Quick Start

### 1. Install and set up the server

```sh
curl -fsSL https://github.com/noblephox/aegis/releases/latest/download/install.sh | sudo bash
sudo aegis init            # asks for your base domain, e.g. example.com
```

(`... | sudo bash -s -- --domain example.com` does both in one go.)

**Caddy is already on the server?** The installer never changes it. It needs version 2.10 or newer (the packages of Debian and Ubuntu are older). If something is missing for Aegis, the installer stops and lists the lines to add to your Caddyfile and to Caddy's service. Add them, then run it again.

**Own settings for a service** that Aegis installed belong in a drop-in, for example `sudo systemctl edit caddy.service`. The unit files themselves are replaced by updates.

### 2. Groups, users and projects

`sudo aegis` opens a full-screen app for all of this (`sudo aegis menu` has plain menus instead). Most commands that are missing a name or a value ask for it, for example `sudo aegis projects edit`. In scripts nothing asks; pass everything as below.

```sh
sudo aegis groups new ops                # create a group (a fresh server has `everyone`)
sudo aegis users new                     # asks for the name and groups (optional)
sudo aegis users alice --auth mtls -o .  # client certificate (alice.p12)
sudo aegis users alice --auth sso        # SSO password (works via HTTP Basic Auth, or the portal in step 3)
sudo aegis users alice --auth token      # API token

# An app on 127.0.0.1:3000, for SSO users in the ops group.
# Prints the app's .env lines (AUTH_MODE, PROXY_SECRET).
sudo aegis projects add grafana --domains grafana.example.com --upstream 127.0.0.1:3000 --auth sso --groups ops

# Change how people sign in. --auth replaces the list, so this turns SSO off.
sudo aegis projects edit grafana --auth mtls
```

### 3. Optional modules

The core needs none of these. Each one is independent. The panel and the portal run as Docker containers next to Aegis, at the same version; the tunnel is a service of the `aegis` program itself.

```sh
sudo aegis modules                       # what there is, and whether it runs
sudo aegis modules install panel         # the web panel; asks for subdomain, port and the group allowed in (default sudo)
sudo aegis modules install sso           # the SSO portal; asks for subdomain (default auth) and port
sudo aegis modules install tunnel        # connects other servers; see below
sudo aegis modules update                # bring them to the version of Aegis
sudo aegis modules remove panel
```

Their files are in `/opt/aegis-frontend` and `/opt/aegis-sso`. Your own changes to a `docker-compose.yml` there stay.

People keep the browser's password prompt until the portal answers for the first time. It then takes over by itself. Any web app of your own that follows the backend contract can replace it.

**Running the containers yourself?** `aegis init webpanel` and `aegis init sso` only register the module and write its `.env`. Each release has the compose files (`webpanel-docker-compose.yml`, `sso-docker-compose.yml`).

### Several domains

A server can have any number of domains, and every project has its own list of names under them: those Caddy serves it at. The list has no order and can be empty; then the project stays set up, but Caddy does not serve it. The domain from `aegis init` is the primary one: the SSO portal is there, and it always stays.

```sh
sudo aegis domains                                    # every name in use, and whether it leads here
sudo aegis domains show example.org                   # its Cloudflare token, names in use and all DNS records
sudo aegis domains add example.org                    # you make the DNS records; Aegis says which
sudo aegis domains add example.org --cloudflare       # Aegis makes them, with an API token (Zone / DNS / Edit)
sudo aegis projects edit grafana --add-domain grafana.example.org
sudo aegis projects edit grafana --remove-domain grafana.example.com
sudo aegis projects edit grafana --domains grafana.example.org,stats.example.com   # the whole list; "" for none
```

Caddy gets the certificates by itself, through port 80. For a domain at Cloudflare, Aegis can get one for all its names from Let's Encrypt instead, with DNS records: then port 80 can stay closed, and new names work at once. You can also keep the DNS records of such a domain in your own hands. Aegis finds the server's IPv4 and IPv6 address itself, and you can type or turn off either.

People sign in once for all domains, and signing out ends it on all. At Cloudflare, Aegis touches only the records it made, and leaves its proxy (the orange cloud) off: behind that, client certificates never arrive.

### Apps on other servers

An app on another machine can be a project here. That machine dials out to this server, so it needs no public address, no open port and no Caddy: a box at home works. Visitors, certificates and sign-in stay on this server.

```sh
sudo aegis modules install tunnel        # once; then open its UDP port (51821) in the firewall
sudo aegis servers add home              # prints a command to run on that machine, which works once
sudo aegis servers                       # connected?
sudo aegis projects add nas --domains nas.example.com --server home --upstream 127.0.0.1:5000 --auth sso --groups family
```

The other machine opens only its own addresses (127.0.0.1) for the main server. To let it reach more of its network, say so there: `sudo aegis agent allow 192.168.1.5:8080`. To update the agent, run its installer again without a token.

The connection is AmneziaWG, a WireGuard that does not look like one. All traffic goes through this server, and if it is down, so are the projects on the others.

### SSH to other servers

The tunnel brings a jump host along: every server above can be reached with SSH as `<server>.hub.<your domain>`, through one TCP port (2222) of this server. Open that port in the firewall. `sudo aegis servers ssh` prints the lines below with your own names.

**One command, nothing to set up:**

```sh
ssh -J hub.example.com:2222 alice@home.hub.example.com
```

The port belongs to the jump host, so it stands behind `-J`. With `-p 2222` you would only reach the jump host itself, which then cannot know which server you want.

**A short name for one server**, in `~/.ssh/config` on your own computer. Then `ssh home` is enough, and `scp`, `rsync` and git know the name too:

```
Host home
  HostName home.hub.example.com
  ProxyJump hub.example.com:2222
  Port 22
  User alice
  IdentityFile ~/.ssh/id_ed25519
  IdentitiesOnly yes
```

`Port` is the one of the server as seen through the jump host, and always 22, also if its SSH server listens somewhere else.

**All servers by their full names**, also later ones, so that `ssh alice@home.hub.example.com` works:

```
Host *.hub.example.com
  ProxyJump hub.example.com:2222
```

SSH compares `Host` with the name you type, not with `HostName`. So a short name needs a `ProxyJump` of its own, even with these lines there.

Only `hub.example.com` needs a DNS record, which Aegis makes for a domain at Cloudflare. Names below it are for the jump host alone. **If you have a wildcard record** (`*.example.com`), it covers them too: without `-J` or `ProxyJump` you then land on this server instead of the one you meant, without an error. The host key tells them apart. If you accepted the wrong one, forget it: `ssh-keygen -R home.hub.example.com`.

Aegis only passes connections on. Users, keys and passwords are up to the SSH server of each server, and a session is encrypted up to there, so this server cannot read it. It also means that **anyone who knows a server's name gets as far as its SSH sign-in**: use keys there and turn passwords off (`PasswordAuthentication no`).

```sh
sudo aegis servers ssh home off              # not this one
sudo aegis servers ssh home 127.0.0.1:2200   # its SSH server has another port
sudo aegis modules install tunnel --ssh-port 443 --ssh-host ssh.example.com
sudo aegis modules install tunnel --ssh=false
```

On a server, each visitor comes from an own address in `127.0.0.0/8`, always the same one, so that a lockout hits only whoever guesses passwords. `journalctl -u aegis-agent` there and the log here say who that was. This needs an agent of this version or later; through an older one all come from `127.0.0.1`.

If the tunnel was installed before this existed, turn it on once: `sudo aegis modules install tunnel --ssh`.

### Behind Cloudflare or a load balancer

Caddy then sees the address of that service instead of the visitor's. Tell it whom to believe, in the global options of `/etc/caddy/Caddyfile`, or all visitors share one limit for wrong passwords:

```caddyfile
{
    servers {
        trusted_proxies static 10.0.0.0/8   # the addresses of your load balancer
        trusted_proxies_strict
    }
}
```

`trusted_proxies_strict` matters: without it a visitor can invent an address. List only addresses that really belong to that service. Aegis decides by the site name of the request itself, never by `X-Forwarded-Host`.

## Rules for paths

A project's groups may open all of it. Rules make exceptions for single paths:

```sh
sudo aegis projects paths set grafana '/admin/*' --groups sudo,ops   # only these groups
sudo aegis projects paths set grafana /healthz --anyone              # no sign-in
sudo aegis projects paths grafana                                    # the list
sudo aegis projects paths move grafana /healthz 1                    # to the top
```

- **The first rule that fits counts**, from top to bottom. `*`, all other paths, is always the last.
- A rule for groups on `/admin` covers everything below it, and is the same as one on `/admin/*`. A rule for anyone covers only what it says. Letter case does not matter. In rules for groups, `*` can only be at the end.
- An address that can be read in two ways (`..`, `//`, `;`, an encoded slash) has to pass every rule for groups.
- The rules look at the address only. An app that shows the same page at two addresses needs a rule for both, and what `/api/*` gives away is not guarded by a rule for `/admin/*`.
- Changing the rules closes the open WebSockets of the server's sites, which apps open again by themselves.

## Upgrade, back up, restore

### Upgrade

Make a backup first, then run the installer again. Everything you set up stays.

```sh
sudo aegis backup -o aegis-backup.enc    # asks for a passphrase
curl -fsSL https://github.com/noblephox/aegis/releases/latest/download/install.sh | sudo bash
```

If you use the web panel or the SSO portal, update them too:

```sh
sudo aegis modules update
```

To go back to an older version, name it. The installer then prints how to bring the panel and the portal to the same one; a newer panel does not work with an older server. **Versions before 2.4 know no path rules for groups:** there, `/admin/*` is open to everybody who may open the rest of the project. Before you go back to one, take away the groups that must not get in. Versions before 2.3 know one domain for each project and no other servers: projects on other servers, and all domains of a project but the first, are not reachable until you update again.

```sh
curl -fsSL https://github.com/noblephox/aegis/releases/latest/download/install.sh | sudo bash -s -- --version v2.1.1
```

### Back up

```sh
sudo aegis backup -o aegis-backup.enc
```

The file holds the users, groups, projects, settings and the CA, encrypted with your passphrase. Without the passphrase nobody can open it, you included. Keep both away from this server. Your own sites in `/etc/caddy/Caddyfile` are not in it.

### Restore on the same server

```sh
sudo systemctl stop aegis                # protected sites are closed until it runs again
sudo aegis restore aegis-backup.enc      # says what it replaces, and asks
```

This starts Aegis again. The data from before is kept in a dated folder, `/var/lib/aegis-before-restore-...`. Everybody has to sign in again. Certificates, tokens and passwords are those of the backup: revoke again what you revoked since then.

### Restore on a new server

1. Copy `aegis-backup.enc` to the new server.
2. Install Aegis there, without `aegis init`, and restore:

   ```sh
   curl -fsSL https://github.com/noblephox/aegis/releases/latest/download/install.sh | sudo bash
   sudo aegis restore aegis-backup.enc
   ```

3. If you use the web panel or the SSO portal, install them again: `sudo aegis modules install panel`, `sudo aegis modules install sso`. They keep the restored settings. With other servers, also `sudo aegis modules install tunnel --endpoint <address of the new server>`; if its address is not the former one, give each of them a new command: `sudo aegis servers token <server>`.
4. Start your apps, then point the domains to the new server. Do not run both servers at once: with a domain at Cloudflare, both would change its records. If you typed the address of the server, type the new one: a typed address is in the backup. Certificates from Cloudflare are not: Aegis asks for new ones.

Client certificates, passwords and API tokens go on working.

## Documentation

- [docs/V2_SPEC.md](docs/V2_SPEC.md) — Architecture, threat model, SQLite schema, generated Caddy config, the app header contract, the SSO portal, and the CLI ↔ panel parity matrix.
- [docs/SSO_PORTAL_CONTRACT.md](docs/SSO_PORTAL_CONTRACT.md) — Backend contract for building or plugging in an optional SSO portal or management web panel, plus HTTP Basic Auth fallback behavior.

## License

MIT — see [LICENSE](LICENSE).
