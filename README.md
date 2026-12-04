# Ada / SPARK / Alire language pack for Fresh

Ada and SPARK support for the [Fresh](https://getfresh.dev) editor. No editor rebuild is required.

| Part | What you get |
| --- | --- |
| Ada (`.adb`, `.ads`, `.ada`) | Ada 2022 highlighting; SPARK aspects, pragmas and attributes (`SPARK_Mode`, `Pre`, `Post`, `Global`, `Depends`, `Loop_Invariant`, `'Old`, `'Result`, ...) are highlighted as contracts |
| GNAT project files (`.gpr`) | Highlighting for projects, packages, attributes and `case` constructions |
| Editing | `--` comment toggling, 3-space indentation (GNAT style), and an extra indent level after `is`, `then`, `loop`, `begin`, `record`, `=>`, ... |
| LSP | [Ada Language Server](https://github.com/AdaCore/ada_language_server) for Ada and for `.gpr` files, with a one-command install |
| Alire | Palette commands to build, run, test, clean and update the crate, and to install Alire itself |
| Plain GPR projects | Palette commands to build and clean with `gprbuild` / `gprclean`, no Alire needed |
| SPARK | Palette commands to run `gnatprove` on the project or on the current file |

`alire.toml` is plain TOML, which Fresh highlights out of the box.

## Installation

1. Open the command palette with `Ctrl+P` and type `package`.
2. Select **Package: Install from URL**.
3. Enter `https://github.com/ovenpasta/fresh-ada` (or, for local development, the absolute path to a checkout).
4. Restart Fresh.

To update, install again from the same path or URL and restart Fresh. The restart matters: the pack
registers the language server when it loads, and Fresh keeps the first registration made in a session.

## Quick start

Nothing below is required for highlighting and indentation. For the rest:

1. **Language server**: run **Ada: Install Language Server** from the palette.
2. **Alire**: if `alr` is not on your `PATH`, run **Alire: Install Alire**.
3. Open an Ada file. In an Alire crate use the `Alire:` commands; in a project with only a `.gpr`
   file use the `GPR:` commands. The `SPARK:` commands work in both.

## What kind of project am I in?

The pack decides from the file you are editing, not from the directory Fresh was started in:

- **Alire crate**: the nearest directory at or above the file that holds an `alire.toml`.
- **Plain GPR project**: no `alire.toml` above the file; the nearest directory at or above it with a
  `.gpr` file. The project file used is the `.gpr` you have open, else the first one (alphabetically)
  in that directory.

## Commands

All commands are in the palette (`Ctrl+P`).

| Command | Where | Runs |
| --- | --- | --- |
| Alire: Build | Alire crate | `alr build` |
| Alire: Build (Validation) | Alire crate | `alr build --validation` |
| Alire: Run | Alire crate | `alr run` |
| Alire: Test | Alire crate | `alr test` |
| Alire: Clean | Alire crate | `alr clean` |
| Alire: Update | Alire crate | `alr update` |
| GPR: Build | Plain GPR project | `gprbuild -P <project>.gpr -p -j0` |
| GPR: Clean | Plain GPR project | `gprclean -P <project>.gpr -r` |
| SPARK: Prove Project | Both | `gnatprove -P <project>.gpr -j0 --output=oneline` (through `alr exec --` in a crate) |
| SPARK: Prove File | Both | the same, with `-u <current file>` |
| Alire: Stop | | Stops the running command |
| Alire: Show Output | | Shows the output panel |
| Ada: Install Language Server | | Downloads or updates the Ada Language Server |
| Alire: Install Alire | | Downloads or updates Alire |

The `Alire:` build commands refuse outside a crate, and the `GPR:` commands refuse inside one, so a
crate is always built with its own environment. There is no plain-GPR equivalent of Run, Test or Update.

### The output panel

Output goes to the `*Alire*` panel below the editor.

- `Enter` on a `file:line:col:` message opens that location; `q` closes the panel.
- When a command fails, compiler messages are listed first.
- `gnatprove` exits successfully even when checks are left unproved, so the prove commands count them:
  the panel ends with `[prove finished: all checks proved]` or `[prove finished: N checks not proved]`,
  and unproved checks are listed first.
- Only one command runs at a time; **Alire: Stop** cancels it (processes it started may take a moment to exit).
- The output appears when the command finishes; it is not streamed.
- When a tool is missing, the panel says which program was not found and what to do.

## The language server

**Ada: Install Language Server** (also offered in the LSP popup when the server is reported missing)
downloads AdaCore's prebuilt `ada_language_server` for Linux or macOS from its
[GitHub releases](https://github.com/AdaCore/ada_language_server/releases) into Fresh's data directory
(`~/.local/share/fresh/ada-language-server/` on Linux). The archive is about 110 MB. It needs `curl` and
`tar`, and the download is checked against the SHA-256 GitHub publishes when `sha256sum` or `shasum` is
available. The new copy is unpacked beside the old one and swapped in only when complete, so a failed
download leaves the previous install untouched. Run it again to update.

Without it, the pack uses `ada_language_server` from `PATH`. Once installed, the downloaded copy takes
precedence; delete that directory to go back.

How the pack runs the server:

- **Project root.** The server loads one project. The pack roots it at the project of the file you are
  editing (see above) and restarts it when you move to a file of another project. Expect a short
  re-index on each such switch. Files that belong to Alire (the GNAT runtime in a toolchain, a
  dependency's sources) do not move the root, so going to the definition of `Put_Line` keeps your project
  loaded.
- **Disabling.** If you disable the Ada or GPR server from Fresh's LSP popup, the pack leaves it off.
- **Alire crates.** The server is started with the crate's build environment (`alr printenv`), so it
  finds the toolchain even when Fresh was not launched from an Alire shell. Without the toolchain on
  its `PATH` the server takes about half a minute to start and answers nothing meanwhile. The server
  itself asks `alr` for the project file.
- **Plain GPR projects.** The server needs the GNAT toolchain. It is started with the `PATH` Fresh
  was started with, plus Alire's selected toolchain (see below).
- **Several project files in one directory.** Tell the server which one to load with an `.als.json`
  file containing `{"projectFile": "x.gpr"}`, in the directory Fresh was started in.
- **Starting Fresh with `--no-plugins` or `--safe`** disables the language server, because the plugin
  registers it. Highlighting and indentation still work.

The server writes its own logs to `~/.als/`; they are the place to look when it is slow or silent.

## Alire

The `Alire:` commands, and the `SPARK:` commands inside a crate, need Alire (`alr`): the copy installed
by the command below if there is one, else `alr` from `PATH`.

**Alire: Install Alire** downloads the latest release for Linux or macOS from
[GitHub](https://github.com/alire-project/alire/releases) into Fresh's data directory
(`~/.local/share/fresh/alire/bin/alr` on Linux). It needs `curl` and `unzip`, and checks and swaps in the
download the same way as the language-server installer. Run it again to update.

- That copy is private to this pack and takes precedence over an `alr` on `PATH`. Delete
  `~/.local/share/fresh/alire` to go back.
- It does not change your shell. To use it in a terminal, add `~/.local/share/fresh/alire/bin` to `PATH`.
- A new Alire installation has no compiler yet; the first build has to download GNAT and gprbuild.

## Plain GPR projects and the toolchain

The `GPR:` commands, and the `SPARK:` commands outside a crate, run `gprbuild`, `gprclean` and
`gnatprove` from the `PATH` Fresh was started with. Alire is not required.

If Alire is installed, the toolchain it has selected, and the newest `gnatprove` it has downloaded, are
added to that `PATH`, for these commands and for the language server. A toolchain installed only through
Alire therefore works without setup.

- If `gprbuild` is already on your `PATH`, your toolchain keeps priority and Alire's is appended as a fallback.
- If it is not, Alire's toolchain is put first. Compiler discovery walks `PATH` in order, and on a long
  `PATH` (WSL adds the whole Windows one) reaching a toolchain at the end takes the language server about
  half a minute at every start.

## SPARK

- In an Alire crate, add the prover once with `alr with gnatprove`.
- In a plain GPR project, `gnatprove` must be on `PATH`, or have been downloaded by Alire for some crate.

## Platforms

Developed and tested on Linux (x86-64).

- **macOS**: the installers pick the macOS builds and unpack the libraries the server ships with, but
  nothing here has been run on macOS. Fresh's data directory is in a different place there.
- **Windows**: highlighting and indentation work. The installers do not, and the pack passes the
  toolchain to the language server and to the plain-GPR commands in a Unix way (`env`, `:`-separated
  `PATH`), so on Windows those need the tools on `PATH` and may still fail when Alire is installed.

## Examples

`examples/hello_spark` is a small Alire crate with a SPARK package. Open
`examples/hello_spark/src/stacks.ads` and run **Alire: Run**.

## Layout

| Path | Contents |
| --- | --- |
| `package.json` | Bundle manifest: the two languages, their editing rules, and the plugin entry |
| `grammars/ada.sublime-syntax` | Ada and SPARK grammar |
| `grammars/gpr.sublime-syntax` | GNAT project file grammar |
| `plugins/ada.ts` | Commands, output panel, installers, and language-server registration |
| `examples/hello_spark` | Example crate |
| `validate.sh` | Manifest and grammar checks |

The manifest declares no `lsp` block on purpose: the plugin registers the server, so that it can point
it at the downloaded binary and give it the right environment.

## Validation

Install Python 3, `jsonschema` and `PyYAML`, then run `./validate.sh`.
It checks the manifest against the Fresh package schema and checks the grammar structure.
Set `FRESH_PACKAGE_SCHEMA` to a local schema path for offline validation.
`fresh --cmd script check plugins/ada.ts` checks the plugin's syntax.
After installing, run **Show Warnings** in Fresh to check for grammar errors.

## License

MIT, for the package and both grammars. The grammars were written for this package.
See [LICENSE](LICENSE) and [grammars/LICENSE](grammars/LICENSE).
