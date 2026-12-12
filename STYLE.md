# PortBee writing style

How PortBee's pages are worded. Use this for every new label, message and help text.

## Rules

1. **Sentence case** everywhere, buttons and headings included: "Add network", "Back up now". Two exceptions keep their capitals: product names (PortBee, Microsoft Entra ID), and **tool names, which are proper names in Title Case wherever they appear** (the sidebar, page titles, roles, sentences): Host Check, Subnet Scan, Ping & Trace, MAC Lookup, Port Inspector, Favourite Ports, Config Backups, Certs & Licenses, MAC Formatter, Subnet Calculator. Never lower them to sentence case.
2. **Buttons start with a verb and name the object**: "Add network", "Create job", "Back up 6 devices", "Run now". A form that makes something new submits with "Create …"; one that edits submits with "Save" or "Save changes".
3. **Errors** say what happened, then what to do, naming the object: "Could not reach 10.0.0.1 (timed out). Check the device's address on the Devices page." Write "Could not", not "Couldn't". End every sentence with a full stop. Raw error text from devices and the network (DNS, SSH, TLS codes) is shown as it is: the people reading it are network engineers and can act on it.
4. **Plurals** follow the number: "1 job", "2 jobs".
5. **Empty states**: "No {things} yet", then how to add the first one.
6. **Dates and times**: one format, 24-hour: "25 Nov 2026, 02:00" (`src/lib/dates.ts`).
7. **Paths to tools and settings** use their exact labels with →: "Settings → License", "Devices → Logins".

## Glossary

| Area | Use | Not |
|---|---|---|
| Product and structure | PortBee (the product); the PortBee server (where it runs); your computer or browser (where the person is); tool (a sidebar item); Settings (app-wide only); edition; PortBee license; limit; theme | "the tool" or "this tool" for the whole app; "this computer"; "tab" or "page" for sidebar items |
| People and access | sign in (verb), sign-in (noun, adjective); PortBee account; owner; role; directory sign-in; single sign-on (SSO) | log in, login (for PortBee) |
| Devices and credentials | device; switch (only in switch-only tools); group; device login; shared login / own login | "switch" for any device; switch login; saved account |
| IP addresses (IPAM) | network (any block kept in IPAM); subnet (a block inside a network); address; scan; check; reserved | "subnet" for every IPAM record |
| Backups and automation | back up (verb) / backup (noun, configs only); version; copy to a server; job; schedule; command button; export and import | "copy" for a saved version; "backup" for file exports |
| Certificates and renewals | certificate; license; support contract; supplier; ends and expires; alert; banner | company; "Renew with" as a noun |
| Actions | Add; Create; Edit; Delete (destroys data); Remove (takes off a list); Test connection; Search; Run; Cancel and Stop | Make; Change (for records); Find (for searching a list) |
