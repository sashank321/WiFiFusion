# Security policy

## Reporting a vulnerability

Please don't put the details of a security problem in a public issue. Open the [security advisories page](https://github.com/sashank321/WiFiFusion/security/advisories) and click **Report a vulnerability**, which only the maintainers can see.

If that button isn't there, private reporting is not switched on yet. [Open an issue](https://github.com/sashank321/WiFiFusion/issues) that only asks for a private way to report, and leave out the details.

A useful report includes:

- what an attacker can do, and what they need first (a crafted link or file, a malicious website, code already running on the computer)
- the steps or a small test that shows it, and the WiFiFusion version and operating system
- a suggested fix, if you have one

## What to expect

This repository is maintained by [sashank321](https://github.com/sashank321). It is a modified copy of [Plexo](https://github.com/anmolkapil/plexo) by Anmol Kapil, who does not maintain this version or handle its reports. If a problem also affects Plexo itself, please report it to Plexo too.

WiFiFusion is a small project, so these are aims rather than promises:

- a reply within a week
- an assessment, and a planned fix or an explanation, within a few weeks
- a fix on the `main` branch, and in the next release

The advisory is published once the fix has been released, with credit to you unless you'd rather stay anonymous. Please keep the details private until then.

## Supported versions

Security fixes go to the `main` branch and the latest release, once there is one. Older versions don't get fixes.

## The local browser bridge

The browser extension is parked, and **normal builds don't listen for it at all**. This section is about builds made with `WIFIFUSION_EXTENSION=1`.

Those listen on `127.0.0.1` so that the extension can hand the app a download. Other computers can't reach it.

- **Web pages are kept out.** A request must name `127.0.0.1` or `localhost` as its host, which stops DNS rebinding. If it says where it comes from, that must be a browser extension. Requests that change something must be JSON, which a page can't send without a permission it never gets.
- **Nothing starts by itself.** A handed-over link only opens the New download window. The user still has to start it.
- **Accepted risk: there is no pairing.** Any extension in the user's browser, and any program already running on the computer, can offer a link this way and see the app's version. Such a program could already do more than that by itself.

The checks are in `src/main/browserBridge.ts`, and `e2e/browserBridge.spec.ts` tests them.

## Scope

In scope:

- the WiFiFusion app for macOS, Windows, and Linux, including its download and update code
- the browser extension in `extension/`, although it is not published
- the release workflows and build setup in this repository

Out of scope:

- Plexo's own website, releases and repository (please report those to Plexo)
- problems in a dependency that WiFiFusion doesn't expose (please report those upstream)
- a malicious server sending the wrong content for a link you chose to download, unless WiFiFusion makes it worse (for example, by writing outside the folder you picked)
