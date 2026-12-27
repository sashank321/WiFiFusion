# Notice

WiFiFusion is a modified copy of **Plexo**, an open-source download manager by Anmol Kapil. The app was previously called WiFiAnalyzer in this repository.

WiFiFusion is a separate project. It is not run or endorsed by Plexo's author.

## Upstream

|             |                                                                 |
| ----------- | --------------------------------------------------------------- |
| Project     | [Plexo](https://github.com/anmolkapil/plexo)                    |
| Author      | [Anmol Kapil](https://github.com/anmolkapil)                    |
| Licence     | MIT, copyright (c) 2026 Anmol Kapil. See [LICENSE](LICENSE)     |
| Base commit | [`0b86955`](https://github.com/anmolkapil/plexo/commit/0b86955) |
| Imported in | `a0c5b93`, with the app already renamed                         |

## What came from Plexo

Nearly all of the desktop app started as Plexo code:

- the Electron app, its settings, queue, updater and most of the interface
- the download engine: splitting files into blocks, combining networks, racing slow blocks, pause and resume, and saved progress
- torrent, Usenet (NZB) and Telegram downloads (Usenet and Telegram are now left out of normal builds), speed limits, data allowances and schedules
- the browser extension, landing page, build and release setup, and most of the end-to-end tests

The older entries in `docs/changelog.js` are Plexo's release notes with the name changed.

## What was changed or added here

- **Scheduling:** near the end of a download, work is handed between networks using their measured speeds and startup times. New connections are limited to what a slower network can use. See `src/main/download/scheduler.ts` and `concurrency.ts`.
- **Recovery:** Plexo's racing of slow blocks was extended. A working network can step in sooner when another has sent nothing, and repeated backups on the same network are avoided.
- **Link checks:** small check responses can be read to the end so the connection can be reused, and links that return a web page are detected. See `probe.ts`.
- **Windows networks:** adapter types and gateways are read through .NET, and refreshed when they change. See `src/main/network/interfaces.ts`.
- **Interface:** the quick-download form with sample sizes, the downloads dashboard, connection activity, the black theme, and a shorter first-run screen.
- **Branding:** the name, icons, app identifiers and links.
- **Tests:** `e2e/bondingSpeed.spec.ts`, `e2e/quickDownload.spec.ts`, more scheduler and concurrency tests, and test-server changes.
- **Coursework:** everything in [`coursework/`](coursework/). It was not part of Plexo. It includes React Bits components under [their own licence](coursework/downloader/ui/src/react-bits/LICENSE.md).

To check this list, compare the repository with Plexo at the base commit. [HISTORY.md](HISTORY.md) tells the story of the project.

## Copyright, contacts and funding

- **Copyright:** Anmol Kapil holds the copyright in Plexo. Changes made here belong to the people who made them, as recorded in the Git history. The repository is distributed under the MIT licence in [LICENSE](LICENSE), and that notice must stay in every copy.
- **Maintainer:** [sashank321](https://github.com/sashank321) maintains this repository.
- **Questions, bugs and privacy:** use [this repository's issues](https://github.com/sashank321/WiFiFusion/issues). Please do not send WiFiFusion problems to Plexo.
- **Security:** follow [SECURITY.md](SECURITY.md).
- **Funding:** WiFiFusion does not collect money. Plexo's sponsorship pages support Plexo and its author, not this project.
- **Code signing:** Dhananjay Bhosale provided the Apple signing for Plexo's Mac releases. That does not cover builds of WiFiFusion.
