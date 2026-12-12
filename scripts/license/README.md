# Licenses (owner only)

PortBee checks license keys offline. You sign each key with your **private key**. PortBee carries your **public key** and uses it to check that a key came from you and was not changed. Nobody can make a key without the private key.

## 1. Make your key pair (once, ever)

```bash
npm run license -- keys
```

This creates `~/portbee-license/` (outside the project):

| File | What it is |
|---|---|
| `private.pem` | **Secret.** Anyone with it can make license keys. Back it up right away: an encrypted USB plus a password manager. Never put it in the project, Git, email or a cloud folder. |
| `public.pem` | Safe to share. The script also writes it into `src/lib/license/public-key.ts`. Commit that file. |
| `issued.csv` | Created on the first `issue`: every key you have made, for renewals and support. |

Running `keys` again never replaces an existing pair. A new pair would make every key you already sold stop working. On a new computer, copy the `portbee-license` folder from your backup and run `keys` once: it puts your public key back into the project.

## 2. Make a key when a customer pays

The customer copies their **installation ID** from **Settings → License** in their PortBee (it looks like `PBI-7K3Q-M9XA-2FTD`) and sends it with the order. Put it in the key with `--install`, so the key works on that installation only:

```bash
npm run license -- issue --customer "Acme Corp" --plan pro --install PBI-7K3Q-M9XA-2FTD
npm run license -- issue --customer "Big Bank" --plan enterprise --install PBI-2HVN-QX8C-M4TB
```

- Without `--install` (or with `--install any`), the key works on **any** installation, like the keys made before this option existed. Handy for testing; anyone you give it to can use it anywhere.
- A locked key pasted into another installation is refused, and a copied `license.key` file there gives the free limits.
- Copying the whole `data` folder to a new server moves the installation with it (the ID is in `data/install-id`). A fresh install gets a new ID; send that customer a key for it (see renewing below).

- Lasts 12 months from today. Change with `--months 24` or `--expires 2027-12-31`.
- Plan limits: **Pro** 100 switches, 500 subnets. **Enterprise** unlimited, plus future enterprise features. Change them in `PLANS` at the top of `license.mjs`. Keys already sold keep the limits they were made with.
- One-off deal: `--switches 150 --subnets unlimited`.
- Certificates & licenses (the renewal tracker) is unlimited on every paid key; the Community edition allows 25.
- Keys not in `~/portbee-license`? Add `--keys /path/to/folder`.
- `show` tells which installation a key is for.

Send the customer the long `PB1....` line. They paste it into **Settings → License** in PortBee.

## 3. Renewing and upgrading

Customers can renew or upgrade at any time, even with months left. In PortBee, **Settings → License → Copy details** gives them a ready message with their current key to send you.

```bash
# More time. Starts where the current key ends, so no paid days are lost:
npm run license -- renew PB1.<their current key> --years 2

# Bigger plan, same end date (add --months 12 to also extend):
npm run license -- upgrade PB1.<their current key> --plan enterprise
```

Both read the customer name, plan, end date and installation from the current key, refuse a key you did not make, and are recorded in `issued.csv` (with what they replaced). Limits never go down on a renewal: the customer keeps what they had, or the plan's current limits if those are higher.

**Moving to a new server** (a fresh install has a new installation ID): reissue the same license for the new ID, keeping its end date:

```bash
npm run license -- renew PB1.<their current key> --install PBI-<new ID> --expires <its current end date>
```

`--install any` instead makes the key work anywhere.

The customer pastes the new key into **Settings → License**. PortBee shows what it changes before anything happens (for example "Renewal · +731 days" or "Pro → Enterprise"). A key that would lose days, features or limits must be confirmed first.

Thirty days before a key expires, PortBee shows a notice. After it expires, the free limits apply again. Nothing is deleted: the items up to the free limits keep working, and the rest stay visible but read-only (not scanned, backed up, checked or alerted on) until they renew.

## Checking a key someone sends you

```bash
npm run license -- show PB1....
```

This shows who the key is for, the plan and the expiry, and whether you really made it.

## Known limits (accepted)

Installation locks stop casual key sharing, nothing more. This is a deliberate trade-off: no calling home, and no hassle for honest customers.

- A locked key doesn't contain the installation ID, only a salted one-way fingerprint of it (slow on purpose, so trying every ID is out of reach). A stolen key doesn't tell anyone which ID to fake. The ID itself lives in a plain file (`data/install-id`): someone who can copy that file from the licensed server can use the key elsewhere.
- `show` can't tell you the ID either. To check whether a key is for a given server: `npm run license -- show <key> --install PBI-…`. `issued.csv` on your computer keeps the ID of each key you issue.
- Copying the whole `data` folder to another server moves the installation, key included.
- PortBee's source is available, so the license check itself can be removed by editing the code. The license terms cover that, not the code.
