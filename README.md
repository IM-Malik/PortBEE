<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="brand/logo-dark.svg">
    <img src="brand/logo.svg" alt="PortBEE" width="200">
  </picture>
</p>

<h3 align="center">The self-hosted toolbox for network teams</h3>

<p align="center">
  Troubleshooting, switch ports, IP addresses, config backups and renewals,<br>
  in one web app that runs on your own network.
</p>

<p align="center">
  <a href="#license"><img alt="License: Elastic 2.0" src="https://img.shields.io/badge/license-Elastic%202.0-blue"></a>
</p>

<p align="center">
  Website (coming soon) ·
  Docs (coming soon) ·
  <a href="#editions">Editions</a> ·
  <a href="#faq">FAQ</a> ·
  <a href="#support">Support</a>
</p>

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="brand/screenshots/ipam-dark.png">
    <img src="brand/screenshots/ipam.png" alt="PortBee's IPAM page: networks and the subnets inside them, how full each one is, and what changed since the last scan" width="900">
  </picture>
</p>

## About

Most network teams juggle a ping window, a subnet scanner, an IP spreadsheet, a folder of configs
and a calendar reminder for renewals. PortBee puts all of that in one web app for your whole team.

It runs on your own server, inside your network. Your devices, addresses, configs and passwords
never leave it. Most tools work with any vendor.

## Features

- **Troubleshooting:** Host Check, Subnet Scan, Ping & Trace.
- **Switches:** MAC Lookup (find the port a device is on), Port Inspector (every port on a switch
  or stack), Favourite Ports.
- **Inventory:** Devices (one shared list, encrypted logins), IPAM (networks, VLANs, free subnets,
  scheduled scans), Certs & Licenses (expiry reminders).
- **Automation:** Config Backups (every version, see what changed), Buttons (run saved commands on
  chosen devices with one click).
- **Utilities:** MAC Formatter, Subnet Calculator.
- **For teams:** accounts, roles, Active Directory / LDAP, single sign-on (Entra ID, Okta, any
  OpenID Connect provider), audit log, HTTPS, external storage, updates from the browser.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="brand/screenshots/port-inspector-dark.png">
  <img src="brand/screenshots/port-inspector.png" alt="Port Inspector showing a two-switch stack as a picture, each port coloured by its state" width="900">
</picture>
<p align="center"><sub>Port Inspector: a whole switch stack at a glance.</sub></p>

<img src="brand/screenshots/config-backups.png" alt="Config Backups showing the lines added to a switch config since its previous backup" width="900">
<p align="center"><sub>Config Backups: what changed between two versions.</sub></p>

<img src="brand/screenshots/certs-and-licenses.png" alt="Certs and Licenses: what has expired and what ends within 30 and 90 days" width="900">
<p align="center"><sub>Certs & Licenses: what has expired, and what is coming up.</sub></p>

## Editions

Priced per installation, with unlimited users. Each edition includes everything in the one before.
The license key is entered under **Settings → License** and checked offline.

| | Community | Pro | Enterprise |
|---|:-:|:-:|:-:|
| **Price** | Free | $15/mo or $149/yr | $49/mo or $499/yr |
| All tools | ✓ | ✓ | ✓ |
| Devices | 10 | 100 | Unlimited |
| IPAM subnets | 25 | 500 | Unlimited |
| Certs & Licenses | 25 | 250 | Unlimited |
| Buttons | 10 | 50 | Unlimited |
| Audit log | Last 30 days | Unlimited | Unlimited |
| Scheduled config backups | | 15 jobs | Unlimited |
| Custom backup commands | | ✓ | ✓ |
| Roles | | ✓ | ✓ |
| Teams and Slack alerts | | ✓ | ✓ |
| Advanced settings | | ✓ | ✓ |
| External storage | | ✓ | ✓ |
| Active Directory / LDAP and single sign-on | | | ✓ |
| Support response time | — | 3 business days | 1 business day |

Buying a license: coming soon. Until then, email [info@portbee.dev](mailto:info@portbee.dev).

## Getting started

Download and install steps: coming soon.

| | Minimum | Recommended |
|---|---|---|
| System | Linux (x86-64) with Docker | |
| CPU | 1 core | 2 cores |
| Memory | 512 MB | 1 GB |
| Disk | 1 GB | 2 GB or more for backups |
| Network | SSH and ping access to your devices | |

## Your data

Everything PortBee keeps stays in one `data` folder on your server, and saved passwords are
encrypted. PortBee only reaches outside services you set up yourself, such as external storage,
Teams or Slack, and the update check.

## FAQ

**Only for Cisco?**
No. MAC Lookup and Port Inspector are for Cisco switches. Everything else works with any vendor.

**Does it need internet access?**
No. Only to download PortBee and its updates, and for optional extras like Teams alerts.

**Does it collect data?**
No. No telemetry and no account to create.

**What if a license expires?**
PortBee goes back to Community limits. Nothing is deleted: anything over the limits stays
visible, read-only.

**Is it open source?**
The source code is public, and you can use, read and change it under the Elastic License 2.0.
You just can't offer PortBee as a hosted service or get around its license keys.

## Support

- **Help:** [support@portbee.dev](mailto:support@portbee.dev) or
  [GitHub Issues](https://github.com/IM-Malik/PortBEE/issues)
- **Sales and licensing:** [info@portbee.dev](mailto:info@portbee.dev)
- **Security issues:** report privately, see [SECURITY.md](SECURITY.md)

## Contributing

Contributions are welcome. Read [CONTRIBUTING.md](CONTRIBUTING.md) first.

## License

[Elastic License 2.0](LICENSE).
