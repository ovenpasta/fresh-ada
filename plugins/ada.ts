/// <reference path="./lib/fresh.d.ts" />
const editor = getEditor();

/**
 * Ada / SPARK / Alire helper plugin
 *
 * - Alire commands (build, run, test, clean, update) and SPARK proof
 *   (gnatprove) for the crate that contains the active file. Output goes to
 *   an `*Alire*` panel; Enter on a `file:line:col` message jumps to it.
 * - `Ada: Install Language Server` downloads AdaCore's prebuilt
 *   `ada_language_server` into Fresh's data directory and points the LSP at it.
 */

const PLUGIN_ID = "ada";
const LANGUAGES = ["ada", "gpr"];
const PANEL_NAME = "*Alire*";
const PANEL_MODE = "alire-output";
const ALS_RELEASES = "https://github.com/AdaCore/ada_language_server/releases";
// Directories that never hold the user's sources.
const SKIP_DIRS = ["alire", "obj", "bin", "lib", "node_modules", "gnatprove"];

interface Location {
  file: string;
  line: number;
  column: number;
}

// A copy of Alire installed by "Alire: Install Alire" lives in Fresh's data directory.
const ALR_DIR = editor.pathJoin(editor.getDataDir(), "alire");
const ALR_BIN = editor.pathJoin(ALR_DIR, "bin", "alr");

/** The pack's own copy of `alr` when it has been installed, else `alr` from PATH. */
function alr(): string {
  return editor.fileExists(ALR_BIN) ? ALR_BIN : "alr";
}

let panelId: number | null = null;
let opening = false;
// `busy` is set synchronously, before the first await; `running` has the handle once the process exists.
let busy: string | null = null;
let running: { title: string; handle: ProcessHandle<CommandResult> } | null = null;
// Crate root of the last command: diagnostics are resolved against it.
let lastRoot = "";

// ---------------------------------------------------------------------------
// Crate discovery
// ---------------------------------------------------------------------------

function activeFile(): string {
  const path = editor.getBufferPath(editor.getActiveBufferId());
  return path && editor.pathIsAbsolute(path) ? path : "";
}

/**
 * Nearest directory at or above the active file holding `alire.toml`. The
 * editor's working directory is used only when no file is being edited.
 */
function findCrateRoot(): string | null {
  const file = activeFile();
  let dir = file ? editor.pathDirname(file) : editor.getCwd();
  for (let i = 0; i < 64; i++) {
    if (editor.fileExists(editor.pathJoin(dir, "alire.toml"))) return dir;
    const parent = editor.pathDirname(dir);
    if (!parent || parent === dir) break;
    dir = parent;
  }
  return null;
}

/** Project files directly in `root`. */
function projectFiles(root: string): string[] {
  try {
    return editor.readDir(root)
      .filter((e) => e.is_file && e.name.toLowerCase().endsWith(".gpr"))
      .map((e) => e.name)
      .sort();
  } catch (_e) {
    return [];
  }
}

// ---------------------------------------------------------------------------
// Output panel
// ---------------------------------------------------------------------------

// gprbuild / GNAT / gnatprove messages: `main.adb:12:5: error: ...`
const LOCATION_RE = /^\s*([^\s:][^:\n]*\.(?:adb|ads|ada|gpr|toml|c|h|cpp)):(\d+)(?::(\d+))?:/i;

function toEntries(text: string): TextPropertyEntry[] {
  const entries: TextPropertyEntry[] = [];
  for (const line of text.replace(/\r/g, "").split("\n")) {
    const m = LOCATION_RE.exec(line);
    const entry: TextPropertyEntry = { text: line + "\n" };
    if (m) {
      entry.properties = {
        file: m[1],
        line: parseInt(m[2], 10),
        column: m[3] ? parseInt(m[3], 10) : 1,
      };
    }
    entries.push(entry);
  }
  return entries;
}

async function showPanel(text: string): Promise<void> {
  const entries = toEntries(text);
  if (panelId === null) {
    const existing = editor.listBuffers().find((b) => b.is_virtual && b.name === PANEL_NAME);
    if (existing) panelId = existing.id;
  }
  if (panelId !== null) {
    editor.setVirtualBufferContent(panelId, entries);
    return;
  }
  if (opening) return;
  opening = true;
  try {
    const source = editor.getActiveSplitId();
    const res = await editor.createVirtualBufferInSplit({
      name: PANEL_NAME,
      mode: PANEL_MODE,
      readOnly: true,
      editingDisabled: true,
      showLineNumbers: false,
      ratio: 0.7,
      panelId: "alire",
      entries,
    });
    panelId = res.bufferId;
    // Keep the cursor in the source file; the panel is there to be glanced at.
    editor.focusSplit(source);
  } finally {
    opening = false;
  }
}

editor.on("buffer_closed", (ev) => {
  if (ev.buffer_id === panelId) panelId = null;
});

/** Find `name` (a bare file name, as gprbuild prints it) under `root`. */
function findSource(root: string, name: string): string | null {
  const direct = editor.pathJoin(root, name);
  if (editor.fileExists(direct)) return direct;
  const base = editor.pathBasename(name);
  const queue = [root];
  let visited = 0;
  while (queue.length > 0 && visited < 2000) {
    const dir = queue.shift() as string;
    visited++;
    let entries: DirEntry[];
    try {
      entries = editor.readDir(dir);
    } catch (_e) {
      continue;
    }
    for (const e of entries) {
      if (e.is_file && e.name === base) return editor.pathJoin(dir, e.name);
      if (e.is_dir && !e.name.startsWith(".") && !SKIP_DIRS.includes(e.name)) {
        queue.push(editor.pathJoin(dir, e.name));
      }
    }
  }
  return null;
}

registerHandler("alire_goto", function (): void {
  if (panelId === null) return;
  const props = editor.getTextPropertiesAtCursor(panelId);
  const loc = props.find((p) => typeof p.file === "string") as unknown as Location | undefined;
  if (!loc) {
    editor.setStatus("Alire: no source location on this line");
    return;
  }
  const path = editor.pathIsAbsolute(loc.file) ? loc.file : findSource(lastRoot, loc.file);
  if (!path) {
    editor.setStatus(`Alire: cannot find ${loc.file} under ${lastRoot}`);
    return;
  }
  // Open in a source split, not on top of the panel.
  const target = editor.listSplits().find((s) => s.bufferId !== panelId);
  if (target) {
    editor.focusSplit(target.splitId);
    editor.openFileInSplit(target.splitId, path, loc.line, loc.column);
  } else {
    editor.openFile(path, loc.line, loc.column);
  }
});

registerHandler("alire_close_panel", function (): void {
  if (panelId !== null) editor.closeBuffer(panelId, true);
});

editor.defineMode(PANEL_MODE, [
  ["Return", "alire_goto"],
  ["q", "alire_close_panel"],
], true);

// ---------------------------------------------------------------------------
// Running alr
// ---------------------------------------------------------------------------

async function runAlr(title: string, args: string[]): Promise<void> {
  const root = findCrateRoot();
  if (!root) {
    editor.setStatus("Alire: no alire.toml found above the current file (plain GPR project? use the GPR: commands)");
    return;
  }
  await runTool(title, alr(), ["--non-interactive", "--no-color", "--no-tty", ...args], root, `alr ${args.join(" ")}`);
}

/**
 * Advice for the panel when a program could not be started at all. Ordinary
 * failures that merely mention "not found" get none.
 */
function missingHint(program: string, shown: string, res: CommandResult): string {
  const tool = shown.split(" ")[0];
  // Fresh reports a failed spawn as -1; `env` exits with 127 when it cannot find the program.
  const notStarted = res.code === -1 || (program === "env" && res.code === 127);
  if (notStarted) {
    if (tool === "alr") {
      return '\n\n`alr` was not found. Put it on the PATH Fresh is started with, or run "Alire: Install Alire" from the palette.';
    }
    if (tool === "gnatprove") {
      return "\n\n`gnatprove` was not found. Put it on the PATH Fresh is started with. " +
        "Alire downloads one when a crate depends on it (`alr with gnatprove`).";
    }
    return `\n\n\`${tool}\` was not found. Put it on the PATH Fresh is started with, ` +
      "or select a toolchain with Alire (`alr toolchain --select`).";
  }
  // `alr exec -- gnatprove` in a crate that does not depend on gnatprove.
  if (tool === "alr" && / gnatprove( |$)/.test(shown) && /Executable not found in PATH/i.test(res.stderr)) {
    return "\n\nThis crate has no gnatprove. Add it with `alr with gnatprove`.";
  }
  return "";
}

/** Run `program` in `root` and show its output in the panel. */
async function runTool(title: string, program: string, argv: string[], root: string, shown: string): Promise<void> {
  if (busy !== null) {
    editor.setStatus(`Alire: "${busy}" is still running (Alire: Stop cancels it)`);
    return;
  }
  busy = title;
  lastRoot = root;
  const header = `$ ${shown}\n  in ${root}\n\n`;
  editor.setStatus(`Alire: ${title}...`);
  try {
    await showPanel(header + "running...\n");
    const handle = editor.runOnTarget(program, argv, root);
    running = { title, handle };
    const res = await handle;
    // Compiler diagnostics arrive on stderr: lead with them when the command failed.
    // gnatprove exits with 0 even when checks are left unproved, and reports them on stderr.
    const unproved = title === "prove"
      ? res.stderr.split("\n").filter((l) => /:\d+:\d+: (?:high|medium|low): /.test(l)).length
      : 0;
    const streams = res.code === 0 && unproved === 0 ? [res.stdout, res.stderr] : [res.stderr, res.stdout];
    const output = streams.filter((s) => s && s.trim()).map((s) => s.trimEnd()).join("\n\n");
    const verdict = res.code !== 0
      ? `failed (exit code ${res.code})`
      : title !== "prove"
      ? "succeeded"
      : unproved === 0
      ? "finished: all checks proved"
      : `finished: ${unproved} check${unproved === 1 ? "" : "s"} not proved`;
    await showPanel(`${header}${output.trimEnd()}${missingHint(program, shown, res)}\n\n[${title} ${verdict}]\n`);
    editor.setStatus(`Alire: ${title} ${verdict}`);
  } catch (e) {
    const msg = String(e);
    const hint = /not found|no such file/i.test(msg)
      ? `\nIs \`${program}\` on the PATH Fresh was started with?\n`
      : "";
    await showPanel(`${header}${msg}\n${hint}`).catch(() => {});
    editor.setStatus(`Alire: ${title} could not run: ${msg}`);
  } finally {
    running = null;
    busy = null;
  }
}

/** Wrap a command body so a rejection never reaches the plugin runtime. */
function command(name: string, description: string, handler: string, body: () => Promise<void>): void {
  registerHandler(handler, async function (): Promise<void> {
    try {
      await body();
    } catch (e) {
      editor.setStatus(`${name}: ${String(e)}`);
    }
  });
  editor.registerCommand(name, description, handler, null);
}

command("Alire: Build", "Build the crate with `alr build`", "alire_build",
  () => runAlr("build", ["build"]));
command("Alire: Build (Validation)", "Build with the validation profile (all checks and warnings)", "alire_build_validation",
  () => runAlr("build", ["build", "--validation"]));
command("Alire: Run", "Build and run the crate's executable with `alr run`", "alire_run",
  () => runAlr("run", ["run"]));
command("Alire: Test", "Run the crate's tests with `alr test`", "alire_test",
  () => runAlr("test", ["test"]));
command("Alire: Clean", "Remove build artifacts with `alr clean`", "alire_clean",
  () => runAlr("clean", ["clean"]));
command("Alire: Update", "Update dependencies with `alr update`", "alire_update",
  () => runAlr("update", ["update"]));

// ---------------------------------------------------------------------------
// Plain GPR projects (no Alire) and SPARK
// ---------------------------------------------------------------------------

let toolchainLookup: Promise<string | null> | null = null;

/** Compare the version in `name_1.2.3_hash` directory names numerically. */
function byVersion(a: string, b: string): number {
  const parts = (n: string): number[] => (n.split("_")[1] || "").split(".").map((x) => parseInt(x, 10) || 0);
  const x = parts(a);
  const y = parts(b);
  for (let i = 0; i < Math.max(x.length, y.length); i++) {
    if ((x[i] || 0) !== (y[i] || 0)) return (x[i] || 0) - (y[i] || 0);
  }
  return 0;
}

async function lookUpToolchain(): Promise<string | null> {
  const flags = ["--non-interactive", "--no-color", "--no-tty"];
  const version = await editor.runOnTarget(alr(), [...flags, "version"], editor.getCwd());
  if (version.code !== 0) throw new Error("alr is not usable");
  const folder = (label: string): string => {
    const m = new RegExp(`^${label} folder:\\s*(.+)$`, "m").exec(version.stdout);
    return m ? m[1].trim() : "";
  };
  const dirs: string[] = [];
  const toolchains = folder("toolchain");
  if (toolchains) {
    const listed = await editor.runOnTarget(alr(), [...flags, "--format=JSON", "toolchain"], editor.getCwd());
    const selected = (JSON.parse(listed.stdout) as { crate: string; version: string; status: string }[])
      .filter((t) => t.status === "Default");
    const installed = editor.readDir(toolchains).filter((e) => e.is_dir).map((e) => e.name);
    for (const t of selected) {
      const name = installed.find((n) => n.startsWith(`${t.crate}_${t.version}_`));
      if (name) dirs.push(editor.pathJoin(toolchains, name, "bin"));
    }
  }
  const vault = folder("vault");
  if (vault) {
    const provers = editor.readDir(vault)
      .filter((e) => e.is_dir && e.name.startsWith("gnatprove_"))
      .map((e) => e.name)
      .filter((n) => editor.fileExists(editor.pathJoin(vault, n, "bin", "gnatprove")))
      .sort(byVersion);
    if (provers.length > 0) dirs.push(editor.pathJoin(vault, provers[provers.length - 1], "bin"));
  }
  if (dirs.length === 0) return null;
  const own = editor.getEnv("PATH") || "";
  // A toolchain already on PATH keeps priority and Alire's is only a fallback.
  // Without one, Alire's goes first: compiler discovery walks PATH in order,
  // and getting through a long PATH (WSL adds the Windows one) before it
  // reaches the toolchain takes the language server half a minute at every start.
  const hasOwn = await editor.runOnTarget("gprbuild", ["--version"], editor.getCwd())
    .then((res) => res.code === 0, () => false);
  return (hasOwn ? [own, ...dirs] : [...dirs, own]).filter((d) => d).join(":");
}

/**
 * `PATH` for a plain GPR project: the editor's own plus the `bin` directories
 * of the toolchain Alire has selected (and of the newest gnatprove it has
 * downloaded), so a toolchain that only Alire knows about still works when
 * Fresh was started from a plain shell. Null when there is nothing to add.
 *
 * Concurrent callers share one lookup. A failed lookup (no Alire) is not
 * remembered, so installing Alire later takes effect without a restart.
 */
function plainToolPath(): Promise<string | null> {
  if (toolchainLookup === null) {
    const lookup: Promise<string | null> = lookUpToolchain().catch(() => {
      if (toolchainLookup === lookup) toolchainLookup = null;
      return null;
    });
    toolchainLookup = lookup;
  }
  return toolchainLookup;
}

/** Run a GNAT tool for a plain project, with Alire's toolchain as a PATH fallback. */
async function runPlainTool(title: string, program: string, argv: string[], root: string): Promise<void> {
  const path = await plainToolPath();
  const shown = `${program} ${argv.join(" ")}`;
  if (path) await runTool(title, "env", [`PATH=${path}`, program, ...argv], root, shown);
  else await runTool(title, program, argv, root, shown);
}

/**
 * The project to act on outside an Alire crate: the active `.gpr` file, else
 * the first project file in the nearest directory above the active file that has one.
 */
function plainProject(): { root: string; gpr: string } | null {
  const file = activeFile();
  if (/\.gpr$/i.test(file)) return { root: editor.pathDirname(file), gpr: editor.pathBasename(file) };
  let dir = file ? editor.pathDirname(file) : editor.getCwd();
  for (let i = 0; i < 64; i++) {
    const gprs = projectFiles(dir);
    if (gprs.length > 0) return { root: dir, gpr: gprs[0] };
    const parent = editor.pathDirname(dir);
    if (!parent || parent === dir) break;
    dir = parent;
  }
  return null;
}

async function runGpr(title: string, program: string, args: string[]): Promise<void> {
  if (findCrateRoot()) {
    editor.setStatus("GPR: this is an Alire crate; use the Alire: commands so the build gets the crate's environment");
    return;
  }
  const project = plainProject();
  if (!project) {
    editor.setStatus("GPR: no .gpr project file found at or above the current file");
    return;
  }
  await runPlainTool(title, program, ["-P", project.gpr, ...args], project.root);
}

command("GPR: Build", "Build a plain GNAT project with `gprbuild` (no Alire)", "gpr_build",
  () => runGpr("build", "gprbuild", ["-p", "-j0"]));
command("GPR: Clean", "Remove build artifacts of a plain GNAT project with `gprclean`", "gpr_clean",
  () => runGpr("clean", "gprclean", ["-r"]));

const PROVE_SWITCHES = ["-j0", "--output=oneline"];

/** In an Alire crate gnatprove runs through `alr exec`; otherwise it is run from PATH. */
async function prove(extra: string[]): Promise<void> {
  const crate = findCrateRoot();
  if (crate) {
    // The first project file at the crate root; without one gnatprove looks for a project itself.
    const gprs = projectFiles(crate);
    const project = gprs.length > 0 ? ["-P", gprs[0]] : [];
    await runAlr("prove", ["exec", "--", "gnatprove", ...project, ...PROVE_SWITCHES, ...extra]);
    return;
  }
  const project = plainProject();
  if (!project) {
    editor.setStatus("SPARK: no alire.toml or .gpr project file found at or above the current file");
    return;
  }
  await runPlainTool("prove", "gnatprove", ["-P", project.gpr, ...PROVE_SWITCHES, ...extra], project.root);
}

command("SPARK: Prove Project", "Run gnatprove on the whole project", "spark_prove_project",
  () => prove([]));

command("SPARK: Prove File", "Run gnatprove on the current file only", "spark_prove_file",
  async () => {
    const file = activeFile();
    if (!/\.(adb|ads|ada)$/i.test(file)) {
      editor.setStatus("SPARK: open an Ada source file first");
      return;
    }
    await prove(["-u", editor.pathBasename(file)]);
  });

command("Alire: Stop", "Stop the running Alire or gnatprove command", "alire_stop",
  async () => {
    if (!running) {
      editor.setStatus("Alire: nothing is running");
      return;
    }
    const title = running.title;
    await running.handle.kill();
    editor.setStatus(`Alire: stopped ${title}`);
  });

command("Alire: Show Output", "Show the Alire output panel", "alire_show_output",
  async () => {
    if (panelId !== null) editor.showBuffer(panelId);
    else editor.setStatus("Alire: no output yet");
  });

// ---------------------------------------------------------------------------
// Ada Language Server: install and registration
// ---------------------------------------------------------------------------

const ALS_LATEST_API = "https://api.github.com/repos/AdaCore/ada_language_server/releases/latest";
// The pack keeps its own copy here, so nothing outside Fresh's data directory is touched.
const ALS_DIR = editor.pathJoin(editor.getDataDir(), "ada-language-server");
const ALS_BIN = editor.pathJoin(ALS_DIR, "ada_language_server");

let installing = false;

// Alire build environment (`NAME=value` entries) each server is started with.
const lspEnv: Record<string, string[]> = { ada: [], gpr: [] };

/**
 * Register the server for one language: the pack's own copy when it has
 * been installed, else `ada_language_server` from PATH.
 *
 * With an Alire environment the server is started through `env`, so that it
 * finds the crate's toolchain. Without one on its PATH it spends about half
 * a minute at every start looking for a compiler, answering nothing meanwhile.
 *
 * The manifest declares no `lsp` block on purpose. Fresh keeps the first
 * registration for a language and rejects a second one from another plugin,
 * so a manifest entry (registered by the package manager) could never be
 * redirected to the downloaded binary.
 *
 * Returns false when another plugin still owns the registration, which
 * happens until the next restart if an older version of this pack was
 * installed during this session.
 */
/**
 * Whether the user switched this language's server off (the "Disable" row in
 * the LSP popup writes `enabled: false`). Registering a server turns it back
 * on, so a disabled language is left alone.
 */
function lspDisabled(language: string): boolean {
  try {
    const lsp = (editor.getConfig() as unknown as { lsp?: Record<string, unknown> }).lsp || {};
    const entry = lsp[language];
    const entries = (Array.isArray(entry) ? entry : entry ? [entry] : []) as { enabled?: boolean }[];
    return entries.length > 0 && entries.every((e) => e.enabled === false);
  } catch (_e) {
    return false;
  }
}

function registerLanguage(language: string): boolean {
  if (lspDisabled(language)) return true;
  const server = editor.fileExists(ALS_BIN) ? ALS_BIN : "ada_language_server";
  const serverArgs = language === "gpr" ? ["--language-gpr"] : [];
  const env = lspEnv[language] || [];
  const command = env.length > 0 ? "env" : server;
  const args = env.length > 0 ? [...env, server, ...serverArgs] : serverArgs;
  try {
    return editor.registerLspServer(language, {
      command, args, autoStart: true, initializationOptions: null, processLimits: null,
    });
  } catch (e) {
    editor.debug(`ada: could not register the ${language} language server: ${String(e)}`);
    return false;
  }
}

function registerServer(): boolean {
  return LANGUAGES.map(registerLanguage).every((ok) => ok);
}

async function run(program: string, args: string[], what: string): Promise<string> {
  let res: CommandResult;
  try {
    res = await editor.runOnTarget(program, args, editor.getDataDir());
  } catch (e) {
    throw new Error(`${what}: could not run ${program} (${String(e)})`);
  }
  if (res.code !== 0) {
    throw new Error(`${what} failed: ${(res.stderr || res.stdout).trim().split("\n").pop() || `exit code ${res.code}`}`);
  }
  return res.stdout;
}

/** `linux-x64`, `darwin-arm64`, ... as AdaCore names its release archives. */
async function alsPlatform(): Promise<{ os: string; arch: string }> {
  const sys = (await run("uname", ["-s"], "Detecting the platform")).trim();
  const machine = (await run("uname", ["-m"], "Detecting the platform")).trim();
  const os = sys === "Linux" ? "linux" : sys === "Darwin" ? "darwin" : "";
  const arch = /^(x86_64|amd64)$/.test(machine) ? "x64" : /^(aarch64|arm64)$/.test(machine) ? "arm64" : "";
  if (!os || !arch) {
    throw new Error(`no prebuilt Ada Language Server for ${sys} ${machine}; see ${ALS_RELEASES}`);
  }
  return { os, arch };
}

async function sha256(file: string): Promise<string | null> {
  for (const [program, args] of [["sha256sum", [file]], ["shasum", ["-a", "256", file]]] as [string, string[]][]) {
    try {
      const res = await editor.runOnTarget(program, args, editor.getDataDir());
      if (res.code === 0) return res.stdout.trim().split(/\s+/)[0].toLowerCase();
    } catch (_e) {
      // try the next tool
    }
  }
  return null;
}

// A stalled connection must not hold the install guard forever.
const CURL = ["-fsSL", "--connect-timeout", "20", "--speed-limit", "1024", "--speed-time", "60"];

interface ReleaseAsset {
  name: string;
  size: number;
  browser_download_url: string;
  digest?: string;
}

async function latestRelease(api: string): Promise<{ tag_name: string; assets: ReleaseAsset[] }> {
  const release = JSON.parse(await run("curl", [...CURL, "-H", "Accept: application/vnd.github+json", api],
    "Looking up the latest release"));
  return { tag_name: String(release.tag_name), assets: release.assets || [] };
}

/** Download `asset` to `archive` and check it against the SHA-256 GitHub publishes. */
async function download(asset: ReleaseAsset, archive: string): Promise<void> {
  await run("curl", [...CURL, "--retry", "2", "-o", archive, asset.browser_download_url], "Download");
  const expected = typeof asset.digest === "string" && asset.digest.startsWith("sha256:")
    ? asset.digest.slice("sha256:".length).toLowerCase()
    : null;
  const actual = expected ? await sha256(archive) : null;
  if (expected && actual && expected !== actual) {
    throw new Error("the download does not match the checksum GitHub publishes for it");
  }
}

/**
 * Replace `target` with the fully unpacked `staging` directory. Nothing is
 * unpacked over a live install, so a failed download or a full disk leaves
 * the previous copy (or none) in place, never a truncated binary.
 */
async function swapIn(staging: string, target: string): Promise<void> {
  const old = `${target}.old`;
  await run("rm", ["-rf", old], "Installing");
  // Fails harmlessly when there is no previous install.
  await editor.runOnTarget("mv", [target, old], editor.getDataDir()).then(() => {}, () => {});
  // `target` no longer exists, so this renames the directory.
  await run("mv", [staging, target], "Installing");
  await editor.runOnTarget("rm", ["-rf", old], editor.getDataDir()).then(() => {}, () => {});
}

async function cleanUp(...paths: string[]): Promise<void> {
  await editor.runOnTarget("rm", ["-rf", ...paths], editor.getDataDir()).then(() => {}, () => {});
}

async function installAls(): Promise<void> {
  if (installing) {
    editor.setStatus("Ada: another install is already running");
    return;
  }
  installing = true;
  const staging = `${ALS_DIR}.new`;
  const archive = `${ALS_DIR}.download.tar.gz`;
  try {
    const { os, arch } = await alsPlatform();

    editor.setStatus("Ada: looking up the latest Ada Language Server release...");
    const release = await latestRelease(ALS_LATEST_API);
    const suffix = `-${os}-${arch}.tar.gz`;
    const asset = release.assets.find((a) => a.name.startsWith("als-") && a.name.endsWith(suffix));
    if (!asset) throw new Error(`release ${release.tag_name} has no ${os}-${arch} build; see ${ALS_RELEASES}`);

    editor.setStatus(`Ada: downloading Ada Language Server ${release.tag_name} (${Math.round(asset.size / 1e6)} MB)...`);
    await download(asset, archive);

    editor.setStatus("Ada: unpacking the Ada Language Server...");
    await run("rm", ["-rf", staging], "Unpacking");
    await run("mkdir", ["-p", staging], "Unpacking");
    // The whole platform directory: on macOS the server needs the libraries shipped next to it.
    // --strip-components drops the five directories above it; the debug symbols are left out.
    await run("tar", ["-xzf", archive, "-C", staging, "--strip-components=5", "--exclude=*.debug",
      `integration/vscode/ada/${arch}/${os}`], "Unpacking");
    const binary = editor.pathJoin(staging, "ada_language_server");
    if (!editor.fileExists(binary)) throw new Error("the archive did not contain ada_language_server");
    await run("chmod", ["+x", binary], "Unpacking");
    editor.writeFile(editor.pathJoin(staging, "VERSION"), `${release.tag_name}\n`);
    await swapIn(staging, ALS_DIR);

    if (LANGUAGES.every(lspDisabled)) {
      editor.setStatus(`Ada: installed Ada Language Server ${release.tag_name}. The Ada LSP is disabled in your settings.`);
      return;
    }
    if (!registerServer()) {
      editor.setStatus(`Ada: installed Ada Language Server ${release.tag_name}. Restart Fresh to start using it.`);
      return;
    }
    for (const language of LANGUAGES) {
      if (lspDisabled(language)) continue;
      lspErrors[language] = false;
      publishLspMenu(language);
      editor.restartLspForLanguage(language);
    }
    editor.setStatus(`Ada: installed Ada Language Server ${release.tag_name}`);
  } catch (e) {
    editor.setStatus(`Ada: install failed: ${e instanceof Error ? e.message : String(e)}`);
  } finally {
    await cleanUp(staging, archive);
    installing = false;
  }
}

const ALR_LATEST_API = "https://api.github.com/repos/alire-project/alire/releases/latest";
const ALR_RELEASES = "https://github.com/alire-project/alire/releases";

async function installAlire(): Promise<void> {
  if (installing) {
    editor.setStatus("Ada: another install is already running");
    return;
  }
  installing = true;
  const staging = `${ALR_DIR}.new`;
  const archive = `${ALR_DIR}.download.zip`;
  try {
    const platform = await alsPlatform();
    const os = platform.os === "darwin" ? "macos" : "linux";
    const arch = platform.arch === "arm64" ? "aarch64" : "x86_64";

    editor.setStatus("Alire: looking up the latest Alire release...");
    const release = await latestRelease(ALR_LATEST_API);
    const suffix = `-bin-${arch}-${os}.zip`;
    const asset = release.assets.find((a) => a.name.startsWith("alr-") && a.name.endsWith(suffix));
    if (!asset) throw new Error(`release ${release.tag_name} has no ${arch}-${os} build; see ${ALR_RELEASES}`);

    editor.setStatus(`Alire: downloading Alire ${release.tag_name} (${Math.round(asset.size / 1e6)} MB)...`);
    await download(asset, archive);

    await run("rm", ["-rf", staging], "Unpacking");
    await run("unzip", ["-o", "-q", archive, "-d", staging], "Unpacking");
    const binary = editor.pathJoin(staging, "bin", "alr");
    if (!editor.fileExists(binary)) throw new Error("the archive did not contain bin/alr");
    await run("chmod", ["+x", binary], "Unpacking");
    await swapIn(staging, ALR_DIR);

    toolchainLookup = null; // look the toolchain up again with the new alr
    envCache.clear();
    editor.setStatus(`Alire: installed Alire ${release.tag_name} at ${ALR_BIN}`);
  } catch (e) {
    editor.setStatus(`Alire: install failed: ${e instanceof Error ? e.message : String(e)}`);
  } finally {
    await cleanUp(staging, archive);
    installing = false;
  }
}

command("Alire: Install Alire",
  "Download the latest Alire (alr) from its GitHub releases into Fresh's data directory (also updates it)",
  "alire_install_alire", installAlire);

command("Ada: Install Language Server",
  "Download the latest Ada Language Server from AdaCore's GitHub releases (also updates it)",
  "ada_install_language_server", installAls);

registerServer();

// ---------------------------------------------------------------------------
// LSP project root
// ---------------------------------------------------------------------------

// The server loads one project: the one at its root. Fresh starts it rooted at
// the first file's directory and never moves it, so sources of another crate
// get no hover, navigation or completion. Root each server at the crate (or
// project) of the file being edited, and restart it when that changes.
const lspRoots: Record<string, string> = {};

function languageOf(path: string): string | null {
  if (/\.(adb|ads|ada)$/i.test(path)) return "ada";
  if (/\.gpr$/i.test(path)) return "gpr";
  return null;
}

/**
 * Sources that belong to Alire, not to the user: the GNAT runtime in a
 * toolchain, a dependency in the vault or in a crate's `alire/cache`. Jumping
 * to a definition there must not move the server away from the user's project
 * (these folders have an `alire.toml` of their own).
 */
function isAlireManaged(path: string): boolean {
  return /[\\/]alire[\\/](?:toolchains|releases|builds|cache)[\\/]/.test(path);
}

/** Nearest directory at or above `path` with an `alire.toml`, else with a project file. */
function projectRootFor(path: string): string | null {
  let gprDir: string | null = null;
  let dir = editor.pathDirname(path);
  for (let i = 0; i < 64; i++) {
    if (editor.fileExists(editor.pathJoin(dir, "alire.toml"))) return dir;
    if (gprDir === null && projectFiles(dir).length > 0) gprDir = dir;
    const parent = editor.pathDirname(dir);
    if (!parent || parent === dir) break;
    dir = parent;
  }
  return gprDir;
}

// Environment per project root, so switching back to a project does not ask Alire again.
const envCache = new Map<string, string[]>();
const PRINTENV_TIMEOUT_MS = 30000;

/** The crate's build environment from `alr printenv`, as `NAME=value` entries. */
async function alireEnv(root: string): Promise<string[]> {
  if (!editor.fileExists(editor.pathJoin(root, "alire.toml"))) return [];
  try {
    const handle = editor.runOnTarget(alr(), ["--non-interactive", "--no-color", "--no-tty", "printenv", "--unix"], root);
    const timedOut = Symbol("timeout");
    const res = await Promise.race([handle.result, editor.delay(PRINTENV_TIMEOUT_MS).then(() => timedOut)]);
    if (res === timedOut) {
      await handle.kill().then(() => {}, () => {});
      return [];
    }
    const result = res as CommandResult;
    if (result.code !== 0) return [];
    const env: string[] = [];
    for (const line of result.stdout.split("\n")) {
      // Alire prints the values verbatim between the quotes: nothing to unescape.
      const m = /^export ([A-Za-z_][A-Za-z0-9_]*)="(.*)"\s*$/.exec(line);
      if (m) env.push(`${m[1]}=${m[2]}`);
    }
    // The server runs `alr` itself: let it find the pack's own copy too.
    if (alr() !== "alr") {
      const bin = editor.pathDirname(ALR_BIN);
      const i = env.findIndex((e) => e.startsWith("PATH="));
      if (i >= 0) env[i] = `${env[i]}:${bin}`;
      else env.push(`PATH=${editor.getEnv("PATH") || ""}:${bin}`);
    }
    return env;
  } catch (_e) {
    return []; // no `alr`: the server still works, it just starts slowly
  }
}

async function environmentFor(root: string): Promise<string[]> {
  const cached = envCache.get(root);
  if (cached) return cached;
  let env = await alireEnv(root);
  if (env.length === 0) {
    const path = await plainToolPath();
    if (path) env = [`PATH=${path}`];
  }
  // An empty result may be a passing failure (Alire busy, timeout): ask again next time.
  if (env.length > 0) envCache.set(root, env);
  return env;
}

// Latest request per language: an older one that finishes late is dropped.
const rootRequest: Record<string, number> = {};

async function syncLspRoot(path: string): Promise<void> {
  try {
    if (!path || !editor.pathIsAbsolute(path) || isAlireManaged(path)) return;
    const language = languageOf(path);
    if (!language || lspDisabled(language)) return;
    const root = projectRootFor(path);
    if (!root) return;
    const request = (rootRequest[language] || 0) + 1;
    rootRequest[language] = request;
    if (lspRoots[language] === root) return;
    const env = await environmentFor(root);
    if (rootRequest[language] !== request || lspRoots[language] === root) return;
    // Recorded only now: a lookup that failed or was overtaken is retried on the next visit.
    lspRoots[language] = root;
    lspEnv[language] = env;
    editor.debug(`ada: ${language} LSP root is now ${root} (${env.length} environment entries)`);
    registerLanguage(language);
    editor.setLspRootUri(language, editor.pathToFileUri(root));
    editor.restartLspForLanguage(language);
  } catch (e) {
    editor.debug(`ada: could not set the LSP root: ${String(e)}`);
  }
}

editor.on("after_file_open", (data) => {
  syncLspRoot(data.path);
});
editor.on("buffer_activated", (data) => {
  syncLspRoot(editor.getBufferPath(data.buffer_id));
});
syncLspRoot(activeFile());

const lspErrors: Record<string, boolean> = {};

function publishLspMenu(language: string): void {
  editor.setLspMenuContributions(PLUGIN_ID, language, lspErrors[language]
    ? [
      { id: "install", label: "Install Ada Language Server (download from GitHub)" },
      { id: "copy_releases", label: "Copy URL: Ada Language Server releases" },
      { id: `disable_${language}`, label: `Disable ${language === "gpr" ? "GPR" : "Ada"} LSP` },
    ]
    : []);
}

editor.on("lsp_server_error", (data) => {
  if (!LANGUAGES.includes(data.language)) return;
  lspErrors[data.language] = true;
  publishLspMenu(data.language);
  if (data.error_type === "not_found") {
    editor.setStatus(
      `Ada LSP: '${data.server_command}' not found. Run "Ada: Install Language Server" from the palette to download it.`,
    );
  } else if (data.server_command === "env" && !editor.fileExists(ALS_BIN)) {
    // Started through `env`, a missing server shows up as an ordinary failure.
    editor.setStatus(
      `Ada LSP error: ${data.message}. If ada_language_server is missing, run "Ada: Install Language Server".`,
    );
  } else {
    editor.setStatus(`Ada LSP error: ${data.message}`);
  }
});

editor.on("lsp_status_clicked", (data) => {
  if (!LANGUAGES.includes(data.language)) return;
  if (!data.has_error && lspErrors[data.language]) {
    lspErrors[data.language] = false;
    publishLspMenu(data.language);
  }
});

editor.on("action_popup_result", (data) => {
  const prefix = `${PLUGIN_ID}|`;
  if (data.popup_id !== "lsp_status" || !data.action_id.startsWith(prefix)) return;
  const item = data.action_id.slice(prefix.length);
  if (item === "install") {
    // installAls reports its own failures and never rejects.
    installAls();
  } else if (item === "copy_releases") {
    editor.setClipboard(ALS_RELEASES);
    editor.setStatus("Copied: " + ALS_RELEASES);
  } else if (item.startsWith("disable_")) {
    const language = item.slice("disable_".length);
    editor.disableLspForLanguage(language);
    lspErrors[language] = false;
    publishLspMenu(language);
    editor.setStatus(`${language === "gpr" ? "GPR" : "Ada"} LSP disabled`);
  }
});

editor.debug("ada: plugin loaded");
